import { AWAY_FREEZE_DEFAULT } from '@software-factory/contract'
import {
  type Away,
  type AwayLog,
  type AwaySetInput,
  type AwayState,
  awayDrained,
  awayReason,
  awayStateAt,
  buildAway,
  type CreditStanding,
  creditStanding,
  hostTimeZone,
  planAwayDrains,
} from '../domains/capacity/away.ts'
import { normalizeCommand } from '../domains/errands/match.ts'
import { isWorkRepo, openProjectsOf } from '../read/work.ts'
import type { OwnerActor } from '../kernel/events.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps } from './planning-deps.ts'

/** What a reconcile pass did: the projects it drained and the ones whose away drain it ended. */
export interface AwayReconciled {
  drained: string[]
  lifted: string[]
}

/**
 * Makes the queue's drains follow the record, in one transaction (no port is called): the projects the active record freezes,
 * and with `workRepos: park` every work repo, are drained with the reason `away until <date>` and the record's setter,
 * ending at the record's `until`; the names go to the away log. Ended or scheduled, it lifts exactly the drains it logged and
 * that are still its own. A drain set by hand is never touched. Idempotent: a second pass changes nothing.
 */
export async function reconcileAway(deps: PlanningDeps): Promise<Result<AwayReconciled, PortError>> {
  const now = deps.clock.now()
  return deps.uow.run(async ({ capacity, planning }) => {
    const none: AwayReconciled = { drained: [], lifted: [] }
    await capacity.lock()
    const away = await capacity.away()
    if (away === null) return ok(none)
    const stored = await planning.projects()
    const open = openProjectsOf(stored)
    const projects = stored.map((p) => ({ name: p.name, work: isWorkRepo(p.name, open) }))
    const log = await capacity.awayLog()
    const plan = planAwayDrains({
      away,
      now,
      projects,
      states: await capacity.queueStates(now),
      drained: awayDrained(log),
    })
    if (plan.drain.length + plan.lift.length + plan.lapsed.length === 0) return ok(none)
    const reason = awayReason(away)
    for (const name of plan.drain)
      await capacity.setQueueState(name, 'drain', { setAt: now, setBy: away.setBy, reason, until: away.until })
    const liftedBy = away.endedBy ?? away.setBy
    for (const name of plan.lift)
      await capacity.setQueueState(name, 'run', { setAt: now, setBy: liftedBy, reason: null, until: null })
    if (plan.drain.length > 0)
      await capacity.appendAwayLog({ at: now, kind: 'drain', by: away.setBy, record: away, projects: plan.drain })
    const lifted = [...plan.lift, ...plan.lapsed]
    if (lifted.length > 0)
      await capacity.appendAwayLog({ at: now, kind: 'lift', by: liftedBy, record: away, projects: lifted })
    return ok({ drained: plan.drain, lifted })
  })
}

/** The record, its state now, and with `log` the history newest first. Null record: nobody set one. `credit`: the cap against the spend, null with no cap. */
export interface AwayRead {
  record: Away | null
  state: AwayState | null
  credit: CreditStanding | null
  log?: AwayLog[]
}

/** The planning deps and the reader of the metered key's rolling 30-day spend (`adapters/leads/spend.ts`), null when stale. */
export interface AwayDeps extends PlanningDeps {
  spend(now: Date): Promise<number | null>
}

/** A cap holds only while the window is active; before and after it the standing is shown, not held. */
async function readOf(deps: AwayDeps, record: Away | null, now: Date, log?: AwayLog[]): Promise<AwayRead> {
  const state = record === null ? null : awayStateAt(record, now)
  const standing = record?.creditCapUsd == null ? null : creditStanding(record, await deps.spend(now))
  return {
    record,
    state,
    credit: standing && { ...standing, held: standing.held && state === 'active' },
    ...(log ? { log } : {}),
  }
}

/** `factory away get`: the record and its state now; `log` adds the history. */
export async function getAway(deps: AwayDeps, input: { log: boolean }): Promise<Result<AwayRead, PortError>> {
  const now = deps.clock.now()
  const stored = await deps.uow.run(async ({ capacity }) =>
    ok({ record: await capacity.away(), log: input.log ? await capacity.awayLog() : undefined }),
  )
  if (!stored.ok) return stored
  return ok(await readOf(deps, stored.value.record, now, stored.value.log))
}

/** `factory away set`: replaces the record and logs the set; a cap stores the spend of this moment as its baseline. A refusal names the command that works. */
export async function setAway(
  deps: AwayDeps,
  input: Omit<AwaySetInput, 'freeze' | 'sign'> & { freeze?: readonly string[]; sign?: readonly string[] },
): Promise<Result<AwayRead, PortError>> {
  const now = deps.clock.now()
  const spend = input.creditCapUsd === null ? null : await deps.spend(now)
  const built = buildAway(
    { ...input, freeze: input.freeze ?? AWAY_FREEZE_DEFAULT, sign: (input.sign ?? []).map(normalizeCommand) },
    now,
    hostTimeZone(),
    spend,
  )
  if (!built.ok) return built
  const stored = await deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    await capacity.replaceAway(built.value)
    await capacity.appendAwayLog({ at: now, kind: 'set', by: input.by, record: built.value, projects: [] })
    return ok(built.value)
  })
  return stored.ok ? ok(await readOf(deps, stored.value, now)) : stored
}

/** `factory away end`: puts the end mark on the record and logs it; refused with no record or one that already ended. */
export async function endAway(deps: AwayDeps, input: { by: OwnerActor }): Promise<Result<AwayRead, PortError>> {
  const now = deps.clock.now()
  const ended = await deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    const current = await capacity.away()
    if (current === null) return err(portError('refused', 'no away record: factory away set --until <iso time>'))
    if (awayStateAt(current, now) === 'ended')
      return err(portError('refused', 'the away has ended already: factory away get --log'))
    await capacity.markAwayEnded(now, input.by)
    const ended: Away = { ...current, endedAt: now, endedBy: input.by }
    await capacity.appendAwayLog({ at: now, kind: 'end', by: input.by, record: ended, projects: [] })
    return ok(ended)
  })
  return ended.ok ? ok(await readOf(deps, ended.value, now)) : ended
}
