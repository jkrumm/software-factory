#!/usr/bin/env bun
/**
 * The words on a screen (`docs/language.md` "Where work stands"): the stored states are `settling`, `queued`,
 * `working`, `waiting` and `watching`, and no surface shows them as words. The owner reads three counts (Queued, At work,
 * Proving, with Running as At work's share) and the reason beside each, from the contract's one table
 * (`packages/contract/src/reasons.ts`). This script finds, in text a person reads, a stored state word and a count label that
 * is not the table's (the retired Ready, Held and Paused, as a bare label, beside a number or in a list of counts). It reads
 * the Console (`apps/console/src`), the Herdr bar (`integrations/herdr/jk-glance/main.js`), the sentences the server writes
 * (`apps/server/src/read/describe.ts`), the CLI's plain output (`apps/cli/src/plain-forms.ts`) and the Hermes skill
 * (`integrations/hermes`, markdown: count labels only, outside code spans).
 *
 * What counts as text a person reads: a JSX text node, and a string literal that has a space in it or starts with a capital
 * (a lone lower-case word such as `'queued'` is a stored value, a key or a route). Comments are not read. An exception is a
 * line in `vocabulary.allow` with its reason; one that matches nothing any more fails too. Run by `make check`.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { NOW_WORDS } from '../packages/contract/src/now.ts'
import { REASON_COUNT_WORDS } from '../packages/contract/src/reasons.ts'

/** The stored state words no screen shows. */
export const STATE_WORDS = ['waiting', 'working', 'watching', 'settling'] as const
const BANNED = new RegExp(`\\b(${STATE_WORDS.join('|')})\\b`, 'i')

/** The entries of `NOW_WORDS` no screen spells out; the other words there are ordinary ones too ("shipped", "lasts"). */
const STATE_LABELS = ['atWork', 'proving', 'queued', 'canStart', 'cannotYet'] as const

/** Other words for a state that has its one word (`NOW_WORDS`): cannot yet, set aside, queued, stuck. */
export const SYNONYM_WORDS = ['held', 'aside', 'not started', 'stands', 'hangs'] as const
// 'set aside' is the word itself
const SYNONYM = new RegExp(`\\b(${SYNONYM_WORDS.join('|').replace('aside', '(?<!set )aside')})\\b`, 'i')

/** A state's or count's one word, written as its own label instead of read from `NOW_WORDS` or the reason table. */
const COPIED = [...new Set([...Object.values(REASON_COUNT_WORDS), ...STATE_LABELS.map((key) => NOW_WORDS[key].word)])]
/** The word alone, or behind the number it counts: "At work", "{n} can start". */
const COPY = new RegExp(`^\\s*(?:\\d+\\s+)?(${COPIED.join('|')})\\s*$`, 'i')

/** The retired labels of a count: each was a count of its own before the three counts of the reason table. */
export const RETIRED_COUNT_WORDS = ['ready', 'held', 'paused'] as const
const RETIRED = RETIRED_COUNT_WORDS.join('|')
const COUNTED = `running|${RETIRED}|checking`
/** How a retired word reads as a count label: beside a number, between the other counts' words, or standing alone. */
const COUNT_LABEL_PATTERNS = [
  new RegExp(`(?:\\d|\\bN\\b)\\s+(${RETIRED})\\b`, 'i'),
  new RegExp(`\\b(${RETIRED})\\s*[:·=]?\\s*(?:\\d|N\\b)`, 'i'),
  new RegExp(`\\b(?:${COUNTED})\\b\\s*(?:,|/|·|\\band\\b|\\bor\\b)\\s*(${RETIRED})\\b`, 'i'),
  new RegExp(`\\b(${RETIRED})\\b\\s*(?:,|/|·|\\band\\b|\\bor\\b)\\s*(?:${COUNTED})\\b`, 'i'),
  new RegExp(`^[\\s*_]*(${RETIRED})[\\s*_]*$`, 'i'),
]
/** A template part that opens with the word after a `${count}`: `${n} paused`. */
const AFTER_INTERPOLATION = new RegExp(`^\\s+(${RETIRED})\\s*(?:$|[,.;:·)])`, 'i')

