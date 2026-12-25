import type { PlanHolder, PlanNow } from '@software-factory/contract'

/**
 * Where a plan stands, whom it waits for and when it is over: the first that fits of later, over, proving, building,
 * waiting. Pure, derived on every look; `read/plan-roadmap.ts` and `read/later-plans.ts` load its facts.
 */

/** One row of a plan as the answer reads it; a row whose Issue closed without shipping is left out. */
export interface PlanStateRow {
  /** true until its Issue closes, wherever its file lies */
  open: boolean
  measurement: boolean
  /** a lead works on it, or it can start */
  underway: boolean
  /** what holds it while it is not underway; null when nothing of its own does */
  holder: PlanHolder | null
  /** the why of a held or stranded root */
  why: string | null
  /** since when its root has stood */
  since: Date | null
  /** its next known date: a date gate, a days wait, an owner gate's default */
  date: Date | null
  closedAt: Date | null
}

/** Why a plan is not being built: its plan.md says later, or the owner paused or shelved it. */
export type PlanParked =
  | { kind: 'paused' | 'shelved' }
  /** `after`: the plans its later block waits for; none: the owner takes the block out */
  | { kind: 'later'; after: readonly string[]; when: string | null }

/** The holders, the first that occurs among the open rows names the wait. */
const HOLDERS: readonly PlanHolder[] = ['you', 'stopped', 'plan', 'release', 'pull_request', 'date']
const SENTENCE_MAX = 160
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const dayOf = (at: Date, now: Date): string => {
  const year = at.getUTCFullYear() === now.getUTCFullYear() ? '' : ` ${at.getUTCFullYear()}`
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}${year}`
}
const cut = (text: string): string => (text.length > SENTENCE_MAX ? `${text.slice(0, SENTENCE_MAX - 1)}…` : text)
const sorted = (dates: readonly (Date | null)[]): Date[] =>
  dates.flatMap((date) => (date ? [date] : [])).sort((a, b) => a.getTime() - b.getTime())

const answer = (
  state: PlanNow['state'],
  words: readonly string[],
  over: { holder?: PlanHolder | null; since?: Date | undefined; until?: Date | undefined } = {},
): PlanNow => ({
  state,
  holder: over.holder ?? null,
  since: over.since?.toISOString() ?? null,
  until: over.until?.toISOString() ?? null,
  sentence: cut(words.filter(Boolean).join(' ')),
})

/** The answer of a plan whose rows are all closed; `at` is the last close among them. */
export function planOver(input: { now: Date; at: Date | null; built: number }): PlanNow {
  const { now, at, built } = input
  return answer('over', [built > 0 ? `All ${built} built.` : '', at ? `Finished on ${dayOf(at, now)}.` : 'Finished.'], {
    since: at ?? undefined,
  })
}

function parkedOf(parked: PlanParked, built: string): PlanNow {
  if (parked.kind !== 'later')
    return answer('later', [parked.kind === 'paused' ? 'Paused by you.' : 'Shelved by you.', built], { holder: 'you' })
  if (parked.after.length > 0)
    return answer('later', [`Later. Starts after ${parked.after.join(', ')}.`], { holder: 'plan' })
  return answer('later', [parked.when ? `Later: ${parked.when}` : 'Later, until you take it up.'], { holder: 'you' })
}

function waitingWords(holder: PlanHolder | null, why: string | null, until: Date | undefined, now: Date): string {
  switch (holder) {
    case 'you':
      return 'The rest waits for you.'
    case 'stopped':
      return why ? `The rest is stopped: ${why}.` : 'The rest is stopped.'
    case 'plan':
      return 'The rest waits for work outside this plan.'
    case 'release':
      return 'The rest waits for a release.'
    case 'pull_request':
      return 'The rest waits for a pull request.'
    case 'date':
      return until ? `The rest starts on ${dayOf(until, now)}.` : 'The rest waits for a date.'
    case null:
      return 'The rest waits.'
  }
}

export function planStateOf(input: { now: Date; parked: PlanParked | null; rows: readonly PlanStateRow[] }): PlanNow {
  const { now, parked, rows } = input
  const open = rows.filter((row) => row.open)
  const builds = rows.filter((row) => !row.measurement)
  const done = builds.filter((row) => !row.open).length
  const built = builds.length > 0 ? `${done} of ${builds.length} built.` : ''

  if (parked) return parkedOf(parked, built)
  if (rows.length === 0) return answer('waiting', ['No rows yet.'])
  if (open.length === 0)
    return planOver({ now, at: sorted(rows.map((row) => row.closedAt)).at(-1) ?? null, built: done })
  if (open.every((row) => row.measurement)) {
    const until = sorted(open.map((row) => row.date)).at(-1)
    return answer('proving', [built, until ? `Measuring until ${dayOf(until, now)}.` : 'Measuring.'], { until })
  }
  if (open.some((row) => row.underway)) return answer('building', [built, 'Work is under way.'])

  const holder = HOLDERS.find((one) => open.some((row) => row.holder === one)) ?? null
  const holding = holder === null ? [] : open.filter((row) => row.holder === holder)
  const until = sorted(open.map((row) => row.date))[0]
  const why = holding.find((row) => row.why)?.why ?? null
  return answer('waiting', [built, waitingWords(holder, why, until, now)], {
    holder,
    since: sorted(holding.map((row) => row.since))[0],
    until,
  })
}
