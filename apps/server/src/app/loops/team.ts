import type { CapacityStore } from '../../domains/capacity/ports.ts'
import { isFresh, isSpent, type AccountReading } from '../../domains/capacity/accounts.ts'
import { groupKeyOf } from '../../domains/errands/match.ts'
import { EPISODE_GAP_MS, errandGroups, type ReachedErrand } from '../../domains/improve/errand-repeats.ts'
import type { TeamStore } from '../../domains/team/ports.ts'
import {
  BURST_MS,
  ERRAND_AGAIN_MS,
  eventWakes,
  type FiledIssue,
  isMorningLook,
  mattersWakes,
  QUEUE_MANAGER,
  type WakeCandidate,
  sweepWakes,
} from '../../domains/team/queue-manager-wakes.ts'
import type { Clock } from '../../kernel/clock.ts'
import { oneRaisePerRequest } from '../../kernel/errand-raises.ts'
import type { MemberName } from '../../kernel/events.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import { queueWake } from '../team-wakes.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

export interface TeamLoopDeps {
  uow: UnitOfWork<{ team: TeamStore; capacity: Pick<CapacityStore, 'latestReadings' | 'claims' | 'leadAim'> }>
  clock: Clock
  /** `config/team.json`: shifts a member may begin in a host-local day */
  wakesPerDay: number
  /** the wake queue's budget check (`team-wakes.ts`), run each pass before any wake is written: a spent budget parks first */
  checkBudget(member: MemberName): Promise<unknown>
  /** the Errands that reached the owner lately (`read/errand-repeats.ts`) */
  errands(now: Date): Promise<ReachedErrand[]>
  /** `read/errand-handed-back.ts` */
  handedBack(now: Date): Promise<string[]>
  /** `read/team-wake-facts.ts` */
  filedSince(since: Date): Promise<FiledIssue[]>
  lastReadyAt(now: Date): Promise<Date | null>
  /** the entries of `read stale-waits`, with the queue reasons so that holds count */
  staleWaits(now: Date): Promise<{ issue: string; hours: number }[]>
  /** what is open with the owner (`read/needs.ts` `countYours`) */
  openMatters(): Promise<number>
}

export interface TeamPass {
  swept: boolean
  /** wakes this pass added to the record; one found before adds nothing */
  woke: number
}

const hasRoom = (reading: AccountReading, now: Date): boolean =>
  reading.enabled && reading.authOk && reading.open && isFresh(reading, now) && !isSpent(reading, now)

/**
 * One look at the Queue Manager's wake conditions: the events every time, the stale waits and the dry queue when
 * `sweep`. The facts are read first, then every wake is written in one transaction, so a shift takes them together.
 */
export async function teamWakePass(deps: TeamLoopDeps, sweep: boolean): Promise<Result<TeamPass, PortError>> {
  await deps.checkBudget(QUEUE_MANAGER)
  const now = deps.clock.now()
  const raisedLately = oneRaisePerRequest(await deps.errands(now)).filter(
    (errand) => now.getTime() - errand.raisedAt.getTime() <= ERRAND_AGAIN_MS,
  )
  // the friction loop's grouping, over the Errands of 48 hours: a group is a need that came back within them
  const repeats = errandGroups(raisedLately, now, groupKeyOf).map((group) => group.errands)
  const filed = await deps.filedSince(new Date(now.getTime() - BURST_MS))
  const handedBack = await deps.handedBack(now)
  const morning = isMorningLook(now) ? mattersWakes({ now, open: await deps.openMatters(), back: false }) : []
  const swept = sweep ? { stale: await deps.staleWaits(now), lastReadyAt: await deps.lastReadyAt(now) } : null
  return deps.uow.run(async ({ team, capacity }) => {
    const events = await team.events()
    const candidates = [
      ...eventWakes({ events, repeats, episodeGapMs: EPISODE_GAP_MS, filed, now, handedBack }),
      ...morning,
    ]
    if (swept) {
      const accountHasRoom = (await capacity.latestReadings()).some((reading) => hasRoom(reading, now))
      const aim = await capacity.leadAim()
      // no aim stored yet says nothing about the host
      const hostHasRoom = aim === null || (await capacity.claims()).length < aim.target
      candidates.push(...sweepWakes({ ...swept, accountHasRoom, hostHasRoom, now }))
    }
    return ok({ swept: swept !== null, woke: await queueAll(team, deps, candidates, now) })
  })
}

async function queueAll(
  team: TeamStore,
  deps: Pick<TeamLoopDeps, 'wakesPerDay'>,
  candidates: readonly WakeCandidate[],
  now: Date,
): Promise<number> {
  let woke = 0
  for (const candidate of candidates) {
    const outcome = await queueWake(team, {
      ...candidate,
      member: QUEUE_MANAGER,
      now,
      cap: deps.wakesPerDay,
      ownerTyping: false,
    })
    if (outcome !== 'duplicate' && outcome !== 'refused') woke += 1
  }
  return woke
}

/** The owner is back after a long absence (`app/visit.ts`): the second look, at once and not at the loop's next tick. */
export async function returnWakePass(deps: TeamLoopDeps): Promise<Result<number, PortError>> {
  await deps.checkBudget(QUEUE_MANAGER)
  const now = deps.clock.now()
  const open = await deps.openMatters()
  return deps.uow.run(async ({ team }) => ok(await queueAll(team, deps, mattersWakes({ now, open, back: true }), now)))
}

/** The Queue Manager's wake check: events within a minute (the shift loop's beat included), the sweep every `SWEEP_MS`. */
export const TEAM_LOOP = declareLoop({ name: 'team', leastMs: 45_000 })

const SWEEP_MS = 45 * 60_000

/** A restart sweeps at once: the wake keys make a second sweep add nothing. */
export function teamLoop(wiring: LoopWiring, deps: TeamLoopDeps): LoopSpec {
  let sweptAt: number | null = null
  return passLoop(wiring, {
    loop: TEAM_LOOP,
    pass: async () => {
      const now = deps.clock.now().getTime()
      const sweep = sweptAt === null || now - sweptAt >= SWEEP_MS
      const pass = await teamWakePass(deps, sweep)
      if (pass.ok && sweep) sweptAt = now
      return pass
    },
    active: (pass) => pass.woke > 0,
    summary: (pass) => `${pass.swept ? 'swept' : 'events read'}, ${pass.woke} wake(s) added`,
  })
}
