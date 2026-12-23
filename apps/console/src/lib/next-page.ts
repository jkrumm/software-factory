import { type NeedNext, type NeedsModel, YOURS_KINDS } from '@software-factory/contract'

/** The words of the lists the owner acts on: what waits on him, which product to plan, and what is new to read. */

/** Why each list is empty. */
export const EMPTY_CAUSE = {
  waits: 'Nothing waits on you.',
  toPlan: 'No product runs dry or lacks a plan.',
  toRead: 'Nothing is new to read.',
} as const

/** What waits on his act is lit. */
const WAITS_ON_HIM: ReadonlySet<string> = new Set(YOURS_KINDS)

/** What a line opens: the item that waits, on Needs you; nothing for planning. */
export type WaitsTarget = { type: 'need'; id: string } | null

function targetOf({ kind, ref }: Pick<NeedNext, 'kind' | 'ref'>): WaitsTarget {
  return kind === 'planning' ? null : { type: 'need', id: ref }
}

/** The holds he set himself (a drain, a plan pause, a paused Issue): switches of his, not things that wait on him. */
const HIS_SWITCHES: ReadonlySet<string> = new Set<NeedNext['kind']>(['switch', 'pause'])

export interface WaitsLine {
  key: string
  kind: NeedNext['kind']
  words: string
  /** an act that waits on him, not a planning line */
  acts: boolean
  /** null for a planning line, which has no age */
  since: string | null
  target: WaitsTarget
}

/**
 * The lines of `needs.next` in the read's order, one line each, without his own switches. A gate's words add its number, age, holds and date for a
 * reader of text, and the line draws its age itself, so it shows the question alone.
 */
export function waitsLines({ next, items }: Pick<NeedsModel, 'next' | 'items'>): WaitsLine[] {
  const questions = new Map(items.flatMap((item) => (item.kind === 'gate' ? [[item.id, item.title] as const] : [])))
  return next
    .filter((line) => !HIS_SWITCHES.has(line.kind))
    .map((line) => ({
      // a product may hold its planning line and an opened window's: the words tell them apart
      key: line.kind === 'planning' ? `${line.kind}:${line.ref}:${line.words}` : `${line.kind}:${line.ref}`,
      kind: line.kind,
      words: questions.get(line.ref) ?? line.words,
      acts: WAITS_ON_HIM.has(line.kind),
      since: line.since,
      target: targetOf(line),
    }))
}

/**
 * The lines a card with room for `room` shows, in the read's order, and how many of what waits on him are not among them.
 * A short card gives up the planning line before an act of his. `yours` is Needs you's own count, so the
 * lit lines and `more` add up to the figure the headline says.
 */
export function waitsShown(
  lines: readonly WaitsLine[],
  yours: number,
  room: number,
): { shown: WaitsLine[]; more: number } {
  const kept = new Set([...lines].sort((a, b) => Number(b.acts) - Number(a.acts)).slice(0, room))
  const shown = lines.filter((line) => kept.has(line))
  return { shown, more: Math.max(0, yours - shown.filter((line) => line.acts).length) }
}
