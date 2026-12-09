import { type NeedNext, type NeedsModel } from '@software-factory/contract'

/** The words of the lists the owner acts on: what waits on him, which product to plan, and what is new to read. */

/** Why each list is empty. */
export const EMPTY_CAUSE = {
  waits: 'Nothing waits on you.',
  toPlan: 'No product runs dry or lacks a plan.',
  toRead: 'Nothing is new to read.',
} as const

/** What waits on his act is lit; a hold he set himself is on purpose. */
const WAITS_ON_HIM: ReadonlySet<NeedNext['kind']> = new Set(['errand', 'decision', 'review', 'gate'])

/** What a line opens: the item that waits, on Needs you; a paused Issue; the settings on Needs you; nothing for planning. */
export type WaitsTarget = { type: 'need'; id: string } | { type: 'issue'; id: string } | { type: 'switches' } | null

function targetOf({ kind, ref }: Pick<NeedNext, 'kind' | 'ref'>): WaitsTarget {
  if (kind === 'planning') return null
  if (kind === 'switch') return { type: 'switches' }
  if (kind === 'pause') return { type: 'issue', id: ref.replace(/^issue_/, '') }
  return { type: 'need', id: ref }
}

export interface WaitsLine {
  key: string
  kind: NeedNext['kind']
  words: string
  /** an act that waits on him, not a hold he set */
  acts: boolean
  /** null for a planning line, which has no age */
  since: string | null
  target: WaitsTarget
}

/**
 * The lines of `needs.next` in the read's order, one line each. A gate's words add its number, age, holds and date for a
 * reader of text, and the line draws its age itself, so it shows the question alone.
 */
export function waitsLines({ next, items }: Pick<NeedsModel, 'next' | 'items'>): WaitsLine[] {
  const questions = new Map(items.flatMap((item) => (item.kind === 'gate' ? [[item.id, item.title] as const] : [])))
  return next.map((line) => ({
    key: `${line.kind}:${line.ref}`,
    kind: line.kind,
    words: questions.get(line.ref) ?? line.words,
    acts: WAITS_ON_HIM.has(line.kind),
    since: line.since,
    target: targetOf(line),
  }))
}
