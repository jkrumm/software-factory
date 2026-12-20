import { markId, type MarkRecord } from './mark.ts'

/** How many characters of a comment a title and a refusal line quote. */
const TITLE_QUOTE = 60

/**
 * What the lead of a marks Issue is told to do (plan marks D9, four sentences). The lead's contract carries the short
 * form; this is the order in the Issue's own facts.
 */
export const MARKS_ORDER = [
  '(1) Make each mark that is a clear detail, inside the look that exists.',
  '(2) Answer every mark with `factory mark reply <id> --disposition applied|declined|deferred --note <what is true now>`.',
  '(3) A mark that asks for a new page, screen or direction is not built: reply deferred with the note "for the next sitting".',
  '(4) Where docs/design/verdicts.md exists beside the app\'s DESIGN.md, add one row per answered mark in the same change: id, date, where, his words verbatim, what is true now, status, the Issue, and the crop cell "mark <id>".',
].join('\n')

export const MARKS_ACCEPTANCE =
  "`factory mark list --issue <this Issue> --state open` prints no mark; the repo's fast check passes"

export const MARKS_NOT = 'a new page, screen or direction'

/** The first `TITLE_QUOTE` characters of a comment on one line; never half of a surrogate pair. */
const quoted = (comment: string): string =>
  Array.from(comment.replace(/\s+/g, ' ').trim()).slice(0, TITLE_QUOTE).join('').trimEnd()

/** `Marks on /issues: "make this smaller" and 2 more`. */
export function batchTitle(marks: readonly MarkRecord[]): string {
  const [first] = marks
  if (!first) throw new Error('a batch title needs a mark')
  const more = marks.length > 1 ? ` and ${marks.length - 1} more` : ''
  return `Marks on ${first.pathname}: "${quoted(first.comment)}"${more}`
}

const sizeOf = (mark: MarkRecord): string =>
  mark.viewport ? `${mark.viewport.width}x${mark.viewport.height} at ${mark.viewport.dpr}x` : 'unknown'

/** One mark's line of what the lead looks at: the element, where it is in the code, and what became of a mark it reopens. */
function whatLine(mark: MarkRecord, reopened: MarkRecord | undefined): string {
  const parts = [
    `${markId(mark.n)}: element ${mark.element}`,
    `selector ${mark.elementPath}`,
    mark.reactComponents.length > 0 ? `components ${mark.reactComponents.join(' > ')}` : null,
    mark.sourceFile ? `source ${mark.sourceFile}${mark.sourceLoc ? `:${mark.sourceLoc}` : ''}` : null,
    `viewport ${sizeOf(mark)}`,
  ]
  const line = parts.filter((part) => part !== null).join('; ')
  if (!reopened) return line
  const answer = reopened.disposition
    ? `answered ${reopened.disposition}${reopened.note ? `: "${reopened.note}"` : ''}`
    : 'closed with no answer'
  return `${line}\n  reopens ${markId(reopened.n)}: he said "${reopened.comment}"; ${answer}`
}

/**
 * The named facts of a marks Issue: his comments verbatim with the page and the time, what each points at, the order,
 * the acceptance and the limit. `reopened` holds the closed mark each reopening mark names.
 */
export function batchFacts(
  marks: readonly MarkRecord[],
  reopened: ReadonlyMap<number, MarkRecord>,
): Record<'why' | 'what' | 'change' | 'acceptance' | 'not', string> {
  const why = marks.map(
    (mark) => `${markId(mark.n)}, ${mark.pathname}, ${(mark.sentAt ?? mark.createdAt).toISOString()}:\n${mark.comment}`,
  )
  const what = marks.map((mark) => whatLine(mark, mark.reopens === null ? undefined : reopened.get(mark.reopens)))
  return {
    why: why.join('\n\n'),
    what: what.join('\n'),
    change: MARKS_ORDER,
    acceptance: MARKS_ACCEPTANCE,
    not: MARKS_NOT,
  }
}

/** The one note a planning session that holds the repo is typed. */
export const holdNote = (input: { count: number; pathname: string; batch: string }): string =>
  `The owner sent ${input.count} mark${input.count === 1 ? '' : 's'} on ${input.pathname} (batch ${input.batch}). Read them: factory mark list --batch ${input.batch}`
