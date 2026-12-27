import { CROP_FAILED, type MarkView, PROBE_PATTERN } from '@software-factory/contract'

// The owner's marks as a project's tab and Needs you word them; pure, so every word and count has a test.

const PROBE = new RegExp(PROBE_PATTERN)

/** What the owner sees of an answer: every mark he sent, never a draft and never a test of the path. */
export const ownMarks = (marks: readonly MarkView[]): MarkView[] =>
  marks.filter((mark) => mark.state !== 'draft' && !PROBE.test(mark.comment))

const MARK_GROUPS = ['open', 'answered', 'kept'] as const
export type MarkGroup = (typeof MARK_GROUPS)[number]

export const GROUP_WORDS: Record<MarkGroup, string> = {
  open: 'Open',
  answered: 'Answered',
  kept: 'Kept for the next sitting',
}

const groupOf = (mark: Pick<MarkView, 'disposition'>): MarkGroup => {
  if (mark.disposition === null) return 'open'
  return mark.disposition === 'deferred' ? 'kept' : 'answered'
}

/** The groups that hold a mark, each with its marks in the order given (the API's: newest first). */
export const groupMarks = (marks: readonly MarkView[]): { group: MarkGroup; marks: MarkView[] }[] =>
  MARK_GROUPS.map((group) => ({ group, marks: marks.filter((mark) => groupOf(mark) === group) })).filter(
    (entry) => entry.marks.length > 0,
  )

/** The marks no one has answered. */
export const openCount = (marks: readonly MarkView[]): number =>
  ownMarks(marks).filter((mark) => groupOf(mark) === 'open').length

/** What became of a mark, in a word or two; null where its group (Open) already says it. */
export const answerWords = (mark: Pick<MarkView, 'disposition' | 'lost'>): string | null => {
  if (mark.disposition === 'applied') return 'Applied'
  if (mark.disposition === 'declined') return 'Declined'
  if (mark.disposition === 'deferred') return 'Kept for the next sitting'
  return mark.lost ? 'No longer found on the page' : null
}

export const markNumber = (id: string): number => Number(id.replace(/^mark_/, ''))

/** Where on the page the element sits: the app's components where the page names them, else the element's path. */
export const componentPath = (mark: Pick<MarkView, 'reactComponents' | 'elementPath'>): string =>
  mark.reactComponents.length > 0 ? mark.reactComponents.join(' › ') : mark.elementPath

export const viewportWords = (viewport: MarkView['viewport']): string | null =>
  viewport ? `${viewport.width} × ${viewport.height}` : null

export type CropSide = 'before' | 'after'
export type Crop =
  | { side: CropSide; kind: 'image'; src: string; alt: string }
  | { side: CropSide; kind: 'pending' }
  | { side: CropSide; kind: 'failed'; reason: string }

export const SIDE_WORDS: Record<CropSide, string> = { before: 'Before', after: 'After' }

function cropOf(mark: MarkView, side: CropSide): Crop {
  const value = mark.crops[side]
  if (value === null) return { side, kind: 'pending' }
  if (value.startsWith(CROP_FAILED)) return { side, kind: 'failed', reason: value.slice(CROP_FAILED.length) }
  return {
    side,
    kind: 'image',
    src: `/v1/marks/${markNumber(mark.id)}/crops/${side}`,
    alt: `${SIDE_WORDS[side]}: ${mark.element}`,
  }
}

/** A picture of after the fix is taken for an applied mark of an Issue alone: an answer in a chat ships nothing. */
export const hasAfter = (mark: Pick<MarkView, 'disposition' | 'issue' | 'crops'>): boolean =>
  mark.disposition === 'applied' && (mark.issue !== null || mark.crops.after !== null)

/** The crops to draw, before then after. */
export const cropsOf = (mark: MarkView): Crop[] =>
  hasAfter(mark) ? [cropOf(mark, 'before'), cropOf(mark, 'after')] : [cropOf(mark, 'before')]

export interface KeptLine {
  text: string
  /** the project whose tab the line opens: the newest kept mark's, where several have one */
  repo: string
}

/** What Yours says of the kept marks; null while there is none. Never part of what waits on the owner. */
export function keptLine(marks: readonly MarkView[], project?: string): KeptLine | null {
  const kept = ownMarks(marks).filter(
    (mark) => groupOf(mark) === 'kept' && (project === undefined || mark.repo === project),
  )
  const [first] = kept
  if (!first) return null
  const count = kept.length
  return {
    text: `${count} ${count === 1 ? 'mark is' : 'marks are'} kept for the next sitting`,
    repo: first.repo,
  }
}
