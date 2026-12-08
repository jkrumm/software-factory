import { type NeedNext, type NeedsModel, type OpenForYouItem, type OpenForYouState } from '@software-factory/contract'
import { format } from './format.ts'
import { count } from './needs.ts'

/** The words of the three lists the owner acts on: what is next for him, what to plan, and what is open for him to read. */

/** Why each list is empty. */
export const EMPTY_CAUSE = {
  next: 'Nothing waits on you.',
  toPlan: 'No product runs dry or lacks a plan.',
  open: 'No Report is unread, waits on a reply or changed.',
} as const

/** "holds 17 rows", "holds 3 Issues", both when both; null when the act frees nothing. */
export function holdsShort({ rows, issues }: NeedNext['holds']): string | null {
  const parts = [
    ...(rows > 0 ? [count(rows, 'row', 'rows')] : []),
    ...(issues > 0 ? [count(issues, 'Issue', 'Issues')] : []),
  ]
  return parts.length ? `holds ${parts.join(', ')}` : null
}

/** Warn only for what waits on his act; a hold he set himself is on purpose. */
const WAITS_ON_HIM: ReadonlySet<NeedNext['kind']> = new Set(['errand', 'decision', 'review', 'gate'])

/** What a line opens: the item that waits, in the peek; a paused Issue; the settings on Needs you; nothing for planning. */
export type NextTarget = { type: 'need'; id: string } | { type: 'issue'; id: string } | { type: 'switches' } | null

function targetOf({ kind, ref }: Pick<NeedNext, 'kind' | 'ref'>): NextTarget {
  if (kind === 'planning') return null
  if (kind === 'switch') return { type: 'switches' }
  if (kind === 'pause') return { type: 'issue', id: ref.replace(/^issue_/, '') }
  return { type: 'need', id: ref }
}

export interface NextLine {
  key: string
  kind: NeedNext['kind']
  words: string
  holds: { words: string; tone: 'warn' | 'neutral' } | null
  /** null for a planning line, which has no age */
  since: string | null
  /** "Default applies 20 Dec", where the factory takes a default if he says nothing */
  defaultWords: string | null
  /** an Errand's last failure */
  tried: string | null
  target: NextTarget
}

/**
 * The lines of `needs.next` in the read's order; the default's date comes from the item the line names. A gate's words add
 * its number, age, holds and date for a reader of text, and this card draws those itself, so it shows the question alone.
 */
export function nextLines({ next, items }: Pick<NeedsModel, 'next' | 'items'>): NextLine[] {
  const defaults = new Map(items.map((item) => [item.id, item.defaultAt]))
  const questions = new Map(items.flatMap((item) => (item.kind === 'gate' ? [[item.id, item.title] as const] : [])))
  return next.map((line) => {
    const holds = holdsShort(line.holds)
    const defaultAt = defaults.get(line.ref)
    return {
      key: `${line.kind}:${line.ref}`,
      kind: line.kind,
      words: questions.get(line.ref) ?? line.words,
      holds: holds ? { words: holds, tone: WAITS_ON_HIM.has(line.kind) ? 'warn' : 'neutral' } : null,
      since: line.since,
      // a comment ask applies nothing itself: its author may take its defaults from that day
      defaultWords: defaultAt
        ? `${line.kind === 'comment' ? 'Defaults may be taken from' : 'Default applies'} ${format.date(new Date(defaultAt), 'day')}`
        : null,
      tried: line.tried,
      target: targetOf(line),
    }
  })
}

const STATE_WORDS: Record<OpenForYouState, string> = {
  unread: 'Unread',
  'comments-open': 'Comments open',
  changed: 'Changed',
}

/** A collection's pages read, else his comments and how many were answered; null for neither. */
function openCounts({ progress, comments }: Pick<OpenForYouItem, 'progress' | 'comments'>): string | null {
  const parts = [
    ...(progress ? [`${progress.read} of ${count(progress.total, 'page', 'pages')} read`] : []),
    ...(comments.owner > 0 ? [`${count(comments.owner, 'comment', 'comments')}, ${comments.answered} answered`] : []),
  ]
  return parts.length ? parts.join(' · ') : null
}

/** How many open items the list shows before it points to Reading. */
export const OPEN_SHOWN = 3

export interface OpenLine {
  key: string
  kind: OpenForYouItem['kind']
  id: string
  title: string
  /** the project, the state word and the counts, one line */
  about: string
}

export function openLines(items: readonly OpenForYouItem[]): { lines: OpenLine[]; more: number } {
  const lines = items.slice(0, OPEN_SHOWN).map((item) => ({
    key: `${item.kind}:${item.id}`,
    kind: item.kind,
    id: item.id,
    title: item.title,
    about: [item.project, STATE_WORDS[item.state], openCounts(item)].filter(Boolean).join(' · '),
  }))
  return { lines, more: items.length - lines.length }
}
