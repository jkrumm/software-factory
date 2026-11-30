import type { ChainOverlap } from '@software-factory/contract'
import { meaningfulPaths } from '../kernel/edge-need.ts'

/**
 * The paths the open nodes of the chain name, and which of them two or more name. Pure functions over text: a read runs
 * no git, so a path is what the words look like, never what the tree holds.
 */

/** A path named by more than this share of a repo's open nodes is hot: it says nothing about a pair. */
const HOT_SHARE = 0.05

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
