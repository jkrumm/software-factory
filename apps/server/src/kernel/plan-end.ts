import type { PlanEnd, PlanStepKind } from '@software-factory/contract'
import { dayOf } from './plan-state.ts'

/**
 * When a plan ends and what comes next, for every page alike. Pure; `read/plan-roadmap.ts` loads the facts.
 *
 * The end is the latest of three: the plan's own pace over the steps left, the longest chain of usual step times with the
 * days and dates it waits for (so it never ends before a date), and that work over the agents it runs at once. Measured halfway through the 40 finished
 * plans of 29 December 2026 the chain alone said a tenth of the time it took, the pace 0.4 of it: its last steps take
 * longer than its first, so the pace is stretched by `PACE_TAIL` (typical miss then: a factor of 1.9).
 */
export const PACE_TAIL = 2.5
/** fewer shipped steps say nothing about a pace */
const PACE_STEPS = 3
const HOUR_MS = 3_600_000

export interface PlanEndStep {
  id: string
  /** the usual working minutes of its size */
  minutes: number
  /** not before this time: its own date, or the days after a shipped blocker */
  notBefore: number | null
  /** the open steps it waits for, each with the days after it */
  after: readonly { id: string; days: number }[]
}

export interface PlanEndFacts {
  now: Date
  /** why nothing can be said; the plan has no end then */
  unknown: string | null
  /** every step not shipped, reads included */
  open: readonly PlanEndStep[]
  /** the open build steps that wait for more than a date: the ones the pace is of */
  paced: ReadonlySet<string>
  /** the build steps shipped, when the first of them was filed and the last one closed */
  shipped: { steps: number; since: number; until: number } | null
  atOnce: number
}

export interface PlanEndAnswer {
  end: PlanEnd
  /** the steps the end hangs on; none for an unknown end or one by pace */
  decides: ReadonlySet<string>
}

/** The longest chain that ends at each open step, as a time, and the steps of the one that ends last. */
function chainOf(now: number, open: readonly PlanEndStep[]) {
  const byId = new Map(open.map((step) => [step.id, step]))
  const done = new Map<string, { at: number; from: string | null; dated: boolean }>()
  const finish = (id: string): { at: number; from: string | null; dated: boolean } => {
    const known = done.get(id)
    if (known) return known
    // a cycle reads as nothing before it
    done.set(id, { at: now, from: null, dated: false })
    const step = byId.get(id) as PlanEndStep
    let start = now
    let from: string | null = null
    let dated = false
    for (const before of step.after) {
      if (!byId.has(before.id)) continue
      const up = finish(before.id)
      const at = up.at + before.days * 24 * HOUR_MS
      if (at <= start) continue
      start = at
      from = before.id
      dated = up.dated || before.days > 0
    }
    if (step.notBefore !== null && step.notBefore > start) {
      start = step.notBefore
      from = null
      dated = true
    }
    const answer = { at: start + (step.minutes / 60) * HOUR_MS, from, dated }
    done.set(id, answer)
    return answer
  }
  let last: string | null = null
  for (const step of open) if (last === null || finish(step.id).at > finish(last).at) last = step.id
  const steps = new Set<string>()
  for (let at = last; at !== null && !steps.has(at); at = finish(at).from) steps.add(at)
  return { at: last === null ? now : finish(last).at, dated: last !== null && finish(last).dated, steps }
}

const known = (now: number, at: number, by: Exclude<PlanEnd['by'], 'unknown'>): PlanEnd => ({
  endsAt: new Date(at).toISOString(),
  hoursLeft: Math.round(((at - now) / HOUR_MS) * 10) / 10,
  by,
  why: null,
})

export function planEndOf(facts: PlanEndFacts): PlanEndAnswer {
  const now = facts.now.getTime()
  if (facts.unknown !== null)
    return { end: { endsAt: null, hoursLeft: null, by: 'unknown', why: facts.unknown }, decides: new Set() }

  const chain = chainOf(now, facts.open)
  const work = facts.open.reduce((sum, step) => sum + (facts.paced.has(step.id) ? step.minutes : 0), 0)
  const places = now + (work / Math.max(1, facts.atOnce) / 60) * HOUR_MS
  const { shipped } = facts
  const pace =
    shipped && shipped.steps >= PACE_STEPS && facts.paced.size > 0
      ? now + (PACE_TAIL * facts.paced.size * Math.max(0, shipped.until - shipped.since)) / shipped.steps
      : null

  // what the agents at once or the pace take longer for hangs on every step left, not on a chain
  const rate = Math.max(places, pace ?? 0)
  if (rate > chain.at) return { end: known(now, rate, 'pace'), decides: new Set() }
  return { end: known(now, chain.at, chain.dated ? 'date' : 'chain'), decides: chain.steps }
}

const the = (count: number): string => (count === 1 ? 'one' : String(count))
/** more steps behind the ones at work are no "last" ones */
const LAST_STEPS = 5

/** What comes next in a plan, in one short line. */
export function planNextOf(input: {
  now: Date
  /** the build steps by kind */
  steps: readonly PlanStepKind[]
  paused: boolean
  /** why nothing of it moves, where it waits */
  waits: string | null
  /** the earliest date a read of what shipped waits for */
  read: Date | null
}): string {
  if (input.paused) return 'Paused'
  const count = (kind: PlanStepKind): number => input.steps.filter((step) => step === kind).length
  const open = input.steps.length - count('shipped')
  if (open === 0)
    return input.read ? `What shipped is read on ${dayOf(input.read, input.now)}` : 'What shipped is read next'
  const atWork = count('at_work')
  const rest = open - atWork
  if (atWork > 0) {
    if (rest === 0) return atWork === 1 ? '1 at work, the last one' : `${atWork} at work, the last ones`
    return rest <= LAST_STEPS
      ? `${atWork} at work, then the last ${the(rest)}`
      : `${atWork} at work, ${rest} after them`
  }
  if (count('stuck') > 0) return count('stuck') === 1 ? '1 step is stopped' : `${count('stuck')} steps are stopped`
  if (count('can_start') > 0) return `${count('can_start')} can start`
  return input.waits ?? (rest === 1 ? '1 step waits' : `${rest} steps wait`)
}
