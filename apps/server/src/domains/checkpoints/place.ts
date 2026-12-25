import { type PLACE_HOWS, type ImageAnchor, resolveImage } from '@software-factory/contract'
import { type Format, imageRefs, readableText } from './artifact.ts'

/**
 * Where a comment's passage stands in a later revision. Every look runs on the server's readable text of a revision, so the
 * words around a quote are taken from the same source they are searched in. The order: the place carried so far, his own
 * words, the words that stood around them with something new between, the heading they stood under. None of these: the
 * comment is unanchored.
 */

export type PlaceHow = (typeof PLACE_HOWS)[number]

/** A passage as a comment names one: the quote, which of its equals, the text around it and the heading path. */
export interface Passage {
  quote: string
  occurrence: number | null
  prefix: string | null
  suffix: string | null
  path: string | null
}

export interface Place extends Passage {
  /** `stated` by the one who answered; else the rule that found it. `heading` is only about here */
  how: PlaceHow
}

interface Heading {
  path: string
  text: string
  /** where the heading starts in the text */
  at: number
}

export interface Doc {
  content: string
  format: Format
  flat: string
  headings: Heading[]
}

export interface Commented extends Passage {
  revision: number
  image: ImageAnchor | null
}

/** A place the server stored, and the revision it was found in. */
export interface Stored {
  revision: number
  place: Place
}

/** A comment on the whole document hangs on its title, not on a passage (the Console's `GLOBAL_PATH`). */
const GLOBAL_PATH = 'global'
/** The text kept either side of a quote. */
const CONTEXT = 32
/** A quote shorter than this stands in many places: found again only with its context or its heading. */
const SHORT = 12
/** Both sides of a replaced passage need this many characters to be told from chance. */
const SIDES = 16
const MAX_PATH = 500

const fold = (text: string): string => text.replace(/\s+/g, ' ').trim()

const headingName = (text: string): string => fold(text.replace(/[*_`~|]/g, '')).toLowerCase()

/** A heading path as compared: the marks a source writes and the page does not show, and case, left out. */
export const pathKey = (path: string): string => path.split(' > ').map(headingName).join(' > ')

/** The source cut before every heading, each piece with its heading's level and words (none before the first). */
function sections(content: string, format: Format): { source: string; level: number; title: string }[] {
  const found = [{ source: '', level: 0, title: '' }]
  /** the piece before the next heading gets its source once that heading is met */
  const close = (source: string): void => {
    const open = found.at(-1)
    if (open) open.source = source
  }
  if (format === 'html') {
    const html = content.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    let from = 0
    for (const match of html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)) {
      close(html.slice(from, match.index))
      found.push({ source: '', level: Number(match[1]), title: readableText(match[2] ?? '', 'html') })
      from = match.index
    }
    close(html.slice(from))
    return found
  }
  let fenced = false
  let lines: string[] = []
  for (const line of content.split('\n')) {
    const heading = fenced ? null : /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (/^\s{0,3}(?:```|~~~)/.test(line)) fenced = !fenced
    if (heading) {
      close(lines.join('\n'))
      lines = []
      found.push({ source: '', level: heading[1]?.length ?? 1, title: readableText(heading[2] ?? '', 'markdown') })
    }
    lines.push(line)
  }
  close(lines.join('\n'))
  return found
}

export function readDoc(content: string, format: Format): Doc {
  let flat = ''
  const headings: Heading[] = []
  // a reference link is defined anywhere in the source: every section is rendered with all of them (they show nothing)
  // only a line that shows nothing is one: `[INFO]: the server started` is a paragraph
  const lines = format === 'markdown' ? (content.match(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S.*$/gm) ?? []) : []
  const definitions = lines.filter((line) => readableText(line, 'markdown') === '').join('\n')
  const stack: { level: number; title: string }[] = []
  for (const { source, level, title } of sections(content, format)) {
    const text = readableText(definitions === '' ? source : `${source}\n\n${definitions}`, format)
    if (flat !== '' && text !== '') flat += ' '
    if (level > 0) {
      while (stack.length > 0 && (stack.at(-1)?.level ?? 0) >= level) stack.pop()
      stack.push({ level, title })
      const path = stack
        .map((heading) => heading.title)
        .filter((words) => words !== '')
        .join(' > ')
        .slice(0, MAX_PATH)
      if (title !== '') headings.push({ path, text: title, at: flat.length })
    }
    flat += text
  }
  return { content, format, flat, headings }
}

