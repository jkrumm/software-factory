import { ISSUE_NAME_MAX } from '@software-factory/contract'

/** A version written in words after its digits: `(three point six nine)`. */
const SPELLED = /\s*\([^()]*\b(?:point|dot)\b[^()]*\)/gi
const PREFIX =
  /^(?:(?:feat|fix|chore|docs|refactor|perf|test|ci|build)(?:\([^)]*\))?!?|Self-watch|Hygiene|Throughput):\s*/
/** Two slashes or more, or a leading one: a path, unlike `origin/master`. Its last segment stays. */
const PATH = /(?<![\w/.])(?:\/(?:[\w.@~+-]+\/)+|(?:[\w.@~+-]+\/){2,})[\w.@~+-]*/g
const CLAUSE = /[:;,]\s|\s[-–—]\s|\s\(|[.!?]\s/
/** A shorter first clause says nothing alone (`Signals`), so the title is cut at a word instead. */
const CLAUSE_MIN = 12
/** Words a name never ends on once it is cut. */
const DANGLING = /(?:\s+(?:a|an|the|of|in|on|to|and|or|for|with|at|by|from|is|are|its|that|which|than|as|so))+$/i

const trimmed = (text: string): string => text.replace(/[\s.,;:(–—-]+$/, '')

/**
 * The short name of a change from a longer text, at most `ISSUE_NAME_MAX` characters: no path, repo or commit prefix, no
 * spelled-out version; the first clause when it says enough, else the words that fit. Never cut inside a word (but for one
 * word longer than the whole name) and never marked with dots.
 */
export function nameFrom(text: string, repo?: string): string {
  let one = text.replace(/\s+/g, ' ').trim()
  one = one.replace(SPELLED, '').replace(PREFIX, '')
  if (repo && one.toLowerCase().startsWith(`${repo.toLowerCase()}:`)) one = one.slice(repo.length + 1).trim()
  one = one.replace(PATH, (path) => path.split('/').findLast(Boolean) ?? '')
  if (one.length <= ISSUE_NAME_MAX) return trimmed(one)
  const clause = trimmed(one.split(CLAUSE)[0] ?? '')
  if (clause.length >= CLAUSE_MIN && clause.length <= ISSUE_NAME_MAX) return clause
  const head = one.slice(0, ISSUE_NAME_MAX + 1)
  const space = head.lastIndexOf(' ')
  if (space <= 0) return one.slice(0, ISSUE_NAME_MAX).toWellFormed()
  return trimmed(head.slice(0, space).replace(DANGLING, ''))
}

/** What was given as a name, as it is stored, and the line that says it was changed. Null: nothing usable was given. */
export function givenName(given: string | undefined, repo?: string): { name: string | null; notice?: string } {
  if (given === undefined) return { name: null }
  const name = nameFrom(given, repo)
  if (!name) return { name: null, notice: 'the name has no words: not stored' }
  return name === given.trim()
    ? { name }
    : {
        name,
        notice: `the name is stored as "${name}" (at most ${ISSUE_NAME_MAX} characters, no path, prefix or spelled-out version)`,
      }
}

/** The line a filing without a name answers with. */
export const unnamedNotice = (title: string, repo: string, id: string): string =>
  `no name given: shown as "${nameFrom(title, repo)}"; set a better one with: factory issue name ${id} "<thing or effect>"`