/** The retired count label in a piece of text, or null. */
export function countLabelIn(text: string, template = false): string | null {
  for (const pattern of COUNT_LABEL_PATTERNS) {
    const found = pattern.exec(text)
    if (found?.[1]) return found[1].toLowerCase()
  }
  const after = template ? AFTER_INTERPOLATION.exec(text) : null
  return after?.[1] ? after[1].toLowerCase() : null
}

/** The files that draw text for the owner: a directory is every .ts and .tsx file under it that is not generated or a test. */
export const SURFACES = [
  'apps/console/src',
  'integrations/herdr/jk-glance/main.js',
  'apps/server/src/read/describe.ts',
  'packages/contract/src/product.ts',
  'apps/cli/src/plain-forms.ts',
  'integrations/hermes',
] as const

export interface Finding {
  file: string
  line: number
  word: string
  text: string
  /** a stored state word, a retired count label or a synonym of a state's one word */
  kind: 'state' | 'count' | 'synonym' | 'copy'
}

export interface Exception {
  file: string
  /** a state word or a retired count label, or `*` */
  word: string
  reason: string
  /** the line in the allow file */
  at: number
}

interface Piece {
  /** the offset in the source */
  at: number
  text: string
  /** a JSX text node: always read; a string literal is read when it has a space or starts with a capital */
  jsx: boolean
}

