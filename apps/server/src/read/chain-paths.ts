import type { ChainOverlap } from '@software-factory/contract'
import { meaningfulPaths } from '../kernel/edge-need.ts'

/**
 * The paths the open nodes of the chain name, and which of them two or more name. Pure functions over text: a read runs
 * no git, so a path is what the words look like, never what the tree holds.
 */

const PATHS_PER_NODE = 40
/** A path named by more than this share of a repo's open nodes is hot: it says nothing about a pair. */
const HOT_SHARE = 0.05

/** What ends a word: space, quotes, brackets, list punctuation. */
const BETWEEN = /[\s,;()<>{}"'`|=]+/
/** Directories and a file with an extension. An absolute path, `~`, a URL and a glob do not match. */
const FILE = /^(?!-)(?:[\w.@$+[\]-]+\/)+[\w.@$+[\]-]*\.[A-Za-z][A-Za-z0-9]{0,9}$/
const HOST = /^[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|de)\//

function pathOf(word: string): string | null {
  const bare = word
    // brackets and punctuation of the sentence around it (a Markdown link's `[`, a closing `]`)
    .replace(/^\[+/, '')
    .replace(/[.:!?\]*]+$/, '')
    // a line, a range or a column behind it
    .replace(/(?:#L\d+(?:-L?\d+)?|(?::\d+(?:-\d+)?)+)$/, '')
    .replace(/^(?:\*\*)?(?:\.\/)?/, '')
  if (!FILE.test(bare) || HOST.test(bare) || bare.split('/').includes('..')) return null
  return bare
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (value === null || typeof value !== 'object') return []
  return Object.values(value).flatMap(strings)
}

/** The repo-relative file paths a node's facts (text, or an object of them) name, in the order named, at most 40. */
export function namedPaths(facts: unknown): string[] {
  const found = new Set<string>()
  for (const text of strings(facts)) {
    for (const word of text.split(BETWEEN)) {
      const path = pathOf(word)
      if (path !== null) found.add(path)
      if (found.size === PATHS_PER_NODE) return [...found]
    }
  }
  return [...found]
}

/**
 * Per repo, each path two or more of its open nodes name, the most shared first; `hot` holds those more than 5 % of the
 * repo's open nodes name. A path only two name is never hot, so a repo with few open nodes still shows its pairs. The
 * paths every Issue touches (`SHARED_PATHS`: the plan file, lockfiles) pair nobody.
 */
export function overlapsOf(open: readonly { id: string; repo: string; paths: readonly string[] }[]): {
  overlaps: ChainOverlap[]
  hot: ChainOverlap[]
} {
  const overlaps: ChainOverlap[] = []
  const hot: ChainOverlap[] = []
  for (const [repo, nodes] of Map.groupBy(open, (node) => node.repo)) {
    const named = new Map<string, string[]>()
    for (const node of nodes) {
      for (const path of meaningfulPaths(node.paths)) named.set(path, [...(named.get(path) ?? []), node.id])
    }
    for (const [path, ids] of named) {
      if (ids.length < 2) continue
      const isHot = ids.length > 2 && ids.length > nodes.length * HOT_SHARE
      ;(isHot ? hot : overlaps).push({ repo, path, nodes: ids })
    }
  }
  const mostSharedFirst = (a: ChainOverlap, b: ChainOverlap): number =>
    b.nodes.length - a.nodes.length || a.repo.localeCompare(b.repo) || a.path.localeCompare(b.path)
  return { overlaps: overlaps.sort(mostSharedFirst), hot: hot.sort(mostSharedFirst) }
}
