import {
  NOTE_HEADINGS,
  THREAD_AGENT_TITLE_MAX,
  THREAD_AGENT_TITLE_RULE,
  THREAD_NOTES_FIRST_CUT,
  THREAD_NOTES_MAX,
  THREAD_TITLE_CUT,
} from '@software-factory/contract'

import type { TitleBy } from './thread.ts'

/**
 * The one page of a chat: Markdown under five headings. Code holds the frame (the headings, the length, who a decision
 * is said to be), the agent writes the words.
 */

/** The one reading of a heading, for every check: the name a line heads with (in lower case), null when it is none. */
function headingOf(line: string): string | null {
  // `#12 ...` is a message's number and no heading: the hashes end in a space, or the name is one of the five
  const [, hashes, rest = ''] = /^\s{0,3}(#{1,6})(.*)$/.exec(line) ?? []
  const known = NOTE_HEADINGS.some(
    (one) =>
      one.toLowerCase() ===
      rest
        .replace(/[\s:#]+$/, '')
        .trim()
        .toLowerCase(),
  )
  const name = hashes === undefined || !(known || /^(?:\s|$)/.test(rest)) ? undefined : rest
  return name === undefined
    ? null
    : name
        .replace(/[\s:#]+$/, '')
        .trim()
        .toLowerCase()
}

/** The text with every heading in it: a missing one is added empty at the end. */
export function withHeadings(text: string): string {
  const found = new Set(text.split('\n').map(headingOf))
  const missing = NOTE_HEADINGS.filter((heading) => !found.has(heading.toLowerCase()))
  if (missing.length === 0) return text.trimEnd()
  return [text.trimEnd(), ...missing.map((heading) => `## ${heading}`)].filter((part) => part !== '').join('\n\n')
}

/** The page of a chat nobody has written on: what it is for is its first message, cut. */
export const firstNotes = (firstMessage: string): string =>
  withHeadings(`## What for\n${Array.from(firstMessage.trim()).slice(0, THREAD_NOTES_FIRST_CUT).join('')}`)

/** Why a page is not stored; null when it is. It is never cut. */
export function notesRefusal(text: string): string | null {
  if (text.includes('\0') || !text.isWellFormed())
    return 'the notes hold a NUL or a lone surrogate, which cannot be stored'
  const length = Array.from(text).length
  return length > THREAD_NOTES_MAX
    ? `the notes are ${length} characters with their five headings: a page takes at most ${THREAD_NOTES_MAX}`
    : null
}

/** A name as its words, so `Planning-Poker: x` begins with `planning-poker`. */
const wordsOf = (name: string): string =>
  name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(' ')

/** `agent`: the chat's own agent writes it, and these are the names of its product. */
export function titleRefusal(title: string, agent?: { products: readonly (string | null)[] }): string | null {
  if (title.trim() === '' || title.includes('\n')) return 'a title is one line'
  if (title.includes('\0') || !title.isWellFormed()) return 'the title holds a NUL or a lone surrogate'
  const length = Array.from(title.trim()).length
  if (!agent) {
    return length > THREAD_TITLE_CUT ? `the title is ${length} characters: it takes at most ${THREAD_TITLE_CUT}` : null
  }
  if (length > THREAD_AGENT_TITLE_MAX) return `the title is ${length} characters: ${THREAD_AGENT_TITLE_RULE}`
  const words = `${wordsOf(title)} `
  const product = agent.products.find((name) => name && words.startsWith(`${wordsOf(name)} `))
  return product ? `the title begins with ${product}: ${THREAD_AGENT_TITLE_RULE}` : null
}

/**
 * The line of a take, printed last, that asks a chat's agent to name it: it has no title of its own, or one its agent gave that is
 * refused today. A title of the owner, or of nobody known, is never asked about, and the standing chat keeps its own.
 */
export function namingAsk(
  own: { title: string | null; by: TitleBy },
  chat: { standing: boolean; product: string | null; newProduct: string | null },
): string | null {
  const refused = (title: string) => titleRefusal(title, { products: [chat.product, chat.newProduct] }) !== null
  if (chat.standing || (own.title !== null && !(own.by === 'agent' && refused(own.title)))) return null
  const wrong = own.title === null ? 'This chat has no title' : 'This chat has a title the rule refuses'
  return `${wrong}: run \`factory thread name "<title>"\` in this turn, also when you answer in one line. Two to four words in his language, at most ${THREAD_AGENT_TITLE_MAX} characters, without the product's name.`
}

const MESSAGE_REF = /(?:#|\bmessage )(\d+)\b/gi

const known = (heading: string): boolean => NOTE_HEADINGS.some((one) => one.toLowerCase() === heading)

/** The numbers of the messages a text names. */
export const namedMessages = (text: string): number[] => [
  ...new Set([...text.matchAll(MESSAGE_REF)].map((ref) => Number(ref[1])).filter(Number.isSafeInteger)),
]

/** The page's lines, each with whether it stands under Decided. */
function linesOf(text: string): { line: string; decided: boolean }[] {
  let decided = false
  return text.split('\n').map((line) => {
    const heading = headingOf(line)
    // a smaller heading under Decided is still Decided
    if (heading === null || (decided && /^\s{0,3}###/.test(line) && !known(heading))) return { line, decided }
    decided = heading === 'decided'
    return { line, decided: false }
  })
}

/**
 * A line under Decided says "the owner" only with the number of a message of his (`ownMessages`); any other is written
 * as the agent's. `rewritten` counts them. A line that stands under Decided of the page already is left: he may have
 * written it himself, and a writer that keeps it says nothing new.
 */
export function checkDecided(
  text: string,
  ownMessages: ReadonlySet<number>,
  page: string,
): { text: string; rewritten: number } {
  const standing = new Set(linesOf(page).flatMap(({ line, decided }) => (decided ? [line] : [])))
  let rewritten = 0
  const lines = linesOf(text).map(({ line, decided }) => {
    if (!decided || standing.has(line) || !/\bthe\s+owner\b/i.test(line)) return line
    if ([...line.matchAll(MESSAGE_REF)].some((ref) => ownMessages.has(Number(ref[1])))) return line
    rewritten++
    return `${line.replaceAll(/\bthe\s+owner\b/gi, 'the agent').trimEnd()} (no message of his is named)`
  })
  return { text: lines.join('\n'), rewritten }
}
