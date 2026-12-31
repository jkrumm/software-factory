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
/** One test red on this many branches within the window the facts cover (24 hours). */
export const RED_BRANCHES = 5
const TEST_APART_MS = 72 * HOUR_MS
/** Processor hours of work another machine could have taken, in 24 hours, that wake while a step host stood idle. */
const OFFLOAD_HOURS = 6
/** A step host under this busy share on average, over the minutes it served, stood idle. */
const IDLE_BUSY_PCT = 50
/** A host that served less than this says nothing about its day. */
const IDLE_SERVING_MINUTES = 60
const OFFLOAD_APART_MS = 24 * HOUR_MS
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
  /** tests failed or flaky on `RED_BRANCHES` branches or more within 24 hours */
  redTests: readonly { repo: string; suite: string; name: string; branches: number }[]
  /** processor hours of the last 24 that stayed on the mini for a removable cause */
  movableHours: number
  /** each step host that served in them: its mean busy share and for how long it served */
  hosts: readonly { busyPct: number | null; servingMinutes: number }[]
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

function testWakes(events: readonly TeamEvent[], facts: ThroughputFacts, now: Date): WakeCandidate[] {
  return facts.redTests.flatMap((test) => {
    const subject = `test:${digest(test.repo, test.suite, test.name)}`
    if (test.branches < RED_BRANCHES || !apart(events, subject, TEST_APART_MS, now)) return []
    return [
      {
        wake: `${subject}:${now.getTime()}`,
        reason: `one test was red on ${test.branches} branches within 24 hours`,
      },
    ]
  })
}

function offloadWakes(events: readonly TeamEvent[], facts: ThroughputFacts, now: Date): WakeCandidate[] {
  const idle = facts.hosts.some(
    (h) => h.busyPct !== null && h.busyPct < IDLE_BUSY_PCT && h.servingMinutes >= IDLE_SERVING_MINUTES,
  )
  if (facts.movableHours < OFFLOAD_HOURS || !idle || !apart(events, 'offload', OFFLOAD_APART_MS, now)) return []
  return [
    {
      wake: key('offload', now.getTime()),
      reason: `${Math.round(facts.movableHours)} processor hours another machine could have taken stayed on the mini in 24 hours while a step host stood under ${IDLE_BUSY_PCT}% busy`,
    },
  ]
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
    ...testWakes(events, facts, now),
    ...offloadWakes(events, facts, now),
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
