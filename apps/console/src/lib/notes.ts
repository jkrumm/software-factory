// A chat's page of notes (Markdown under five headings), read and changed line by line.

import { NOTE_HEADINGS } from '@software-factory/contract'
import { persisted } from 'basalt-ui'
import * as z from 'zod'

/** In the order the tab shows them: where it stands and what is next first. The headings are the contract's. */
export const NOTE_SECTIONS = [
  NOTE_HEADINGS[1], // Where it stands
  NOTE_HEADINGS[3], // Next
  NOTE_HEADINGS[2], // Decided
  NOTE_HEADINGS[0], // What for
  NOTE_HEADINGS[4], // Not now
] as const
export type NoteSection = (typeof NOTE_SECTIONS)[number]

export interface NoteLine {
  /** the line's place in the whole text */
  at: number
  /** its list mark with the space after it, else empty */
  mark: string
  words: string
}

const HEADING = /^\s{0,3}#{1,6}\s*(.*?)[\s:#]*$/
const MARK = /^(\s*(?:[-*]|\d+\.)\s+)?(.*)$/

const sectionOf = (line: string): NoteSection | null => {
  const name = HEADING.exec(line)?.[1]?.toLowerCase()
  return NOTE_SECTIONS.find((one) => one.toLowerCase() === name) ?? null
}

/** The page's lines by section; `rest` is what stands before the first of the five headings. Blank lines are none. */
export function noteLines(text: string): Record<NoteSection | 'rest', NoteLine[]> {
  const found: Record<NoteSection | 'rest', NoteLine[]> = {
    'Where it stands': [],
    Next: [],
    Decided: [],
    'What for': [],
    'Not now': [],
    rest: [],
  }
  let section: NoteSection | 'rest' = 'rest'
  for (const [at, line] of text.split('\n').entries()) {
    const heading = sectionOf(line)
    if (heading) section = heading
    else if (line.trim() !== '') {
      const [, mark = '', words = ''] = MARK.exec(line) ?? []
      found[section].push({ at, mark, words })
    }
  }
  return found
}

const Line = z.object({ at: z.number(), mark: z.string(), words: z.string() })

/** A change of one line: `line` null adds one at the end of its section. */
export interface NoteEdit {
  section: NoteSection | 'rest'
  line: NoteLine | null
  words: string
}

/** A change he has open, with the page it was begun on: kept on the device, so a change of tab loses nothing. */
const OpenEdit = z.object({
  section: z.enum([...NOTE_SECTIONS, 'rest']),
  line: Line.nullable(),
  words: z.string(),
  base: z.string(),
  version: z.number(),
  /** another wrote the line meanwhile: `line` is then what stands there now */
  clash: z.boolean(),
})
export type OpenEdit = z.infer<typeof OpenEdit>

export const noteEditStore = (thread: number) =>
  persisted(`talk:note-edit:${thread}`, {
    version: 1,
    initial: null as OpenEdit | null,
    schema: OpenEdit.nullable(),
  })

/** The text with the change made; empty words take the line away. */
export function withEdit(text: string, { section, line, words }: NoteEdit): string {
  const lines = text.split('\n')
  const said = words.replaceAll(/\s*\n\s*/g, ' ').trim()
  if (line) {
    if (said === '') lines.splice(line.at, 1)
    else lines[line.at] = `${line.mark}${said}`
  } else if (said !== '') {
    const last = noteLines(text)[section].at(-1)
    const heading = lines.findIndex((one) => sectionOf(one) === section)
    const first = lines.findIndex((one) => sectionOf(one) !== null)
    if (last) lines.splice(last.at + 1, 0, said)
    else if (heading >= 0) lines.splice(heading + 1, 0, said)
    // a page without that heading gets it, and what stands above the headings stays above them
    else if (section !== 'rest') lines.push('', `## ${section}`, said)
    else lines.splice(first < 0 ? lines.length : first, 0, said)
  }
  return lines.join('\n')
}

/** The same words under the same kind of mark: a renumbered line is the line it was. */
export const sameLine = (a: NoteLine, b: NoteLine): boolean =>
  a.words === b.words && a.mark.replace(/\d+/, '') === b.mark.replace(/\d+/, '')

/**
 * The change carried onto a newer page: onto the one line that still says what his did, else it is his to choose. What
 * stands at its place is offered (`theirs`) only where no line was added or taken, so a choice never replaces a line by
 * its position alone; `theirs` null keeps his as a new line.
 */
export function rebased(base: string, newer: string, edit: NoteEdit): { edit: NoteEdit } | { theirs: NoteLine | null } {
  const { section, line } = edit
  if (!line) return { edit }
  const before = noteLines(base)[section]
  const now = noteLines(newer)[section]
  const place = now.length === before.length ? now[before.findIndex((one) => one.at === line.at)] : undefined
  const matches = now.filter((one) => sameLine(one, line))
  const same = matches.length === 1 ? matches[0] : matches.find((one) => one === place)
  if (same) return { edit: { ...edit, line: same } }
  // a line that already stood on the old page is not theirs for this one
  return { theirs: place && !before.some((one) => one.words === place.words) ? place : null }
}
