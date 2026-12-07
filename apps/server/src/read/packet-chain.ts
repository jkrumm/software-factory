import type { ChainModel, ChainNode, StaleWaitEntry, StaleWaitsModel } from '@software-factory/contract'
import { nodeName } from './holds.ts'
import { REDACTED_REPO } from './work.ts'

/**
 * The two sections of the Queue Manager's packet about what is stuck: the stale waits by group, each ending in how it is
 * released, and the blocked chain reduced to one line per set of blockers. Pure over the two reads, which redact work
 * repos themselves: only ids, names, states and ages are printed here.
 */

const HOUR_MS = 3_600_000
/** a node is in the blocked chain once it has stood blocked this long */
const BLOCKED_HOURS = 6
const IDS_SHOWN = 6

const byId = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true })

const listed = (ids: readonly string[]): string =>
  ids.length > IDS_SHOWN ? `${ids.slice(0, IDS_SHOWN).join(', ')} +${ids.length - IDS_SHOWN}` : ids.join(', ')

/** The command that ends a wait, or looks at what it waits on; a clock needs none. */
function releaseOf(entry: StaleWaitEntry): string {
  const { kind, root } = entry
  const look = `factory issue show ${entry.issue}`
  if (root === null) return look
  switch (kind) {
    case 'drain':
      return root === 'switch queue'
        ? 'factory queue set run'
        : `factory queue set run --project ${root.slice('switch '.length)}`
    case 'timer':
      return `ends by itself at ${root}`
    case 'dependency':
      return `factory issue show ${root.split(', ')[0]}`
    case 'gate': {
      const noun = /^(decision|errand|artifact)_/.exec(root)?.[1]
      return noun ? `factory ${noun} show ${root}` : look
    }
    default:
      return look
  }
}

/** One line per project, kind and setter, the oldest first: a drain of 25 Issues is one line. */
export function staleSection(stale: StaleWaitsModel | null): string[] {
  if (!stale) return ['- stale waits unread']
  const lines = stale.groups
    .toSorted((a, b) => a.since.localeCompare(b.since) || b.count - a.count)
    .map((group) => {
      // entries are oldest first
      const mine = stale.entries.filter(
        (entry) => entry.project === group.project && entry.kind === group.kind && entry.setter === group.setter,
      )
      // each switch a drain names has to be set; any other group, and a work repo's drain with no switch, is begun at its oldest
      const switches = group.kind === 'drain' ? mine.filter((entry) => entry.root !== null) : []
      const ends = [...new Set((switches.length > 0 ? switches : mine.slice(0, 1)).map(releaseOf))]
      return `- ${group.words}: ${ends.join('; ')}`
    })
  return [...lines, ...(stale.queueRead ? [] : ['- held Issues unread: the queue read failed'])]
}

/** The sets of nodes that wait on each other over open edges (Tarjan), each sorted. */
export function cyclesOf(edges: ChainModel['edges']): string[][] {
  const next = new Map<string, string[]>()
  for (const edge of edges) if (!edge.closed) next.set(edge.from, [...(next.get(edge.from) ?? []), edge.to])
  const seen = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const stacked = new Set<string>()
  const cycles: string[][] = []
  const visit = (node: string): void => {
    const index = seen.size
    seen.set(node, index)
    low.set(node, index)
    stack.push(node)
    stacked.add(node)
    for (const other of next.get(node) ?? []) {
      if (!seen.has(other)) {
        visit(other)
        low.set(node, Math.min(low.get(node) ?? index, low.get(other) ?? index))
      } else if (stacked.has(other)) low.set(node, Math.min(low.get(node) ?? index, seen.get(other) ?? index))
    }
    if (low.get(node) !== index) return
    const set = stack.splice(stack.indexOf(node))
    for (const id of set) stacked.delete(id)
    if (set.length > 1 || next.get(node)?.includes(node)) cycles.push(set.toSorted(byId))
  }
  for (const node of [...next.keys()].toSorted(byId)) if (!seen.has(node)) visit(node)
  return cycles.toSorted((a, b) => byId(a[0] ?? '', b[0] ?? ''))
}

/**
 * Cycles first, then the Issues blocked over `BLOCKED_HOURS`, one line per set of blockers, the most blocked first. A
 * plan row has no age, so it appears only as a blocker or in a cycle.
 */
export function chainSection(chain: ChainModel, now: Date): string[] {
  const nodes = new Map(chain.nodes.map((node) => [node.id, node]))
  const hoursOf = (node: ChainNode): number | null =>
    node.since === null ? null : Math.floor((now.getTime() - Date.parse(node.since)) / HOUR_MS)
  const stateOf = (id: string): string => {
    const node = nodes.get(id)
    if (!node) return `${nodeName(id)} unread`
    if (node.kind === 'row') return `${nodeName(id)} not filed, ${node.state}`
    const hours = hoursOf(node)
    return `${id} ${node.state}${node.waitReason ? `/${node.waitReason}` : ''}${hours === null ? '' : ` ${hours} h`}`
  }

  const blockers = new Map<string, string[]>()
  for (const edge of chain.edges) {
    if (!edge.closed) blockers.set(edge.from, [...(blockers.get(edge.from) ?? []), edge.to])
  }
  const groups = new Map<string, { after: string[]; held: ChainNode[]; hours: number }>()
  for (const [id, after] of blockers) {
    const node = nodes.get(id)
    const hours = node?.kind === 'issue' && node.state !== 'closed' ? hoursOf(node) : null
    if (!node || hours === null || hours < BLOCKED_HOURS) continue
    const sorted = after.toSorted(byId)
    const key = sorted.join(' ')
    const group = groups.get(key) ?? { after: sorted, held: [], hours: 0 }
    group.held.push(node)
    group.hours = Math.max(group.hours, hours)
    groups.set(key, group)
  }

  return [
    ...cyclesOf(chain.edges).map((cycle) => `- CYCLE, these wait on each other: ${listed(cycle.map(nodeName))}`),
    ...[...groups.values()]
      .toSorted(
        (a, b) => b.held.length - a.held.length || b.hours - a.hours || byId(a.after[0] ?? '', b.after[0] ?? ''),
      )
      .map(({ after, held, hours }) => {
        const repos = [...new Set(held.map((node) => node.repo ?? REDACTED_REPO))].toSorted().join(', ')
        const ids = held.map((node) => node.id).toSorted(byId)
        return `- x${held.length} ${repos}: ${listed(ids)}, up to ${hours} h, behind ${after.map(stateOf).join('; ')}`
      }),
  ]
}
