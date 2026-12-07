import type { ChainModel } from '@software-factory/contract'

/** The most nodes an `issue` read answers; the rest are counted in `hidden`, the farthest from the Issue first. */
export const CHAIN_ISSUE_LIMIT = 200

/** The ids reached from `start` along `next`, with how many edges away each is. */
function reach(start: string, next: ReadonlyMap<string, readonly string[]>): Map<string, number> {
  const distance = new Map([[start, 0]])
  // a Map is iterated in insertion order and takes what is added on the way: a breadth-first walk
  for (const [id, steps] of distance) {
    for (const other of next.get(id) ?? []) if (!distance.has(other)) distance.set(other, steps + 1)
  }
  return distance
}

/** What `issue` waits on and what waits on it, transitively, over closed edges too; the nearest first. */
function connectedTo(model: ChainModel, issue: string): string[] {
  const up = new Map<string, string[]>()
  const down = new Map<string, string[]>()
  for (const { from, to } of model.edges) {
    up.set(from, [...(up.get(from) ?? []), to])
    down.set(to, [...(down.get(to) ?? []), from])
  }
  const distance = new Map([...reach(issue, down), ...reach(issue, up)])
  return [...distance].toSorted((a, b) => a[1] - b[1]).map(([id]) => id)
}

/**
 * The chain narrowed to one Issue's connections, one repo, or both: the same shape with fewer nodes, and the edges between
 * them. It works on the answered model, so a reader who may not see a work repo cannot ask for it by name. `blocking` keeps
 * every blocker of a kept node: a node blocked from another repo must not read as free.
 */
export function narrowChain(model: ChainModel, by: { issue?: string; repo?: string }): ChainModel {
  if (by.issue === undefined && by.repo === undefined) return model
  const inRepo = new Set(model.nodes.filter((n) => by.repo === undefined || n.repo === by.repo).map((n) => n.id))
  const matched = by.issue === undefined ? [...inRepo] : connectedTo(model, by.issue).filter((id) => inRepo.has(id))
  const kept = new Set(by.issue === undefined ? matched : matched.slice(0, CHAIN_ISSUE_LIMIT))
  const overlapsOf = (overlaps: NonNullable<ChainModel['overlaps']>) =>
    overlaps.map((o) => ({ ...o, nodes: o.nodes.filter((id) => kept.has(id)) })).filter((o) => o.nodes.length > 1)
  return {
    at: model.at,
    nodes: model.nodes.filter((n) => kept.has(n.id)),
    edges: model.edges.filter((e) => kept.has(e.from) && kept.has(e.to)),
    blocking: Object.fromEntries(Object.entries(model.blocking).filter(([id]) => kept.has(id))),
    ...(model.overlaps ? { overlaps: overlapsOf(model.overlaps) } : {}),
    ...(model.hot ? { hot: overlapsOf(model.hot) } : {}),
    ...(matched.length > kept.size ? { hidden: matched.length - kept.size } : {}),
  }
}
