import type { SQL } from 'bun'
import type { CapacityStore } from '../../domains/capacity/ports.ts'
import { isFresh, isSpent, type AccountReading } from '../../domains/capacity/accounts.ts'
import { countsForAim } from '../../domains/capacity/claims.ts'
import { groupKeyOf } from '../../domains/errands/match.ts'
import { EPISODE_GAP_MS, errandGroups, type ReachedErrand } from '../../domains/improve/errand-repeats.ts'
import type { TeamStore } from '../../domains/team/ports.ts'
import {
  ERRAND_AGAIN_MS,
  eventWakes,
  isMorningLook,
  mattersWakes,
  QUEUE_MANAGER,
  sweepWakes,
} from '../../domains/team/queue-manager-wakes.ts'
import {
  isLookTime,
  LIMIT_HOURS_RUNNING,
  LOW_AIM,
  FLIP_COMMITS,
  lookWakes,
  THROUGHPUT_MANAGER,
  type ThroughputFacts,
  throughputEventWakes,
  throughputSweepWakes,
} from '../../domains/team/throughput-manager-wakes.ts'
import type { WakeCandidate } from '../../domains/team/wakes.ts'
import type { LandingInput } from '../../read/landing-figures.ts'
import { readLandingWatch } from '../../read/landing-watch.ts'
import { CI_REPAIR_HOLD_MS } from '../../kernel/ci-target.ts'
import { readCiTargetFacts, readStepFacts, readWaitingRepairs } from '../../read/team-wake-facts.ts'
import { readFlakyTests } from '../../read/flaky-tests.ts'
import { readCureFacts } from '../../read/limit-cure.ts'
import { readMovableWork } from '../../read/movable-work.ts'
import type { Clock } from '../../kernel/clock.ts'
import type { MergeStandings } from '../../domains/improve/ports.ts'
import { oneRaisePerRequest } from '../../kernel/errand-raises.ts'
import type { MemberName } from '../../kernel/events.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import { landingWorktrees } from '../landing-leads.ts'
import { openCures } from '../next-cure.ts'
import { queueWake } from '../team-wakes.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

export interface TeamLoopDeps {
  /** the members this server runs (`FACTORY_TEAM`): only theirs are checked */
  members: readonly MemberName[]
  uow: UnitOfWork<{
    team: TeamStore
    capacity: Pick<CapacityStore, 'latestReadings' | 'claims' | 'leadAim' | 'restingLeads' | 'claimedWorktrees'>
  }>
  clock: Clock
  /** the marks `factory land` leaves on the host (`landing-leads.ts`) */
  standings?: MergeStandings | undefined
  /** `config/team.json`: shifts a member may begin in a host-local day */
  wakesPerDay: number
  /** the wake queue's budget check (`team-wakes.ts`), run each pass before any wake is written: a spent budget parks first */
  checkBudget(member: MemberName): Promise<unknown>
  /** the Errands that reached the owner lately (`read/errand-repeats.ts`) */
  errands(now: Date): Promise<ReachedErrand[]>
  /** `read/errand-handed-back.ts` */
  handedBack(now: Date): Promise<string[]>
  lastReadyAt(now: Date): Promise<Date | null>
  /** the stale waits (`read/stale-waits.ts`), with the queue reasons so that holds count */
  staleWaits(now: Date): Promise<{ issue: string; hours: number }[]>
  /** what is open with the owner (`read/needs.ts` `countYours`) */
  openMatters(): Promise<number>
  /** the Throughput Manager's facts (`read/team-wake-facts.ts`, `app/next-cure.ts`) */
  throughputFacts(now: Date): Promise<ThroughputFacts>
  lookFacts(now: Date): Promise<{ changeDue: boolean; limitNamed: boolean }>
}

export interface TeamPass {
  swept: boolean
  /** wakes this pass added to the record; one found before adds nothing */
  woke: number
}

const hasRoom = (reading: AccountReading, now: Date): boolean =>
  reading.enabled && reading.authOk && reading.open && isFresh(reading, now) && !isSpent(reading, now)

/**
 * One look at the wake conditions of each member that runs: the events every time, the rest when `sweep`. The facts are
 * read first, then a member's wakes are written in one transaction, so a shift takes them together.
 */
export async function teamWakePass(deps: TeamLoopDeps, sweep: boolean): Promise<Result<TeamPass, PortError>> {
  const passes = [
    [QUEUE_MANAGER, queueManagerPass],
    [THROUGHPUT_MANAGER, throughputManagerPass],
  ] as const
  // one member's failed read never costs the other its look: both run to their end, then the first failure counts
  const settled = await Promise.allSettled(
    passes.filter(([member]) => deps.members.includes(member)).map(([, pass]) => pass(deps, sweep)),
  )
  let woke = 0
  for (const one of settled) {
    if (one.status === 'rejected') throw one.reason
    if (!one.value.ok) return one.value
    woke += one.value.value
  }
  return ok({ swept: sweep, woke })
}

