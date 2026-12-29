/**
 * Plain words for the read API (RS13): titles and summaries never show an id as display text. Pure. The stored text is
 * full of ids; what the read API shows is this text without them. Conservative: it removes what is certainly an id.
 */

const SHORT_MAX = 60
const SUMMARY_MAX = 160

/**
 * One line cut at a word (`…` marks the cut). A word end at or before `floor` would leave too little, so the text is cut
 * inside the word there, never inside a character.
 */
export function cut(text: string, max = 140, floor = max / 2): string {
  const one = text.replace(/\s+/g, ' ').trim()
  if (one.length <= max) return one
  const head = one.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')
  const space = head.lastIndexOf(' ')
  return `${(space > floor ? head.slice(0, space) : head).replace(/[\s,;:.-]+$/, '')}…`
}

/**
 * The first sentence of a text. One that is longer than `max` is cut at its last clause boundary (`;`, ` — `, `: `, `, `)
 * past half of `max`, else at a word; the cut ends in `…`.
 */
export function firstSentence(text: string, max = 160): string {
  const one = text.replace(/\s+/g, ' ').trim()
  // "e.g. this" and "i.e. that" go on
  const end = /(?<!\b(?:e\.g|i\.e|vs))[.!?](\s|$)/i.exec(one)
  const sentence = end ? one.slice(0, end.index + 1) : one
  if (sentence.length <= max) return sentence
  const window = sentence.slice(0, max)
  let at = -1
  for (const m of window.matchAll(/[;:,](?=\s)|\s—(?=\s)/g)) {
    if (m.index > max / 2 && m.index < max - 1) at = m.index
  }
  if (at < 0) return cut(sentence, max)
  return `${window.slice(0, at).replace(/[\s,;:.-]+$/, '')}…`
}

/**
 * The first sentence of a message written in Markdown: of its first line with words, without the marks. A code fence
 * line is none.
 */
export function openingOf(text: string): string {
  const line =
    text
      .split('\n')
      .filter((one) => !/^\s*(```|~~~)/.test(one))
      .map((one) =>
        one
          .replace(/^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)*/, '')
          .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
          .replace(/`|\*\*|__/g, '')
          .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1$2'),
      )
      .find((one) => /[\p{L}\p{N}]/u.test(one)) ?? ''
  return firstSentence(line, line.length)
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const IDS: readonly (readonly [RegExp, string])[] = [
  [new RegExp(String.raw`\b${UUID}\b`, 'gi'), ''],
  [/\b(?:decision|artifact|errand|signal|event)_\d[\w-]*/gi, ''],
  [/(?:\bthe\s+)?\blead-\d+-\d+\b/gi, 'the lead'],
  [/\bIssues\s+#?\d+(?:(?:,|\s+and|\s*&)\s*#?\d+)*/g, 'some Issues'],
  [/\bIssue\s+#?\d+/gi, 'an Issue'],
  [/\bissue_\d+\b/g, 'an Issue'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, ''],
  [/\bt\d+\b/g, ''],
]
/** An absolute path, but not the slash inside `origin/main`. */
const PATH = /(?<![\w/.])\/(?:[\w.@~+-]+\/)+[\w.@~+-]*/g

/** One line without ids: the lead, an Issue; no uuids, shas, record ids; a path as its last segment. */
export function plainText(text: string): string {
  // a text that begins with a path keeps its first letter: `/scenarios/expr-n67: broke` is `expr-n67: broke`
  const keepFirst = text.trimStart().search(PATH) === 0
  let out = text.replace(PATH, (path) => path.split('/').findLast(Boolean) ?? '')
  for (const [pattern, words] of IDS) out = out.replace(pattern, words)
  out = out
    .replace(/\s+/g, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\b(the|a|an)\s+\1\b/gi, '$1')
    .trim()
  return keepFirst ? out : out.charAt(0).toUpperCase() + out.slice(1)
}

export type LineKind = 'ask' | 'health'

const NOTHING: Record<LineKind, string> = { ask: 'A question for the owner', health: 'A line that needs a look' }

/** The words of a line: the title from the first line, the sentence from the first sentence; never an id. */
export function fallbackWords(text: string, kind: LineKind): { short: string; summary: string } {
  const firstLine = text.split('\n').find((l) => plainText(l) !== '') ?? ''
  const short = cut(plainText(firstLine), SHORT_MAX)
  const summary = firstSentence(plainText(text), SUMMARY_MAX)
  return { short: short || NOTHING[kind], summary: summary || NOTHING[kind] }
}

/** A sentence of a goal that says where the request came from, not what it wants. */
const PROVENANCE =
  /^(filed (from|by|via)|seen |reported |raised |context\b|background\b|follow[- ]?ups? (of|to|from)\b)/i

/**
 * What an Issue is for, from its filed facts alone: the first sentence of the text that says what is wanted (not where it
 * was filed from), else the filed title, in plain words. Null when there is neither.
 */
export function aboutOf(title: string, goal: string | null): string | null {
  const sentences = goal?.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) ?? []
  const wanted = sentences.map((x) => x.trim()).find((x) => x !== '' && !PROVENANCE.test(x))
  const words = wanted ? firstSentence(plainText(wanted)) : plainText(title)
  return words || null
}

/** A change's filed title as every list and search shows it: plain text, never cut (`short` is the line that fits). */
export const changeTitle = (filed: string): string => plainText(filed) || filed

/** The first sentence of an Issue's `why`, for a page to show; null with none. */
export function whyOf(facts: readonly { name: string; value: string }[]): string | null {
  const why = facts.find((fact) => fact.name === 'why')?.value
  return why ? firstSentence(plainText(why), 300) || null : null
}
