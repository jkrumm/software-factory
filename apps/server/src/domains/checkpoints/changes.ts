import type { TextBlock } from '@software-factory/contract'

/**
 * What is new in a document since an older revision: the two compared block by block, changed blocks sentence by sentence.
 * Pure. A change of white space, markup, a link's address or a block's place is no change.
 */

export type ChangeKind = 'added' | 'changed' | 'removed' | 'picture'

export interface TextChange {
  /** 1-based, in the order of the new text */
  n: number
  kind: ChangeKind
  /** the kind of block it stands in */
  block: TextBlock['kind']
  /** the passage of the new text it is shown at (for a removed one: the block before it), anchored as a comment is */
  quote: string
  occurrence: number
  prefix: string
  suffix: string
  path: string
  /** the words that stood there before; null for what is only added */
  was: string | null
  /** which picture of the new document it stands at (0-based), for a changed or added picture */
  picture: number | null
}

export interface Comparison {
  /** the changed words over all words, 0 to 1 */
  share: number
  /** more than half changed: no list, only the headings that are new or gone */
  rewritten: boolean
  changes: TextChange[]
  headings: { added: string[]; removed: string[] }
}

/** Above this many characters only whole blocks are compared, not their sentences. */
export const SENTENCE_LIMIT = 200_000
const REWRITTEN_ABOVE = 0.5
/** Two blocks that share at least this much of their words are one block, edited. */
const SAME_BLOCK = 0.3
const MAX_QUOTE = 2000
const MAX_WAS = 2000
const CONTEXT = 32

const wordsOf = (text: string): string[] => text.split(' ').filter((word) => word !== '')

/** The sentences of a block: cut after a full stop, a colon or a question where a capital or a digit follows. */
const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?…:]["”“’)]*) (?=["„“(]*[\p{Lu}\p{N}])/u)

/** The pairs of equal items of the longest common subsequence, as `[inA, inB]` indices in order. */
function common<T>(a: readonly T[], b: readonly T[]): [number, number][] {
  let from = 0
  while (from < a.length && from < b.length && a[from] === b[from]) from++
  let end = 0
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const n = a.length - from - end
  const m = b.length - from - end
  const table = new Int32Array((n + 1) * (m + 1))
  const at = (i: number, j: number) => table[i * (m + 1) + j] as number
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i * (m + 1) + j] = a[from + i] === b[from + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1))
  const pairs: [number, number][] = []
  for (let i = 0; i < from; i++) pairs.push([i, i])
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[from + i] === b[from + j]) pairs.push([from + i++, from + j++])
    else if (at(i + 1, j) >= at(i, j + 1)) i++
    else j++
  }
  for (let i = end; i > 0; i--) pairs.push([a.length - i, b.length - i])
  return pairs
}

/** The runs between the pairs of a common subsequence: `a[a0..a1)` became `b[b0..b1)`. */
function runs(pairs: readonly [number, number][], lengthA: number, lengthB: number) {
  const found: { a0: number; a1: number; b0: number; b1: number }[] = []
  let a0 = 0
  let b0 = 0
  for (const [a1, b1] of [...pairs, [lengthA, lengthB] as [number, number]]) {
    if (a1 > a0 || b1 > b0) found.push({ a0, a1, b0, b1 })
    a0 = a1 + 1
    b0 = b1 + 1
  }
  return found
}

/** How many words differ between two passages: the longer side's words outside what they share. */
function changedWords(before: string, after: string): number {
  const a = wordsOf(before)
  const b = wordsOf(after)
  // a very long pair is counted as a whole: the word table grows with the square
  if (a.length * b.length > 4_000_000) return Math.max(a.length, b.length)
  return Math.max(a.length, b.length) - common(a, b).length
}

function likeness(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0
  for (const word of a) if (b.has(word)) shared++
  return shared === 0 ? 0 : shared / (a.size + b.size - shared)
}

/** What a block is compared by: its words, a picture by `identity` of its address. */
const keyOf = (block: TextBlock, identity: (src: string) => string): string =>
  block.kind === 'picture' ? `\u0000${identity(block.src ?? '')}` : block.text

/** The new text as one line, with where each block starts: what a change's anchor is read from. */
function flatten(blocks: readonly TextBlock[]) {
  const starts: number[] = []
  let flat = ''
  for (const block of blocks) {
    if (block.kind !== 'picture' && flat !== '') flat += ' '
    starts.push(flat.length)
    if (block.kind !== 'picture') flat += block.text
  }
  return { flat, starts }
}

