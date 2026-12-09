import { AWAY_FREEZE_DEFAULT } from '@software-factory/contract'
import {
  type Away,
  type AwayLog,
  type AwaySetInput,
  type AwayState,
  awayStateAt,
  buildAway,
  hostTimeZone,
} from '../domains/capacity/away.ts'
import type { OwnerActor } from '../kernel/events.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps } from './planning-deps.ts'

/** The record, its state now, and with `log` the history newest first. Null record: nobody set one. */
export interface AwayRead {
  record: Away | null
  state: AwayState | null
  log?: AwayLog[]
}

const readOf = (record: Away | null, now: Date, log?: AwayLog[]): AwayRead => ({
  record,
  state: record === null ? null : awayStateAt(record, now),
  ...(log ? { log } : {}),
})

/** `factory away get`: the record and its state now; `log` adds the history. */
export async function getAway(deps: PlanningDeps, input: { log: boolean }): Promise<Result<AwayRead, PortError>> {
  const now = deps.clock.now()
  return deps.uow.run(async ({ capacity }) =>
    ok(readOf(await capacity.away(), now, input.log ? await capacity.awayLog() : undefined)),
  )
}

/** `factory away set`: replaces the record and logs the set; a refusal names the command that works. */
export async function setAway(
  deps: PlanningDeps,
  input: Omit<AwaySetInput, 'freeze'> & { freeze?: readonly string[] },
): Promise<Result<AwayRead, PortError>> {
  const now = deps.clock.now()
  const built = buildAway({ ...input, freeze: input.freeze ?? AWAY_FREEZE_DEFAULT }, now, hostTimeZone())
  if (!built.ok) return built
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    await capacity.replaceAway(built.value)
    await capacity.appendAwayLog({ at: now, kind: 'set', by: input.by, record: built.value })
    return ok(readOf(built.value, now))
  })
}

/** `factory away end`: puts the end mark on the record and logs it; refused with no record or one that already ended. */
export async function endAway(deps: PlanningDeps, input: { by: OwnerActor }): Promise<Result<AwayRead, PortError>> {
  const now = deps.clock.now()
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    const current = await capacity.away()
    if (current === null) return err(portError('refused', 'no away record: factory away set --until <iso time>'))
    if (awayStateAt(current, now) === 'ended')
      return err(portError('refused', 'the away has ended already: factory away get --log'))
    await capacity.markAwayEnded(now, input.by)
    const ended: Away = { ...current, endedAt: now, endedBy: input.by }
    await capacity.appendAwayLog({ at: now, kind: 'end', by: input.by, record: ended })
    return ok(readOf(ended, now))
  })
}
