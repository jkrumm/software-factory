/**
 * Plain words for the read API (RS13): titles and summaries never show an id as display text. Pure. The stored text is
 * full of ids; what the read API shows is this text without them. Conservative: it removes what is certainly an id.
 */
import { dayWords, whenWords } from '@software-factory/contract'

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

/** A bracket, and what may stand beside the references in one that says nothing else. */
const BRACKET = /\s*(?:\(([^()]*)\)|\[([^[\]]*)\])/g
const BESIDE =
  /\b(?:and|or|it|they|this|the|see|contains?|holds?|in|of|from|via|commits?|builds?|Issues?|lead)\b|[\s#,;:.&/+-]/gi

/** A word a bracket behind it completes: without the bracket the sentence has no object. */
const WANTS_OBJECT =
  /\b(?:on|by|to|of|with|from|for|in|at|into|than|as|like|via|after|before|until|under|and|or|is|are|see|blocks|breaks|closes|fixes|needs|reverts|replaces|follows|supersedes)$/i

function onlyReferences(content: string): boolean {
  let rest = content.replace(/#\d+/g, '')
  for (const [pattern] of IDS) rest = rest.replace(pattern, '')
  return rest !== content && rest.replace(BESIDE, '') === ''
}

/** Several references in a row are one group, never "an Issue, an Issue and an Issue". */
const ISSUE_RUN = /\ban Issue(?:(?:\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+|\s*[&/+]\s*)an Issue\b)+/gi

/**
 * `plainText`, and whether an id left a hole: one that was dropped with no word in its place. A sentence of a summary also
 * loses a bracket of only references and reads a run of them as one; a title keeps both.
 */
function cleaned(text: string, sentence = false): { words: string; lossy: boolean } {
  // a text that begins with a path keeps its first letter: `/scenarios/expr-n67: broke` is `expr-n67: broke`
  const keepFirst = text.trimStart().search(PATH) === 0
  let lossy = false
  // a run the text itself spells out is a quotation: set aside, so only runs made here are grouped
  const quoted: string[] = []
  let out = text
  if (sentence) out = out.replace(ISSUE_RUN, (run) => `\uE000${quoted.push(run) - 1}\uE000`)
  out = out
    .replace(PATH, (path) => path.split('/').findLast(Boolean) ?? '')
    .replace(BRACKET, (whole, round: string | undefined, square: string | undefined, at: number, all: string) => {
      if (!sentence || !onlyReferences(round ?? square ?? '')) return whole
      if (WANTS_OBJECT.test(all.slice(0, at))) lossy = true
      return ''
    })
  for (const [pattern, words] of IDS) {
    const next = out.replace(pattern, words)
    if (words === '' && next !== out) lossy = true
    out = next
  }
  if (sentence) {
    out = out
      .replace(ISSUE_RUN, 'some Issues')
      .replace(/\uE000(\d+)\uE000/g, (_, at: string) => quoted[Number(at)] ?? '')
  }
  out = out
    .replace(/\s+/g, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\b(the|a|an)\s+\1\b/gi, '$1')
    .trim()
  return { words: keepFirst ? out : out.charAt(0).toUpperCase() + out.slice(1), lossy }
}

/** One line without ids: the lead, an Issue; no uuids, shas, record ids; a path as its last segment. */
export const plainText = (text: string): string => cleaned(text).words

/** A stamp or a date in filed text, not one that is part of a name. */
const STAMP =
  /(?<![\w-])(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)( ?(?:Z|UTC\b)|[+-]\d\d:?\d\d)?)?(?![\w-])/g

/** A stamp with no zone is the host's clock time. */
const timesInWords = (text: string): string =>
  text.replace(STAMP, (_, day: string, time?: string, zone?: string) => {
    if (time === undefined) return dayWords(day)
    return whenWords(`${day}T${time}${zone === undefined ? '' : /^[+-]/.test(zone) ? zone : 'Z'}`)
  })

/**
 * The first sentence that is still whole in plain words: one that lost an object to the cleaning is passed over, and null
 * means none is left. A time reads as `whenWords` writes it.
 */
function wholeSentence(sentences: readonly string[], max?: number): string | null {
  for (const sentence of sentences) {
    const { words, lossy } = cleaned(sentence, true)
    if (!lossy && /[\p{L}\p{N}]/u.test(words)) return firstSentence(timesInWords(words), max)
  }
  return null
}

const sentencesOf = (text: string): string[] =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<!\b(?:e\.g|i\.e|vs)\.)(?<=[.!?]) /i)

/** The first whole sentence of an Issue's closing reason, for its card; null when none is left. */
export const closingOf = (reason: string): string | null => wholeSentence(sentencesOf(reason))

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
  // a goal in sections says what it wants before the first heading; with nothing there, the title does
  const lead = goal?.split(/^#{1,6} |\s##+ /m)[0]
  const wanted = sentencesOf(lead ?? '')
    .map((x) => x.replace(/^(?:why|what):\s*/i, ''))
    .filter((x) => x !== '' && !PROVENANCE.test(x))
  return wholeSentence(wanted) ?? (plainText(title) || null)
}

/** A change's filed title as every list and search shows it: plain text, never cut (`short` is the line that fits). */
export const changeTitle = (filed: string): string => plainText(filed) || filed

/** The first whole sentence of an Issue's `why`, for a page to show; null with none. */
export function whyOf(facts: readonly { name: string; value: string }[]): string | null {
  const why = facts.find((fact) => fact.name === 'why')?.value
  return why ? wholeSentence(sentencesOf(why), 300) : null
}