const pathAt = (doc: Doc, at: number): string | null =>
  doc.headings.findLast((heading) => heading.at <= at)?.path ?? null

/** The quote as it reads in the text: as the page selected it, else (a Markdown quote written with its marks) stripped like its source. */
const wantedOf = (doc: Doc, quote: string): string =>
  doc.format === 'html' || doc.flat.includes(fold(quote)) ? fold(quote) : readableText(quote, 'markdown')

function occurrencesOf(flat: string, wanted: string): number[] {
  const found: number[] = []
  if (wanted === '') return found
  for (let at = flat.indexOf(wanted); at !== -1; at = flat.indexOf(wanted, at + 1)) found.push(at)
  return found
}

/** The place of `length` characters at `at`, with the text around it as this revision has it. */
function placeAt(doc: Doc, at: number, length: number, how: PlaceHow): Place {
  const quote = doc.flat.slice(at, at + length)
  return {
    quote,
    occurrence: occurrencesOf(doc.flat, quote).indexOf(at),
    prefix: doc.flat.slice(Math.max(0, at - CONTEXT), at),
    suffix: doc.flat.slice(at + length, at + length + CONTEXT),
    path: pathAt(doc, at),
    how,
  }
}

/** Where the passage's own words stand, or -1: of equal ones the one with its context, then under its heading, then its number. */
function wordsIn(doc: Doc, passage: Passage): number {
  const wanted = wantedOf(doc, passage.quote)
  const found = occurrencesOf(doc.flat, wanted)
  if (found.length === 0) return -1
  const prefix = fold(passage.prefix ?? '')
  const suffix = fold(passage.suffix ?? '')
  const path = passage.path === null ? null : pathKey(passage.path)
  const scored = found.map((at, i) => {
    const before = prefix !== '' && doc.flat.slice(0, at).trimEnd().endsWith(prefix)
    const after =
      suffix !== '' &&
      doc.flat
        .slice(at + wanted.length)
        .trimStart()
        .startsWith(suffix)
    const under = path !== null && pathKey(pathAt(doc, at) ?? '') === path
    return { at, score: (before ? 4 : 0) + (after ? 4 : 0) + (under ? 2 : 0) + (i === passage.occurrence ? 1 : 0) }
  })
  const best = scored.reduce((top, one) => (one.score > top.score ? one : top))
  const known = prefix !== '' || suffix !== '' || path !== null
  return wanted.length < SHORT && known && best.score < 2 ? -1 : best.at
}

/** Something new between the words that stood around the passage: the span of it, or null. */
function betweenIn(doc: Doc, passage: Passage): { at: number; length: number } | null {
  const prefix = fold(passage.prefix ?? '')
  const suffix = fold(passage.suffix ?? '')
  if (prefix.length + suffix.length < SIDES) return null
  const wanted = wantedOf(doc, passage.quote)
  const most = Math.max(400, wanted.length * 3)
  // an empty side means the passage opened or closed the document
  const starts = prefix === '' ? [0] : occurrencesOf(doc.flat, prefix).map((at) => at + prefix.length)
  const spans = starts.flatMap((start) => {
    const end = suffix === '' ? doc.flat.length : doc.flat.indexOf(suffix, start)
    if (end === -1) return []
    const between = doc.flat.slice(start, end)
    const text = between.trim()
    if (text === '' || text.length > most) return []
    return [{ at: start + between.indexOf(text), length: text.length }]
  })
  const off = (span: { length: number }) => Math.abs(span.length - wanted.length)
  return spans.length === 0 ? null : spans.reduce((top, one) => (off(one) < off(top) ? one : top))
}