function anchorAt(flat: string, at: number, words: string) {
  const quote = words.slice(0, MAX_QUOTE).trimEnd()
  let occurrence = 0
  for (let found = flat.indexOf(quote); found !== -1 && found < at; found = flat.indexOf(quote, found + 1)) occurrence++
  return {
    quote,
    occurrence,
    prefix: flat.slice(Math.max(0, at - CONTEXT), at),
    suffix: flat.slice(at + quote.length, at + quote.length + CONTEXT),
  }
}

type Draft = Omit<TextChange, 'n'> & { at: number; words: number }

export function compare(
  before: readonly TextBlock[],
  after: readonly TextBlock[],
  options: { identity?: (src: string) => string; bySentence?: boolean } = {},
): Comparison {
  const identity = options.identity ?? ((src) => src)
  const bySentence = options.bySentence ?? true
  const oldKeys = before.map((block) => keyOf(block, identity))
  const newKeys = after.map((block) => keyOf(block, identity))
  const hunks = runs(common(oldKeys, newKeys), before.length, after.length)

  // a block taken out here and put in there, word for word, has moved: nothing to read
  const spare = new Map<string, number[]>()
  for (const hunk of hunks)
    for (let i = hunk.a0; i < hunk.a1; i++)
      spare.set(oldKeys[i] as string, [...(spare.get(oldKeys[i] as string) ?? []), i])
  const movedOld = new Set<number>()
  const movedNew = new Set<number>()
  for (const hunk of hunks)
    for (let j = hunk.b0; j < hunk.b1; j++) {
      const from = spare.get(newKeys[j] as string)?.shift()
      if (from === undefined) continue
      movedOld.add(from)
      movedNew.add(j)
    }

  const { flat, starts } = flatten(after)
  const pictureAt = new Map<number, number>()
  after.forEach((block, i) => {
    if (block.kind === 'picture') pictureAt.set(i, pictureAt.size)
  })
  const drafts: Draft[] = []

  /** A change shown at the words `words` of block `i`, which start at `offset` in it. */
  const at = (i: number, offset: number, words: string) => {
    const block = after[i] as TextBlock
    const start = (starts[i] as number) + offset
    return { at: start, block: block.kind, path: block.path, ...anchorAt(flat, start, words), picture: null }
  }
  /** Where what was taken out is shown: the end of the block before new position `j`, else the block after it. */
  const nextTo = (j: number) => {
    let i = j - 1
    while (i >= 0 && after[i]?.kind === 'picture') i--
    if (i < 0) i = after.findIndex((block) => block.kind !== 'picture')
    const block = after[i]
    if (!block) return { at: 0, block: 'paragraph' as const, path: '', ...anchorAt('', 0, ''), picture: null }
    const last = sentencesOf(block.text).at(-1) ?? block.text
    return at(i, block.text.length - last.length, last)
  }

  const added = (j: number) => {
    const block = after[j] as TextBlock
    if (block.kind === 'picture') {
      drafts.push({
        ...nextTo(j),
        kind: 'picture',
        block: 'picture',
        was: null,
        picture: pictureAt.get(j) ?? 0,
        words: 0,
      })
      return
    }
    drafts.push({ ...at(j, 0, block.text), kind: 'added', was: null, words: wordsOf(block.text).length })
  }
  const removed = (i: number, j: number) => {
    const block = before[i] as TextBlock
    const was = block.kind === 'picture' ? block.text || 'a picture' : block.text
    const words = block.kind === 'picture' ? 0 : wordsOf(block.text).length
    drafts.push({ ...nextTo(j), kind: 'removed', was: was.slice(0, MAX_WAS), words })
  }
  const edited = (i: number, j: number) => {
    const old = before[i] as TextBlock
    const now = after[j] as TextBlock
    if (!bySentence) {
      drafts.push({
        ...at(j, 0, now.text),
        kind: 'changed',
        was: old.text.slice(0, MAX_WAS),
        words: changedWords(old.text, now.text),
      })
      return
    }
    const a = sentencesOf(old.text)
    const b = sentencesOf(now.text)
    /** where each sentence starts in the block: they were cut at single spaces */
    const offsets: number[] = []
    let offset = 0
    for (const sentence of b) {
      offsets.push(offset)
      offset += sentence.length + 1
    }
    for (const run of runs(common(a, b), a.length, b.length)) {
      const was = a.slice(run.a0, run.a1).join(' ')
      const words = b.slice(run.b0, run.b1).join(' ')
      if (words === '') {
        const prior = run.b0 > 0 ? at(j, offsets[run.b0 - 1] as number, b[run.b0 - 1] as string) : nextTo(j)
        drafts.push({ ...prior, kind: 'removed', was: was.slice(0, MAX_WAS), words: wordsOf(was).length })
      } else
        drafts.push({
          ...at(j, offsets[run.b0] as number, words),
          kind: was === '' ? 'added' : 'changed',
          was: was === '' ? null : was.slice(0, MAX_WAS),
          words: changedWords(was, words),
        })
    }
  }

  for (const hunk of hunks) {
    const olds: number[] = []
    for (let i = hunk.a0; i < hunk.a1; i++) if (!movedOld.has(i)) olds.push(i)
    const news: number[] = []
    for (let j = hunk.b0; j < hunk.b1; j++) if (!movedNew.has(j)) news.push(j)
    // the same words cut into other blocks are markup alone
    const textIn = (blocks: readonly TextBlock[], at: readonly number[]) =>
      at.flatMap((i) => (blocks[i]?.kind === 'picture' ? [] : [blocks[i]?.text])).join(' ')
    const pictures = [...olds.map((i) => before[i]), ...news.map((j) => after[j])].some((b) => b?.kind === 'picture')
    if (!pictures && textIn(before, olds) === textIn(after, news)) continue

    const sets = olds.map((i) => new Set(wordsOf(before[i]?.text ?? '')))
    let next = 0
    for (const j of news) {
      const block = after[j] as TextBlock
      let best = -1
      let score = 0
      const mine = new Set(wordsOf(block.text))
      for (let k = next; k < olds.length; k++) {
        const other = before[olds[k] as number] as TextBlock
        if ((other.kind === 'picture') !== (block.kind === 'picture')) continue
        // a table row keeps its name in the first cell while the rest is written anew
        const named = block.kind === 'row' && other.kind === 'row' && wordsOf(other.text)[0] === wordsOf(block.text)[0]
        const like =
          block.kind === 'picture' ? 1 : Math.max(likeness(sets[k] as Set<string>, mine), named ? SAME_BLOCK : 0)
        if (like > score) [best, score] = [k, like]
        if (score === 1) break
      }
      if (best === -1 || score < SAME_BLOCK) {
        added(j)
        continue
      }
      for (let k = next; k < best; k++) removed(olds[k] as number, j)
      next = best + 1
      // another picture in the place of one is one change
      if (block.kind === 'picture') added(j)
      else edited(olds[best] as number, j)
    }
    for (let k = next; k < olds.length; k++) removed(olds[k] as number, hunk.b1)
  }

  const count = (blocks: readonly TextBlock[]) =>
    blocks.reduce((total, block) => total + (block.kind === 'picture' ? 0 : wordsOf(block.text).length), 0)
  const all = Math.max(count(before), count(after), 1)
  // words added here and taken out there are one rewrite, counted once
  const sum = (kind: ChangeKind) => drafts.reduce((total, draft) => total + (draft.kind === kind ? draft.words : 0), 0)
  const share = Math.min(1, (sum('changed') + Math.max(sum('added'), sum('removed'))) / all)
  const rewritten = share > REWRITTEN_ABOVE

  const headingsOf = (blocks: readonly TextBlock[]) =>
    new Set(blocks.flatMap((block) => (block.kind === 'heading' ? [block.text] : [])))
  const oldHeadings = headingsOf(before)
  const newHeadings = headingsOf(after)
  return {
    share: Math.round(share * 1000) / 1000,
    rewritten,
    headings: {
      added: [...newHeadings].filter((text) => !oldHeadings.has(text)),
      removed: [...oldHeadings].filter((text) => !newHeadings.has(text)),
    },
    changes: rewritten
      ? []
      : drafts
          .toSorted((a, b) => a.at - b.at)
          .map(({ at: _at, words: _words, ...change }, index) => ({ n: index + 1, ...change })),
  }
}
