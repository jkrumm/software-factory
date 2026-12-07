/**
 * Which words of a text are paths: `namedPaths` (files) for the chain's overlap read and the filing advice,
 * `scopedPaths` (files and directories) for the plan packet's duplicate chains, whose rows name an area. Pure functions
 * over text, so a path is what the words look like, never what a tree holds.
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

/**
 * The files and directories of `repo` a text names, in the order named: a leading repo name is dropped and a glob or
 * brace is cut to its directory. A bare name, an npm scope, an absolute or `~` path and a URL are not paths.
 */
export function scopedPaths(text: string, repo: string): string[] {
  const found = new Set<string>()
  // here a ':' or '#' inside a word ends the path too (`packages/server:src/x.ts`, `src/x.ts#name`)
  for (const word of bareWords(text).flatMap((bare) => (bare.includes('://') ? [] : bare.split(/[:#]/)))) {
    if (/^[@~/]/.test(word) || HOST.test(word)) continue
    let segments = word.split('/')
    if (segments[0] === repo) segments = segments.slice(1)
    const glob = segments.findIndex((segment) => segment.includes('*'))
    if (glob >= 0) segments = segments.slice(0, glob)
    const path = segments.join('/').replace(/\/+$/, '')
    if (path.includes('/') && !segments.includes('..')) found.add(path)
  }
  return [...found]
}
