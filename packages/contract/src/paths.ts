/**
 * Which words of a text are paths: one rule for the chain's overlap read and the filing advice. Pure functions over
 * text, so a path is what the words look like, never what a tree holds.
 */

const PATHS_PER_NODE = 40

/** What ends a word: space, quotes, brackets, list punctuation. */
const BETWEEN = /[\s,;()<>{}"'`|=]+/
/** Directories and a file with an extension. An absolute path, `~`, a URL and a glob do not match. */
const FILE = /^(?!-)(?:[\w.@$+[\]-]+\/)+[\w.@$+[\]-]*\.[A-Za-z][A-Za-z0-9]{0,9}$/
const HOST = /^[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|de)\//

const bareWord = (word: string): string =>
  word
    // brackets and punctuation of the sentence around it (a Markdown link's `[`, a closing `]`)
    .replace(/^\[+/, '')
    .replace(/[.:!?\]*]+$/, '')
    // a line, a range or a column behind it
    .replace(/(?:#L\d+(?:-L?\d+)?|(?::\d+(?:-\d+)?)+)$/, '')
    .replace(/^(?:\*\*)?(?:\.\/)?/, '')

/** The words of a text without the punctuation, line and `./` around them. No path is over 300 characters, and the patterns backtrack on a very long word. */
export const bareWords = (text: string): string[] =>
  text
    .split(BETWEEN)
    .filter((word) => word.length <= 300)
    .map(bareWord)

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (value === null || typeof value !== 'object') return []
  return Object.values(value).flatMap(strings)
}

/** The repo-relative file paths a node's facts (text, or an object of them) name, in the order named, at most 40. */
export function namedPaths(facts: unknown): string[] {
  const found = new Set<string>()
  for (const text of strings(facts)) {
    for (const path of bareWords(text)) {
      if (!FILE.test(path) || HOST.test(path) || path.split('/').includes('..')) continue
      found.add(path)
      if (found.size === PATHS_PER_NODE) return [...found]
    }
  }
  return [...found]
}