async function throughputManagerPass(deps: TeamLoopDeps, sweep: boolean): Promise<Result<number, PortError>> {
  await deps.checkBudget(THROUGHPUT_MANAGER)
  const now = deps.clock.now()
  // first and alone: a sweep read that fails never holds back what wakes at once
  const atOnce = await deps.uow.run(async ({ team }) =>
    ok(await queueAll(team, deps, THROUGHPUT_MANAGER, throughputEventWakes(await team.events(), now), now)),
  )
  if (!atOnce.ok || !sweep) return atOnce
  const facts = await deps.throughputFacts(now)
  const look = isLookTime(now) ? await deps.lookFacts(now) : null
  return deps.uow.run(async ({ team }) => {
    const candidates = [
      ...throughputSweepWakes({ events: await team.events(), facts, now }),
      ...(look ? lookWakes({ ...look, now }) : []),
    ]
    return ok(atOnce.value + (await queueAll(team, deps, THROUGHPUT_MANAGER, candidates, now)))
  })
}

async function queueManagerPass(deps: TeamLoopDeps, sweep: boolean): Promise<Result<number, PortError>> {
  await deps.checkBudget(QUEUE_MANAGER)
  const now = deps.clock.now()
  const raisedLately = oneRaisePerRequest(await deps.errands(now)).filter(
    (errand) =>
      now.getTime() - errand.raisedAt.getTime() <= ERRAND_AGAIN_MS &&
      // the member's own return is the shift that just tried, not the need coming back
      errand.returnedBy !== `team:${QUEUE_MANAGER}`,
  )
  // the friction loop's grouping, over the Errands of 48 hours: a group is a need that came back within them
  const repeats = errandGroups(raisedLately, now, groupKeyOf).map((group) => group.errands)
  const handedBack = await deps.handedBack(now)
  const morning = isMorningLook(now) ? mattersWakes({ now, open: await deps.openMatters(), back: false }) : []
  const swept = sweep ? { stale: await deps.staleWaits(now), lastReadyAt: await deps.lastReadyAt(now) } : null
  const landing = sweep ? await landingWorktrees(deps) : new Set<string>()
  return deps.uow.run(async ({ team, capacity }) => {
    const events = await team.events()
    const candidates = [...eventWakes({ events, repeats, episodeGapMs: EPISODE_GAP_MS, now, handedBack }), ...morning]
    if (swept) {
      const accountHasRoom = (await capacity.latestReadings()).some((reading) => hasRoom(reading, now))
      const aim = await capacity.leadAim()
      // no aim stored yet says nothing about the host
      const hostHasRoom =
        aim === null || countsForAim(await capacity.claims(), await capacity.restingLeads(now, landing)) < aim.target
      candidates.push(...sweepWakes({ ...swept, accountHasRoom, hostHasRoom, now }))
    }
    return ok(await queueAll(team, deps, QUEUE_MANAGER, candidates, now))
  })
}

async function queueAll(
  team: TeamStore,
  deps: Pick<TeamLoopDeps, 'wakesPerDay'>,
  member: MemberName,
  candidates: readonly WakeCandidate[],
  now: Date,
): Promise<number> {
  let woke = 0
  for (const candidate of candidates) {
    const outcome = await queueWake(team, {
      ...candidate,
      member,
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
  return deps.uow.run(async ({ team }) =>
    ok(await queueAll(team, deps, QUEUE_MANAGER, mattersWakes({ now, open, back: true }), now)),
  )
}

/** What the Throughput Manager's sweep looks at, from stored rows. */
export async function readThroughputFacts(sql: SQL, now: Date, self?: LandingInput['self']): Promise<ThroughputFacts> {
  const movable = await readMovableWork(sql, now)
  return {
    movableHours: movable.hours,
    ciRepos: (await readCiTargetFacts(sql, now)).repos,
    ciRepairs: await readWaitingRepairs(sql, now, CI_REPAIR_HOLD_MS),
    ...(await readStepFacts(sql, now, { lowAim: LOW_AIM })),
    flakyTests: await readFlakyTests(sql, now, FLIP_COMMITS),
    landing: await readLandingWatch(sql, now, self),
    hours: (await readCureFacts(sql, LIMIT_HOURS_RUNNING)).hours,
    cures: await openCures(sql, now),
    waiting: await readWaitingRepairs(sql, now),
  }
}

/** The team's wake check: events within a minute (the shift loop's beat included), the sweep every `SWEEP_MS`. */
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
