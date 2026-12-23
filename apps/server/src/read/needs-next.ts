import {
  type NeedItem,
  type NeedNext,
  type NeedNextKind,
  NEED_NEXT_KINDS,
  NEEDS_NEXT_MAX,
  type RoadmapModel,
  YOURS_KINDS,
} from '@software-factory/contract'
import { gateWords, plural } from './roadmap-roots.ts'

/** `next` of the owner's list: his acts by what they free, then the planning he owes. */

/** A planning line of one product. The roadmap has no work repo on it, so every caller may read it. */
export interface Planning {
  product: string
  words: string
}

/** An open referral to planning, with the words only a caller other than the read token sees. */
export interface PlanningAsk {
  referral: string
  from: string
  about: string
  ask: string
  by: string
}

/** How many referrals to planning get a line of their own; the last says how many more wait. */
const PLANNING_ASKS_MAX = 2

function askLines(asks: readonly PlanningAsk[], redact: boolean): NeedNext[] {
  const shown = asks.slice(0, PLANNING_ASKS_MAX)
  const more = asks.length - shown.length
  return shown.map((ask, i) => ({
    kind: 'planning',
    ref: ask.referral,
    words: `${ask.from} asks planning${redact ? '' : `: ${ask.ask} (${ask.about})`}, by ${dayOf(ask.by)}${
      more > 0 && i === shown.length - 1 ? `; ${more} more` : ''
    }`,
    holds: { rows: 0, issues: 0 },
    since: null,
    tried: null,
  }))
}

/** A date as the line says it: `11 Dec`. */
const dayOf = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/**
 * The product that runs dry first, as one line: its runnable days, then the rows that wait on dates, apart, with the next
 * date. Of those that run dry, the one with the fewest runnable days; with none, the first one the roadmap says has no open row.
 */
export function planningOf(roadmap: Pick<RoadmapModel, 'groups' | 'toPlan'>): Planning | null {
  const products = new Map(roadmap.groups.flatMap((group) => group.products.map((p) => [p.name, p] as const)))
  const runnableOf = (product: string): number => products.get(product)?.horizon.days ?? 0
  const [driest] = roadmap.toPlan
    .filter((entry) => entry.health === 'runsDry')
    .sort((a, b) => runnableOf(a.product) - runnableOf(b.product))
  // a later plan waits for its release, not for planning
  const entry = driest ?? roadmap.toPlan.find((one) => one.health === 'noPlan')
  if (!entry) return null
  if (!driest) return { product: entry.product, words: `plan ${entry.product}, no open row, ${entry.start}` }
  const dated = products.get(entry.product)?.dated
  const waiting =
    dated && dated.rows > 0 && dated.next !== null
      ? `; ${dated.rows} ${dated.rows === 1 ? 'row waits' : 'rows wait'} on their dates, next ${dayOf(dated.next)}`
      : ''
  return {
    product: entry.product,
    words: `plan ${entry.product}, ${plural(runnableOf(entry.product), 'day')} runnable${waiting}, ${entry.start}`,
  }
}

/** The later plans whose window has opened, a line each. */
export function windowsOf(roadmap: Pick<RoadmapModel, 'toPlan'>): Planning[] {
  return roadmap.toPlan
    .filter((entry) => entry.health === 'window')
    .map((entry) => ({ product: entry.product, words: `${entry.product}: ${entry.why}, ${entry.start}` }))
}

/** How many opened windows get a line of their own, fewer where they would push the last act off the list. */
const WINDOWS_MAX = 2

const planningLine = ({ product, words }: Planning): NeedNext => ({
  kind: 'planning',
  ref: product,
  words,
  holds: { rows: 0, issues: 0 },
  since: null,
  tried: null,
})

const yours: ReadonlySet<string> = new Set(YOURS_KINDS)
const weightOf = (line: NeedNext): number => line.holds.rows + line.holds.issues
const rankOf = (kind: NeedNextKind): number => NEED_NEXT_KINDS.indexOf(kind)

/**
 * The list, from the items as the caller may read them (redacted already). An act of his is listed whatever it holds.
 * Switches and pauses are not on it: they are his own settings, shown on Needs you.
 */
export function nextOf(input: {
  items: readonly NeedItem[]
  planning: Planning | null
  /** opened windows of later plans */
  windows?: readonly Planning[]
  /** open referrals to planning, oldest first */
  asks?: readonly PlanningAsk[]
  redact?: boolean
}): NeedNext[] {
  const acts = input.items.flatMap((item): NeedNext[] => {
    if (!yours.has(item.kind)) return []
    const holds = { rows: item.holds.rows, issues: item.holds.issues.length }
    // a gate's title is its question: the line adds what tells him what answering frees and when it answers itself
    const words =
      item.kind === 'gate'
        ? gateWords({
            question: item.title,
            id: item.id,
            ageMs: item.ageMs,
            holdsRows: holds.rows,
            holdsIssues: holds.issues,
            defaultAt: item.defaultAt,
          })
        : item.title
    return [
      {
        kind: item.kind as NeedNextKind,
        ref: item.id,
        words,
        holds,
        since: item.since,
        tried: item.tried,
      },
    ]
  })
  const ranked = acts.sort(
    (a, b) =>
      weightOf(b) - weightOf(a) || rankOf(a.kind) - rankOf(b.kind) || (a.since ?? '').localeCompare(b.since ?? ''),
  )
  const owed = askLines(input.asks ?? [], input.redact ?? false)
  if (input.planning) owed.push(planningLine(input.planning))
  const room = NEEDS_NEXT_MAX - owed.length - Math.min(ranked.length, 1)
  owed.push(...(input.windows ?? []).slice(0, Math.min(WINDOWS_MAX, room)).map(planningLine))
  return [...ranked.slice(0, NEEDS_NEXT_MAX - owed.length), ...owed]
}
