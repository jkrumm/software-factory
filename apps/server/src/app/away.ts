import { AWAY_FREEZE_DEFAULT } from '@software-factory/contract'
import {
  type Away,
  type AwayLog,
  type AwaySetInput,
  type AwayState,
  awayStateAt,
  buildAway,
  type CreditStanding,
  creditStanding,
  hostTimeZone,
} from '../domains/capacity/away.ts'
import type { OwnerActor } from '../kernel/events.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps } from './planning-deps.ts'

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
  input: Omit<AwaySetInput, 'freeze'> & { freeze?: readonly string[] },
): Promise<Result<AwayRead, PortError>> {
  const now = deps.clock.now()
  const spend = input.creditCapUsd === null ? null : await deps.spend(now)
  const built = buildAway({ ...input, freeze: input.freeze ?? AWAY_FREEZE_DEFAULT }, now, hostTimeZone(), spend)
  if (!built.ok) return built
  const stored = await deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    await capacity.replaceAway(built.value)
    await capacity.appendAwayLog({ at: now, kind: 'set', by: input.by, record: built.value })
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
    await capacity.appendAwayLog({ at: now, kind: 'end', by: input.by, record: ended })
    return ok(ended)
  })
  return ended.ok ? ok(await readOf(deps, ended.value, now)) : ended
}
