import { type CureLimit, curesLimit, isCureLimit } from '@software-factory/contract'
import { localDay } from '../../kernel/clock.ts'
import { key } from '../../kernel/keys.ts'
import type { TeamEvent } from './record.ts'
import { arrivedWakes, failedShiftWakes, type WakeCandidate } from './wakes.ts'

/**
 * When the Throughput Manager is woken (row thr-wakes), as rules over what is stored: by what limits the factory, never by
 * a clock alone. A referral is not here (`team refer` queues it). A reason names no repo, Issue or test.
 */

export const THROUGHPUT_MANAGER = 'throughput-manager'

const HOUR_MS = 3_600_000
/** Step wait on the mini in the last hour, the Apple slot apart, that wakes. */
const WAIT_MINUTES = 240
/** A slot aim at or under this with a step waiting, for this many minutes of the last hour, wakes. */
export const LOW_AIM = 3
const LOW_AIM_MINUTES = 10
const STEPS_APART_MS = 6 * HOUR_MS
/** One limit for this many judged hours running. */
export const LIMIT_HOURS_RUNNING = 3
/** An hour is judged 90 minutes after it ends: a newest verdict older than this says nothing about now. */
const JUDGED_STALE_MS = 5 * HOUR_MS
/** One test red, then green on the same commit, on this many commits within the window the facts cover (7 days). */
export const FLIP_COMMITS = 3
const TEST_APART_MS = 72 * HOUR_MS
/** Processor hours of work another machine could have taken, in 24 hours, that wake. */
const OFFLOAD_HOURS = 2
const DAY_MS = 24 * HOUR_MS
/** A red batch lasting longer than this wakes, and one with no change named for it this long. */
const RED_BATCH_MS = 2 * HOUR_MS
const UNNAMED_MS = HOUR_MS
const RED_DAY_MINUTES = 60
const CHANCE_SHARE = 0.05
const LET_THROUGH_SHARE = 0.04
/** The key prefixes of the wakes that are one shift a day. */
const DAILY = ['landing', 'test', 'offload']
/** Runner minutes per shipped change over this many times the median of the week before wake. */
const CI_GROWTH = 1.3
/** A repo with fewer shipped changes in the day says nothing. */
const CI_SHIPS = 5
/** The growth times the ships is at least this many runner minutes in the day, or a repo with little CI would wake. */
const CI_EXCESS_MINUTES = 30
const CI_APART_MS = 72 * HOUR_MS
const LOOK_FROM_HOUR = 8
const LOOK_TO_HOUR = 10

/** A repair made or shipped under `REPAIR_JUDGED_MS` ago (`kernel/machine-change.ts`) that nobody has judged. */
export interface WaitingRepair extends CureLimit {
  /** the Issue, or `change <id>` for an act tied to none */
  repair: string
  /** from when a judgement has a day of figures */
  from: Date
}

export interface Stretch {
  from: number
  to: number
}

/** Where one repo with a batch or a release cadence stands against the landing rules; no work repo. */
export interface LandingWatch {
  repo: string
  /** when each landed change that no full run finished for became overdue */
  overdue: readonly Date[]
  /** while a full run was red: until a green one or a flaky verdict */
  red: readonly Stretch[]
  /** the same until a change was named for it */
  unnamed: readonly Stretch[]
  /** the two newest complete days; a figure of a rule the repo lacks is null */
  days: readonly { redMinutes: number; releasesOverCadence: number | null; redNotOwnShare: number | null }[]
  /** of the changes landed in 7 days, the share the quick check let through */
  letThroughShare: number | null
}

export interface ThroughputFacts {
  /** minutes steps waited on the mini in the last 60, the Apple slot apart */
  waitMinutes: number
  /** minutes of the last 60 with a slot aim of `LOW_AIM` or less and a step waiting for a slot */
  lowAimMinutes: number
  /** the newest judged hours, newest first */
  hours: readonly { hour: Date; kind: string; project: string | null }[]
  /** what the open Issues cure */
  cures: readonly CureLimit[]
  /** the repairs that wait for their verdict */
  waiting: readonly WaitingRepair[]
  /** tests red, then green on the same commit, on `FLIP_COMMITS` commits or more within 7 days */
  flakyTests: readonly { repo: string; file: string; name: string; commits: number }[]
  landing: readonly LandingWatch[]
  /** processor hours of the last 24 that stayed on the mini for a removable cause */
  movableHours: number
  /** runner minutes per shipped change of each repo whose name may be said, against the median of the week before */
  ciCost: readonly { repo: string; ships: number; perShip: number | null; median: number | null }[]
}

