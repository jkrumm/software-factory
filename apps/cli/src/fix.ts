import { FactoryError } from './exit.ts'

/**
 * What an error line's `fix` is built from: a shell word, a command line, and the nearest word of a list. A fix is a
 * command the caller can run as it is, so every word is quoted the way a shell reads it back.
 */

const SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/

/** One shell word: bare when it has nothing special, double-quoted when that is safe, else single-quoted. */
export function shellWord(word: string): string {
  if (word !== '' && SAFE.test(word)) return word
  if (!/["$`\\!]/.test(word)) return `"${word}"`
  return `'${word.replaceAll("'", "'\\''")}'`
}

/** `factory <words>` as one line a shell runs back to the same arguments. */
export const commandLine = (bin: string, words: readonly string[]): string => [bin, ...words.map(shellWord)].join(' ')

/** A chat's refusal for want of the owner's message carries his last one: the same command on it, else the error as is. */
export const onHisWord = (error: unknown, words: readonly string[]): unknown =>
  error instanceof FactoryError && typeof error.details.hisMessage === 'number'
    ? error.withFix(`FACTORY_MESSAGE=${error.details.hisMessage} ${commandLine('factory', words)}`)
    : error

/** Edit distance with insertion, deletion, substitution and the swap of two neighbours. */
export function editDistance(a: string, b: string): number {
  const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  )
  const at = (i: number, j: number): number => rows[i]?.[j] ?? 0
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let best = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, at(i - 2, j - 2) + 1)
      const row = rows[i]
      if (row) row[j] = best
    }
  }
  return at(a.length, b.length)
}

/** The one candidate within `max` edits of `word`; none when nothing is near or two are equally near. */
export function nearest(word: string, candidates: readonly string[], max = 2): string | undefined {
  const near = candidates
    .map((candidate) => ({ candidate, distance: editDistance(word, candidate) }))
    .filter(({ distance }) => distance <= max && distance < word.length)
    .sort((a, b) => a.distance - b.distance)
  const [first, second] = near
  if (!first || second?.distance === first.distance) return undefined
  return first.candidate
}