/** The string literals of a source (comments skipped; a template's `${}` parts are code), as offsets and text. Loose, not a parser. */
export function literalsOf(source: string): Piece[] {
  const out: Piece[] = []
  let i = 0
  const n = source.length
  // a stack of the template depth: `{` counts inside a `${}` so its `}` returns to the template text
  const braces: number[] = []
  let depth = 0
  const readTemplate = (): void => {
    let start = i
    let text = ''
    while (i < n) {
      const c = source[i]
      if (c === '\\') {
        text += source.slice(i, i + 2)
        i += 2
        continue
      }
      if (c === '`') {
        out.push({ at: start, text, jsx: false })
        i++
        return
      }
      if (c === '$' && source[i + 1] === '{') {
        out.push({ at: start, text, jsx: false })
        i += 2
        braces.push(depth)
        depth = 0
        return
      }
      text += c
      i++
    }
    out.push({ at: start, text, jsx: false })
    start = i
  }
  while (i < n) {
    const c = source[i]
    const next = source[i + 1]
    if (c === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i++
      continue
    }
    if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? n : end + 2
      continue
    }
    // a regex literal: a quote or backtick in it opens no string
    if (c === '/' && /(^|[(,=:[!&|?{;]|\breturn)\s*$/.test(source.slice(Math.max(0, i - 40), i))) {
      let inClass = false
      for (i++; i < n && source[i] !== '\n'; i++) {
        if (source[i] === '\\') i++
        else if (source[i] === '[') inClass = true
        else if (source[i] === ']') inClass = false
        else if (source[i] === '/' && !inClass) break
      }
      i++
      continue
    }
    if (c === "'" || c === '"') {
      const start = i + 1
      i++
      let text = ''
      while (i < n && source[i] !== c && source[i] !== '\n') {
        if (source[i] === '\\') {
          text += source.slice(i, i + 2)
          i += 2
          continue
        }
        text += source[i]
        i++
      }
      out.push({ at: start, text, jsx: false })
      i++
      continue
    }
    if (c === '`') {
      i++
      readTemplate()
      continue
    }
    if (c === '{') depth++
    if (c === '}') {
      if (depth === 0 && braces.length > 0) {
        depth = braces.pop() ?? 0
        i++
        readTemplate()
        continue
      }
      depth = Math.max(0, depth - 1)
    }
    i++
  }
  return out
}

/** The text nodes of JSX: what sits between a `>` and the next `<`, with no braces. Loose: a comparison `a > b && c < d` reads as text. */
export function jsxTextsOf(source: string): Piece[] {
  const out: Piece[] = []
  for (const match of source.matchAll(/>([^<>{}]+)</g)) {
    const text = match[1] ?? ''
    if (/[A-Za-z]/.test(text)) out.push({ at: (match.index ?? 0) + 1, text, jsx: true })
  }
  return out
}

const lineOf = (source: string, at: number): number => source.slice(0, at).split('\n').length

/** The state words in the text a person reads in one file. */
export function findingsIn(file: string, source: string): Finding[] {
  const pieces = [...literalsOf(source), ...(file.endsWith('.tsx') ? jsxTextsOf(source) : [])]
  const findings: Finding[] = []
  for (const raw of pieces) {
    // an escaped tab or newline parts two words; two spaces keep the positions
    const piece = { ...raw, text: raw.text.replace(/\\[tn]/g, '  ') }
    const read = piece.jsx || /\s/.test(piece.text) || /^[A-Z]/.test(piece.text.trim())
    if (!read) continue
    const text = piece.text.trim().replace(/\s+/g, ' ').slice(0, 80)
    const found = BANNED.exec(piece.text)
    if (found) {
      // the line of the word itself, not of the start of a long text
      findings.push({
        file,
        line: lineOf(source, piece.at + found.index),
        word: found[1]?.toLowerCase() ?? '',
        text,
        kind: 'state',
      })
    }
    // the loose matches also read code and comments, where `held` and `aside` are names
    const code = /[={}]|;\s*$|\?\?|=>|\/\/|\*\//.test(piece.text)
    const synonym = code ? null : SYNONYM.exec(piece.text)
    // a retired count label says it already
    if (synonym && synonym[1]?.toLowerCase() !== countLabelIn(piece.text, !piece.jsx))
      findings.push({
        file,
        line: lineOf(source, piece.at + synonym.index),
        word: synonym[1]?.toLowerCase() ?? '',
        text,
        kind: 'synonym',
      })
    const copy = COPY.exec(piece.text)
    if (copy?.[1])
      findings.push({
        file,
        line: lineOf(source, piece.at + copy.index),
        word: copy[1].toLowerCase(),
        text,
        kind: 'copy',
      })
    const retired = countLabelIn(piece.text, !piece.jsx)
    if (retired) {
      const at = piece.text.toLowerCase().indexOf(retired)
      findings.push({ file, line: lineOf(source, piece.at + Math.max(at, 0)), word: retired, text, kind: 'count' })
    }
  }
  return findings
}

/** The retired count labels in a markdown file: each line outside its code spans, and each cell of a table row. */
export function markdownFindingsIn(file: string, source: string): Finding[] {
  const findings: Finding[] = []
  // the column that lists the retired words (`Not`, `Retires`) names them on purpose: it is not read
  let retiredColumn = -1
  source.split('\n').forEach((raw, i) => {
    const line = raw.replace(/`[^`]*`/g, '')
    if (!line.startsWith('|')) {
      retiredColumn = -1
    }
    const cells = line.startsWith('|') ? line.split('|').slice(1, -1) : []
    if (cells.length > 0 && retiredColumn === -1 && /^\s*(Not|Retires)\s*$/.test(cells.at(-1) ?? ''))
      retiredColumn = cells.length - 1
    const read =
      retiredColumn >= 0 && cells.length > retiredColumn ? cells.filter((_, n) => n !== retiredColumn) : cells
    const parts = cells.length > 0 ? [read.join('|'), ...read] : [line]
    const word = parts.map((part) => countLabelIn(part)).find(Boolean)
    if (word)
      findings.push({ file, line: i + 1, word, text: line.trim().replace(/\s+/g, ' ').slice(0, 80), kind: 'count' })
  })
  return findings
}

/** `<path> <state word or *>  # <reason>`; a line without a reason is returned as a problem. */
export function parseExceptions(text: string): { exceptions: Exception[]; problems: string[] } {
  const exceptions: Exception[] = []
  const problems: string[] = []
  const words = new Set<string>([
    ...STATE_WORDS,
    ...RETIRED_COUNT_WORDS,
    ...SYNONYM_WORDS.map((word) => word.replace(' ', '-')),
    ...COPIED.map((word) => word.replace(' ', '-')),
  ])
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    const [spec = '', ...rest] = line.split('#')
    const reason = rest.join('#').trim()
    const match = /^(\S+)\s+(\S+)\s*$/.exec(spec.trim())
    if (!match?.[1] || !match[2] || !reason) {
      problems.push(`vocabulary.allow:${i + 1}: needs "<path> <state word, retired count label or *>  # <reason>"`)
      return
    }
    if (match[2] !== '*' && !words.has(match[2])) {
      problems.push(`vocabulary.allow:${i + 1}: "${match[2]}" is not a state word or a retired count label`)
      return
    }
    exceptions.push({ file: match[1], word: match[2].replace('-', ' '), reason, at: i + 1 })
  })
  return { exceptions, problems }
}

const SKIPPED = /(^|\/)(node_modules|dist|test|tests)(\/|$)|\.gen\.ts$|\.test\.tsx?$/

async function filesUnder(root: string, path: string): Promise<string[]> {
  if (SKIPPED.test(path)) return []
  if (/\.(tsx?|js|md)$/.test(path)) return [path]
  const entries = await readdir(join(root, path), { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(entries.map((entry) => filesUnder(root, join(path, entry.name))))
  return nested.flat()
}

/** Every finding not covered by an exception, and every problem with the exceptions themselves. */
export async function checkVocabulary(root: string, allowText: string, surfaces: readonly string[] = SURFACES) {
  const { exceptions, problems } = parseExceptions(allowText)
  const used = new Set<Exception>()
  const out = [...problems]
  const files = (await Promise.all(surfaces.map((surface) => filesUnder(root, surface)))).flat().sort()
  for (const file of files) {
    const name = relative(root, join(root, file))
    const source = await readFile(join(root, file), 'utf8')
    for (const f of file.endsWith('.md') ? markdownFindingsIn(name, source) : findingsIn(name, source)) {
      const exception = exceptions.find((e) => e.file === f.file && (e.word === '*' || e.word === f.word))
      if (exception) {
        used.add(exception)
        continue
      }
      if (f.kind === 'copy') {
        out.push(
          `${f.file}:${f.line}: "${f.word}" is a copy of a state's word: read it from NOW_WORDS or REASON_COUNT_WORDS in @software-factory/contract; in: ${f.text}`,
        )
        continue
      }
      out.push(
        f.kind === 'state'
          ? `${f.file}:${f.line}: "${f.word}" is a stored state, not a word a screen shows (docs/language.md "Where work stands"): say ${COUNT_WORDS}, or Planned; in: ${f.text}`
          : `${f.file}:${f.line}: "${f.word}" is a count label the reason table does not have (docs/language.md "Where work stands"): the counts are ${COUNT_WORDS}; in: ${f.text}`,
      )
    }
  }
  for (const e of exceptions) {
    if (!used.has(e)) out.push(`vocabulary.allow:${e.at}: ${e.file} ${e.word} matches nothing any more; delete it`)
  }
  return out
}

/** The counts as the contract's table words them, for the messages: "Queued, At work or Proving". */
const COUNT_WORDS = Object.values(REASON_COUNT_WORDS)
  .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
  .join(', ')

export const ROOT = join(import.meta.dir, '..')
export const ALLOW_FILE = join(import.meta.dir, 'vocabulary.allow')

if (import.meta.main) {
  const problems = await checkVocabulary(ROOT, await readFile(ALLOW_FILE, 'utf8'))
  for (const line of problems) console.error(line)
  if (problems.length) process.exit(1)
  console.log('no state word on a screen')
}