export const isLookTime = (now: Date): boolean => now.getHours() >= LOOK_FROM_HOUR && now.getHours() < LOOK_TO_HOUR

/** A name as a wake key holds it: the team packet prints keys, and a work repo's words stay out of it. */
const digest = (...names: string[]): string => Bun.hash(JSON.stringify(names)).toString(36)

const tenth = (n: number): number => Math.round(n * 10) / 10

/** Whether no wake under `prefix` arrived within `apartMs`. */
const apart = (events: readonly TeamEvent[], prefix: string, apartMs: number, now: Date): boolean =>
  !arrivedWakes(events, THROUGHPUT_MANAGER).some(
    (wake) => wake.key.startsWith(`${prefix}:`) && now.getTime() - wake.at.getTime() < apartMs,
  )

function stepWakes(events: readonly TeamEvent[], facts: ThroughputFacts, now: Date): WakeCandidate[] {
  const waited = facts.waitMinutes >= WAIT_MINUTES
  const aimed = facts.lowAimMinutes >= LOW_AIM_MINUTES
  if ((!waited && !aimed) || !apart(events, 'steps', STEPS_APART_MS, now)) return []
  const reason = waited
    ? `steps waited ${Math.round(facts.waitMinutes)} minutes on the mini in the last hour`
    : `the slot aim was ${LOW_AIM} or less with a step waiting for ${facts.lowAimMinutes} minutes of the last hour`
  return [{ wake: key('steps', now.getTime()), reason }]
}

/**
 * The newest judged hours name one limit running, no Issue at work cures it and no young repair of it waits for its
 * verdict. One wake a day per limit and project.
 */
function limitWakes(facts: ThroughputFacts, now: Date): WakeCandidate[] {
  const last = facts.hours.slice(0, LIMIT_HOURS_RUNNING)
  const [newest] = last
  if (!newest || last.length < LIMIT_HOURS_RUNNING || now.getTime() - newest.hour.getTime() > JUDGED_STALE_MS) return []
  const { kind, project } = newest
  if (!isCureLimit(kind)) return []
  const running = last.every(
    (h, i) => h.kind === kind && h.project === project && newest.hour.getTime() - h.hour.getTime() === i * HOUR_MS,
  )
  const repaired = [...facts.cures, ...facts.waiting].some((cure) => curesLimit(cure, { kind, project }))
  if (!running || repaired) return []
  return [
    {
      wake: key('limit', kind, project === null ? 'all' : digest(project), localDay(now)),
      reason: `the limit ${kind} was named ${LIMIT_HOURS_RUNNING} hours running and no Issue at work cures it`,
    },
  ]
}

/** When the newest wake under `prefix` arrived, but no longer than 24 hours ago: what is older was seen. */
function seenUntil(events: readonly TeamEvent[], prefix: string, now: Date): number {
  const woken = arrivedWakes(events, THROUGHPUT_MANAGER)
    .filter((wake) => wake.key.startsWith(`${prefix}:`))
    .map((wake) => wake.at.getTime())
  return Math.max(now.getTime() - DAY_MS, ...woken)
}

/** One figure of the landing rules: whether a repo breaks it since `since`, and what a wake says of it. */
interface LandingFigure {
  figure: string
  broken: (repo: LandingWatch, since: number) => boolean
  words: string
}

const lasted = (stretches: readonly Stretch[], ms: number, since: number): boolean =>
  stretches.some((stretch) => stretch.to > since && stretch.to - stretch.from > ms)

const bothDays = (repo: LandingWatch, over: (day: LandingWatch['days'][number]) => boolean): boolean =>
  repo.days.length === 2 && repo.days.every(over)

const LANDING_FIGURES: readonly LandingFigure[] = [
  {
    figure: 'overdue',
    broken: (repo, since) => repo.overdue.some((due) => due.getTime() > since),
    words: 'a batch was 2 hours overdue',
  },
  {
    figure: 'red-batch',
    broken: (repo, since) => lasted(repo.red, RED_BATCH_MS, since) || lasted(repo.unnamed, UNNAMED_MS, since),
    words: 'a batch was red over 2 hours, or 60 minutes with no change named',
  },
  {
    figure: 'master-red',
    broken: (repo) => bothDays(repo, (day) => day.redMinutes > RED_DAY_MINUTES),
    words: `the default branch was red over ${RED_DAY_MINUTES} minutes two days running`,
  },
  {
    figure: 'cadence',
    broken: (repo) => bothDays(repo, (day) => (day.releasesOverCadence ?? 0) > 0),
    words: 'releases were over the cadence two days running',
  },
  {
    figure: 'chance',
    broken: (repo) => bothDays(repo, (day) => (day.redNotOwnShare ?? 0) > CHANCE_SHARE),
    words: `over ${CHANCE_SHARE * 100} % of red pull request runs were not the change's own two days running`,
  },
  {
    figure: 'let-through',
    broken: (repo) => (repo.letThroughShare ?? 0) > LET_THROUGH_SHARE,
    words: `over ${LET_THROUGH_SHARE * 100} % of the changes landed in 7 days were let through`,
  },
]

