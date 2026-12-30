import { GLOBAL_PATH, type PaintAnchor } from './artifact.ts'
import { paintAnchorOf, type ReviewItem } from './review.ts'

/**
 * The owner's marks beside a document: which state each card says, which number stands at its passage, which fold away
 * and where each card stands. All pure; the page measures the places (`components/artifact-margin.tsx`).
 */

export type MarkState = 'Sending' | 'Sent' | 'Being read' | 'In the text' | 'Later' | 'No'

const ANSWER_STATE = { applied: 'In the text', deferred: 'Later', declined: 'No' } as const

/**
 * The one word a card says. Null where there is nothing to say: a mark of the lead's, and a write of the owner's that
 * failed (the card says that itself). The state the server serves decides "Being read"; without one it is left out.
 */
export function markState(item: Pick<ReviewItem, 'author' | 'disposition' | 'state' | 'delivery'>): MarkState | null {
  if (item.delivery) return item.delivery.state === 'failed' ? null : 'Sending'
  if (item.disposition) return ANSWER_STATE[item.disposition.disposition]
  if (item.author !== 'owner') return null
  return item.state === 'reading' ? 'Being read' : 'Sent'
}

/** Whether a mark has a place in the text or on a picture; the others stand at the document's top. */
export const hasPlace = (item: Pick<ReviewItem, 'anchored' | 'path'>): boolean =>
  item.anchored && item.path !== GLOBAL_PATH

/**
 * Whether a tap on a number in the text opens this mark's card: it has a place, the page shows a number there (`tops`,
 * null until the page has said where its marks are) and its write has not failed (a comment the server never got opens
 * from no number, and its retry must be in sight). A narrow document lists every other mark as a card on top.
 */
export const tapOpens = (
  item: Pick<ReviewItem, 'id' | 'anchored' | 'path' | 'delivery'>,
  tops: ReadonlyMap<string, number> | null,
): boolean => hasPlace(item) && item.delivery?.state !== 'failed' && (tops === null || tops.has(item.id))

/**
 * The places with each stored comment standing where its pending card did, until the page reports the new id's place:
 * the pending id is in `places` only as long as the page has not reported again.
 */
export function standingPlaces(
  places: ReadonlyMap<string, number>,
  items: readonly Pick<ReviewItem, 'id' | 'stoodAs'>[],
): ReadonlyMap<string, number> {
  const taken = items.flatMap(({ id, stoodAs }) => {
    const top = stoodAs === undefined || places.has(id) ? undefined : places.get(stoodAs)
    return top === undefined ? [] : [[id, top] as const]
  })
  return taken.length === 0 ? places : new Map([...places, ...taken])
}

/** The number of each placed mark, by the order they were written: an answer or a rewrite never renumbers one. */
export function numberMarks(items: readonly ReviewItem[]): Map<string, number> {
  const placed = items.filter(hasPlace).toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  return new Map(placed.map((item, i) => [item.id, i + 1]))
}

/**
 * An answered mark he has seen: the answer is older than his look at the page before this one (`seenAt`, null: never).
 * An open mark, one still being sent and a failed one never are.
 */
export function isSeenAnswer(item: Pick<ReviewItem, 'disposition' | 'delivery'>, seenAt: string | null): boolean {
  if (!item.disposition || item.delivery || seenAt === null) return false
  return Date.parse(item.disposition.at) <= Date.parse(seenAt)
}

/** What the fold at the end of the column says of the marks it holds. */
export function foldWords(items: readonly Pick<ReviewItem, 'disposition'>[]): string {
  const inText = items.every((item) => item.disposition?.disposition === 'applied')
  return `${items.length} more, all ${inText ? 'in the text' : 'answered'}`
}

/** A passage as the document paints it, with the number that stands at it. */
export interface NumberedAnchor extends PaintAnchor {
  n?: number
}

export const numberedAnchor = (item: ReviewItem, numbers: ReadonlyMap<string, number>): NumberedAnchor => {
  const n = numbers.get(item.id)
  return { ...paintAnchorOf(item), ...(n === undefined ? {} : { n }) }
}

export interface Stacked {
  id: string
  /** where it would stand: the height of its passage */
  want: number
  height: number
}

export const MARK_GAP = 8

/**
 * The top of each card: at its passage, pushed down where two would touch. The one the owner is on (`held`) keeps its
 * height and the ones above it move up out of its way, as far as the column's top allows. Cards with one height keep
 * the order they are given in.
 */
export function stackMarks(cards: readonly Stacked[], held: string | null, gap = MARK_GAP): Map<string, number> {
  const order = cards.toSorted((a, b) => a.want - b.want)
  const tops = order.map((card) => Math.max(0, card.want))
  const at = order.findIndex((card) => card.id === held)
  for (let i = at - 1; i >= 0; i--) {
    tops[i] = Math.min(tops[i] ?? 0, (tops[i + 1] ?? 0) - gap - (order[i]?.height ?? 0))
  }
  // one pass downwards: nothing above the column's top and nothing on the card before it
  let free = 0
  order.forEach((card, i) => {
    const top = Math.max(free, tops[i] ?? 0)
    tops[i] = top
    free = top + card.height + gap
  })
  return new Map(order.map((card, i) => [card.id, tops[i] ?? 0]))
}