/** The heading the passage stood under, when the revision still has that path. */
function headingIn(doc: Doc, path: string | null): Place | null {
  if (path === null) return null
  const key = pathKey(path)
  const heading = doc.headings.find((candidate) => pathKey(candidate.path) === key)
  if (!heading) return null
  const at = doc.flat.indexOf(heading.text, heading.at)
  return at === -1 ? null : placeAt(doc, at, heading.text.length, 'heading')
}

/** One revision, the passages in the order to believe them. A passage carrying its own `how` keeps it when its words are found. */
function lookIn(doc: Doc, passages: (Passage & { how?: PlaceHow })[]): Place | null {
  for (const passage of passages) {
    const at = wordsIn(doc, passage)
    if (at !== -1) return placeAt(doc, at, wantedOf(doc, passage.quote).length, passage.how ?? 'same')
  }
  for (const passage of passages) {
    const span = betweenIn(doc, passage)
    if (span) return placeAt(doc, span.at, span.length, 'around')
  }
  for (const passage of passages) {
    const place = headingIn(doc, passage.path)
    if (place) return place
  }
  return null
}

/** The comment's passage as its own revision shows it: its context and heading taken from the server's text. */
function original(comment: Commented, doc: Doc | undefined): Passage {
  if (!doc || comment.image) return comment
  const at = wordsIn(doc, comment)
  if (at === -1) return comment
  const { prefix, suffix, path, occurrence } = placeAt(doc, at, wantedOf(doc, comment.quote).length, 'same')
  return { quote: comment.quote, occurrence, prefix, suffix, path: path ?? comment.path }
}

export interface Placed {
  anchored: boolean
  /** where it stands in the revision shown; null for a comment on the whole document, on a picture that is still there, and an unanchored one */
  now: Place | null
}

/**
 * The comment's place in revision `shown`. `docs` holds every revision from the comment's own to the shown one that could
 * be read, by number: the passage is carried forward through them, so a place found once is followed on. A heading is only
 * about here and is never carried.
 */
export function placeComment(
  comment: Commented,
  stored: Stored | null,
  docs: ReadonlyMap<number, Doc>,
  shown: number,
): Placed {
  const doc = docs.get(shown)
  if (!doc) return { anchored: false, now: null }
  if (comment.path === GLOBAL_PATH) return { anchored: true, now: null }
  const kept = stored && stored.revision <= shown && stored.place.how !== 'heading' ? stored : null
  const pictured = comment.image !== null && resolveImage(imageRefs(doc.content, doc.format), comment.image) >= 0
  if (pictured && !kept) return { anchored: true, now: null }
  const start = original(comment, docs.get(comment.revision))
  // a picture's quote is derived from it, not words of the text: only its heading can be found
  const own: Passage[] = comment.image ? [{ ...start, quote: '', prefix: null, suffix: null }] : [start]
  let carried: Place | null = kept?.place ?? null
  const from = kept?.revision ?? comment.revision
  const steps = [...docs.keys()].filter((n) => n > from && n < shown).sort((a, b) => a - b)
  let now: Place | null = null
  for (const n of [...steps, shown]) {
    const revision = docs.get(n)
    if (!revision) continue
    now = lookIn(revision, carried ? [carried, ...own] : own)
    if (now && now.how !== 'heading') carried = now
  }
  // a picture still there outlasts words an answer once pointed at
  if (pictured && (now === null || now.how === 'heading')) return { anchored: true, now: null }
  return { anchored: now !== null, now }
}

/** The words the answerer points at, as a place in the newest revision; null when they do not stand in it. */
export function statedPlace(doc: Doc, words: string, comment: Passage): Place | null {
  const at = wordsIn(doc, { quote: words, occurrence: null, prefix: null, suffix: null, path: comment.path })
  // short words elsewhere than under his heading are still the words he was pointed at
  const found = at === -1 ? doc.flat.indexOf(wantedOf(doc, words) || '\0') : at
  return found === -1 ? null : placeAt(doc, found, wantedOf(doc, words).length, 'stated')
}