/** One wake a day per figure, however many repos break it. */
function landingWakes(events: readonly TeamEvent[], facts: ThroughputFacts, now: Date): WakeCandidate[] {
  return LANDING_FIGURES.flatMap(({ figure, broken, words }) => {
    const since = seenUntil(events, `landing:${figure}`, now)
    const repos = facts.landing.filter((repo) => broken(repo, since)).length
    if (repos === 0) return []
    return [
      { wake: key('landing', figure, localDay(now)), reason: `${words}, in ${repos} repo${repos === 1 ? '' : 's'}` },
    ]
  })
}

function testWakes(events: readonly TeamEvent[], facts: ThroughputFacts, now: Date): WakeCandidate[] {
  return facts.flakyTests.flatMap((test) => {
    const subject = `test:${digest(test.repo, test.file, test.name)}`
    if (test.commits < FLIP_COMMITS || !apart(events, subject, TEST_APART_MS, now)) return []
    return [
      {
        wake: `${subject}:${now.getTime()}`,
        reason: `one test was red, then green on the same commit, on ${test.commits} commits within 7 days`,
      },
    ]
  })
}

function offloadWakes(facts: ThroughputFacts, now: Date): WakeCandidate[] {
  if (facts.movableHours < OFFLOAD_HOURS) return []
  return [
    {
      wake: key('offload', localDay(now)),
      reason: `${Math.round(facts.movableHours)} processor hours another machine could have taken stayed on the mini in 24 hours`,
    },
  ]
}

/**
 * The landing rules, the flaky tests and the movable work are one shift a day: from the morning look's hour, the first sweep
 * that finds any of them wakes for all it finds, and no later one of that day adds to them.
 */
function dailyWakes(events: readonly TeamEvent[], facts: ThroughputFacts, now: Date): WakeCandidate[] {
  if (now.getHours() < LOOK_FROM_HOUR) return []
  const woken = arrivedWakes(events, THROUGHPUT_MANAGER).some(
    (wake) => DAILY.some((prefix) => wake.key.startsWith(`${prefix}:`)) && localDay(wake.at) === localDay(now),
  )
  if (woken) return []
  return [...landingWakes(events, facts, now), ...testWakes(events, facts, now), ...offloadWakes(facts, now)]
}

function ciCostWakes(events: readonly TeamEvent[], facts: ThroughputFacts, now: Date): WakeCandidate[] {
  return facts.ciCost.flatMap(({ repo, ships, perShip, median }) => {
    const subject = `ci-cost:${digest(repo)}`
    if (ships < CI_SHIPS || perShip === null || median === null || perShip <= median * CI_GROWTH) return []
    if ((perShip - median) * ships < CI_EXCESS_MINUTES) return []
    if (!apart(events, subject, CI_APART_MS, now)) return []
    return [
      {
        wake: `${subject}:${now.getTime()}`,
        reason: `runner minutes per shipped change in one repo are ${tenth(perShip)} on ${ships} ships, against a median of ${tenth(median)} the week before`,
      },
    ]
  })
}

/** What wakes at once, read on every pass. */
export function throughputEventWakes(events: readonly TeamEvent[], now: Date): WakeCandidate[] {
  return failedShiftWakes(events, THROUGHPUT_MANAGER, now)
}

/** What the sweep wakes on. */
export function throughputSweepWakes(input: {
  events: readonly TeamEvent[]
  facts: ThroughputFacts
  now: Date
}): WakeCandidate[] {
  const { events, facts, now } = input
  return [
    ...stepWakes(events, facts, now),
    ...limitWakes(facts, now),
    ...dailyWakes(events, facts, now),
    ...ciCostWakes(events, facts, now),
  ]
}

/** The daily look: none unless a change is due a judgement or a limit was named in the last 24 hours. */
export function lookWakes(input: { now: Date; changeDue: boolean; limitNamed: boolean }): WakeCandidate[] {
  const { now, changeDue, limitNamed } = input
  if (!isLookTime(now) || (!changeDue && !limitNamed)) return []
  const why = [changeDue && 'a change is due a judgement', limitNamed && 'a limit was named in the last 24 hours']
  return [{ wake: key('look', localDay(now)), reason: `the daily look: ${why.filter(Boolean).join(', ')}` }]
}
