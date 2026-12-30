/**
 * A repo whose test work runs away from the mini (Issue 13159). The test line and the lead aim are the mini's: they hold
 * back a lead whose tests would lengthen them. A lead whose repo's steps run on another host does not, so it passes the
 * line, and the aim by a few leads, while such a host is free.
 */
import type { PressureThreshold } from '../../kernel/remote-pressure.ts'
import { admits, diskFullWhy, idleCores, isStepHost, type RemoteOffer } from '../../kernel/step-hosts.ts'
import { hostRefusal, type RemoteReading } from './remote.ts'

/** The window the share is read over. */
export const AWAY_WINDOW_MS = 7 * 24 * 60 * 60_000
/** Fewer measured step runs than this say nothing of a repo. */
const AWAY_MIN_RUNS = 20
/**
 * The share of a repo's step CPU that ran off the mini, from which its leads run away. In raw seconds: a VPS second does
 * about a third of a mini second's work, so a weighted share would read lower. On 30 December 2026 software-factory,
 * basalt-ui and argo stood at 0.66 to 0.75 raw and every Apple and Rust repo under 0.25.
 */
const AWAY_SHARE = 0.5
/** How far such a lead may pass the lead aim: each costs the mini about 0.3 cores and 0.25 GiB (measured 2026-12-30). */
export const AWAY_EXTRA_LEADS = 4
/** A host has room for the steps with this many cores free. */
const AWAY_FREE_CORES = 4
/** An older reading of a host says nothing of it now. */
const AWAY_READING_MAX_AGE_MS = 2 * 60_000

/** The measured step runs of one repo on one host over the window; a null host is the mini. */
export interface StepShareRow {
  repo: string
  host: string | null
  cpuSeconds: number
  runs: number
}

/** Per repo the share of step CPU that ran off the mini; null under `AWAY_MIN_RUNS` measured runs, or with no CPU. */
export function awayShare(rows: readonly StepShareRow[]): Map<string, number | null> {
  const sums = new Map<string, { away: number; all: number; runs: number }>()
  for (const row of rows) {
    const sum = sums.get(row.repo) ?? { away: 0, all: 0, runs: 0 }
    sums.set(row.repo, {
      away: sum.away + (isStepHost(row.host) ? row.cpuSeconds : 0),
      all: sum.all + row.cpuSeconds,
      runs: sum.runs + row.runs,
    })
  }
  return new Map(
    [...sums].map(([repo, s]) => [repo, s.runs < AWAY_MIN_RUNS || s.all <= 0 ? null : s.away / s.all] as const),
  )
}

export const runsAway = (share: number | null | undefined): boolean => share != null && share >= AWAY_SHARE

/** A step host as its newest probe answered; `answer` null: it has not yet. */
export interface ProbedHost {
  name: string
  /** the projects whose declared steps it takes */
  projects: readonly string[]
  answer: { reading: RemoteReading; offer?: RemoteOffer | undefined } | null
}

/** A probed host with what placement weighs beside its answer (`hostRefusal`). */
export interface AwayHost extends ProbedHost {
  /** the steps running or placed on it */
  holding: number
  pressure: PressureThreshold
  /** why it is held after runs that never started; absent: it is not */
  heldWhy?: string | undefined
}

/** The first host that takes the project's steps and has room for them now; null: none, the lead waits as any other. */
export function freeHost(hosts: readonly AwayHost[], project: Parameters<typeof admits>[1], now: Date): string | null {
  const free = hosts.find(({ name, projects, answer, holding, pressure, heldWhy }) => {
    if (!admits(projects, project) || answer === null) return false
    const { reading, offer } = answer
    if (now.getTime() - reading.at.getTime() > AWAY_READING_MAX_AGE_MS) return false
    if (hostRefusal({ reading, holding, pressure, heldWhy, offer, label: name })) return false
    if (diskFullWhy(reading) !== null) return false
    return idleCores({ reading, holders: [], now }) >= AWAY_FREE_CORES
  })
  return free?.name ?? null
}
