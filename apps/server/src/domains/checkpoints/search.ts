import { readableText } from '../../kernel/readable-text.ts'
import type { Format } from './artifact.ts'

/** What is kept of a document's text: beyond it, words are not found. */
const TEXT_CUT = 200_000

/** Every string value of a view's JSON, in order: what the page shows. Its keys are the format, not the document. */
function viewStrings(value: unknown, into: string[]): void {
  if (typeof value === 'string') into.push(value)
  else if (typeof value === 'object' && value !== null) for (const item of Object.values(value)) viewStrings(item, into)
}

const INNER_UNDERSCORE = /(?<=[\p{L}\p{N}])_(?=[\p{L}\p{N}])/gu
/** a private-use character, which no reading of Markdown touches */
const HELD = '\uE000'

/** The text of a revision as it is searched: what a reader sees, cut, and only what Postgres can store. */
export function searchableText(content: string, format: Format): string {
  let text = content
  if (format === 'view') {
    const strings: string[] = []
    viewStrings(JSON.parse(content), strings)
    text = strings.join('\n')
  }
  // Markdown's reading drops every underscore as emphasis, which would join `artifact_texts` into one word
  const readable = readableText(
    text.replace(INNER_UNDERSCORE, HELD),
    format === 'html' ? 'html' : 'markdown',
  ).replaceAll(HELD, '_')
  return readable.slice(0, TEXT_CUT).toWellFormed().replaceAll('\0', '')
}

/** What the list shows of a document before it is opened. */
const SENTENCE_MAX = 160

/** The first paragraph of the source: after the title, past headings, tables, code, comments and front matter. */
function firstParagraph(content: string, format: Format): string {
  if (format === 'view') {
    const strings: string[] = []
    viewStrings(JSON.parse(content), strings)
    return strings.find((text) => text.split(' ').length > 6) ?? ''
  }
  if (format === 'html') {
    const body = content.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    const title = /<\/h1>/i.exec(body)
    const after = title ? body.slice(title.index) : body
    return /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(after)?.[0] ?? ''
  }
  const text = content
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^(```|~~~)[\s\S]*?^\1[^\n]*$/gm, '')
  const blocks = text.split(/\n[ \t]*\n/).map((block) =>
    block
      .split('\n')
      .filter((line) => !/^\s*(#{1,6}\s|\||!\[|---+\s*$|===+\s*$)/.test(line))
      .join('\n')
      .trim(),
  )
  return blocks.find((block) => block !== '') ?? ''
}

/** The first sentence-sized piece of a document, at most 160 characters; empty when it has no paragraph. */
export function sentenceOf(content: string, format: Format): string {
  const paragraph = firstParagraph(content, format)
  const readable = readableText(paragraph, format === 'html' ? 'html' : 'markdown')
    .toWellFormed()
    .replaceAll('\0', '')
  if (readable.length <= SENTENCE_MAX) return readable
  const cut = readable.slice(0, SENTENCE_MAX - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > SENTENCE_MAX / 2 ? cut.slice(0, space) : cut).toWellFormed()}…`
}

export const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length

/** The words a passage is looked for by: the quoted phrases first, then the single words; what a minus excludes is left out. */
export function searchTerms(query: string): string[] {
  const phrases: string[] = []
  const rest = query.replace(/(-?)"([^"]*)"/g, (_, minus: string, phrase: string) => {
    if (!minus && phrase.trim()) phrases.push(phrase.trim())
    return ' '
  })
  const words = rest
    .split(/\s+/)
    .filter((word) => !word.startsWith('-') && word.toLowerCase() !== 'or')
    .flatMap((word) => word.match(/[\p{L}\p{N}]+/gu) ?? [])
  return [...phrases, ...words]
}

const AROUND = 100

const escaped = (term: string): string => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\W+')

/** The text around the first term found as a whole word; the start of the text when none is (a hit in the title). */
export function passageOf(text: string, terms: readonly string[]): string {
  let at = 0
  for (const term of terms) {
    const found = new RegExp(`(?<![\\p{L}\\p{N}])${escaped(term)}(?![\\p{L}\\p{N}])`, 'iu').exec(text)
    if (found) {
      at = found.index
      break
    }
  }
  const from = Math.max(0, at - AROUND)
  const to = Math.min(text.length, at + AROUND * 2)
  const cut = text.slice(from, to).replace(/\s+/g, ' ').trim().toWellFormed()
  return `${from > 0 ? '…' : ''}${cut}${to < text.length ? '…' : ''}`
}
