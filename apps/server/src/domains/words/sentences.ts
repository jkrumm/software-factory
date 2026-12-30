/**
 * The one numbering of a spoken memo's sentences: `word show` prints it and a write's range is cut by it. A sentence ends
 * at `. ! ? …` or a line break, white space folded. A line that starts with `>` is quoted or shared material: it is
 * numbered and marked, and never part of his words.
 */

export interface Sentence {
  n: number
  text: string
  quoted: boolean
}

export interface SentenceRange {
  from: number
  to: number
}

/** A sentence that starts so takes back or changes the one before it; widening a cut by it keeps his meaning. */
const CORRECTIONS = [
  'nein',
  'doch nicht',
  'oder nein',
  'oder doch',
  'oder besser',
  'oder auch nicht',
  'ach nein',
  'quatsch',
  'moment',
  'stopp',
  'stop',
  'halt',
  'korrektur',
  'vergiss',
  'streich',
  'besser gesagt',
  'ich meine',
  'beziehungsweise',
  'no',
  'or not',
  'or rather',
  'rather',
  'actually',
  'wait',
  'sorry',
  'correction',
  'scratch that',
  'never mind',
  'nevermind',
  'ignore that',
  'forget that',
  'i mean',
]
const LEADING = /^(?:(?:äh|ähm|ehm|also|und|aber|and|but|um|uh|oh)\b[\s,–-]*)+/iu
const CORRECTION = new RegExp(`^(?:${CORRECTIONS.join('|')})(?![\\p{L}\\p{N}])`, 'iu')

export const isCorrection = (sentence: string): boolean => CORRECTION.test(sentence.replace(LEADING, ''))

/** An end mark with what closes it, followed by white space or the end: "3.5" ends nothing. */
const END = /(?<=[.!?…]["'”’“»)\]]*)\s+/u

export function numberSentences(transcript: string): Sentence[] {
  const sentences: Sentence[] = []
  for (const line of transcript.split(/\r?\n|\u2028|\u2029/)) {
    const quoted = /^\s*>/.test(line)
    const body = (quoted ? line.replace(/^\s*(?:>\s*)+/, '') : line).replace(/\s+/g, ' ').trim()
    for (const text of body.split(END)) {
      if (text !== '') sentences.push({ n: sentences.length + 1, text, quoted })
    }
  }
  return sentences
}

const RANGE = /^([0-9]{1,4})(?:-([0-9]{1,4}))?$/

/** `3` or `3-5`; null for anything else. */
export function parseRange(text: string): SentenceRange | null {
  const found = RANGE.exec(text)
  if (!found) return null
  const from = Number(found[1])
  return { from, to: found[2] === undefined ? from : Number(found[2]) }
}

export interface Cut {
  from: number
  to: number
  /** the last sentence added to the range because it takes back or changes it; null when none */
  widenedTo: number | null
  /** how many sentences of the memo stand before and after the cut */
  before: number
  after: number
  /** his sentences of the cut, quoted ones left out; empty when all are quoted */
  text: string
}

/** The sentences `from`..`to` as a message holds them: his run together, each quoted one on its own "> " line. */
export function passageOf(sentences: readonly Sentence[], { from, to }: SentenceRange): string {
  const lines: { quoted: boolean; text: string }[] = []
  for (const { quoted, text } of sentences.slice(from - 1, to)) {
    const last = lines.at(-1)
    if (last && !quoted && !last.quoted) last.text += ` ${text}`
    else lines.push({ quoted, text: quoted ? `> ${text}` : text })
  }
  return lines.map((line) => line.text).join('\n')
}

/** The cut of a range, the whole memo without one; null for a range that is not inside the memo. */
export function cutSentences(sentences: readonly Sentence[], range: SentenceRange | null): Cut | null {
  const total = sentences.length
  const { from, to } = range ?? { from: 1, to: total }
  if (from < 1 || to < from || to > total) return null
  let end = to
  for (let next = sentences[end]; next && !next.quoted && isCorrection(next.text); next = sentences[end]) end++
  return {
    from,
    to: end,
    widenedTo: end > to ? end : null,
    before: from - 1,
    after: total - end,
    text: sentences
      .slice(from - 1, end)
      .filter((sentence) => !sentence.quoted)
      .map((sentence) => sentence.text)
      .join(' '),
  }
}
