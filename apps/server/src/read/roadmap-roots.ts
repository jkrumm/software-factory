import {
  type ChainModel,
  type ChainNode,
  reasonOf,
  type ReasonKind,
  type RoadmapRoot,
  rootKindOf,
  type WorkInput,
} from '@software-factory/contract'
import { holdsOf, nodeName, rootsOf } from './holds.ts'

/**
 * Which waits hold a product: the heads of its chain and the owner's drain, each with what of the product waits behind it.
 * Pure over the chain, read once for all products.
 */

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The word before the Issue's number in a root's words; any other reason reads "issue". */
const NOUNS: Partial<Record<ReasonKind, string>> = {
  decision: 'decision',
  review: 'review',
  errand: 'errand',
  timer: 'timer',
  spec: 'spec',
  paused: 'pause',
}

export interface RootFacts {
  now: Date
  chain: Pick<ChainModel, 'nodes' | 'edges'>
  /** the open Issues by id */
  issues: ReadonlyMap<string, WorkInput>
  /** the live drains: when each was set, by project ('' is the whole queue's) */
  drains: ReadonlyMap<string, Date>
}

export interface ProductRoots {
  /** the root that holds the most; null when nothing waits behind a wait */
  root: RoadmapRoot | null
  /** why the root stands; null for a plan row and without a root */
  reason: ReasonKind | null
  /** chain node ids behind any root that ends with the owner */
  behindYou: ReadonlySet<string>
}

interface Head {
  root: RoadmapRoot
  reason: ReasonKind | null
  held: readonly string[]
}

export const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`

const ageWords = (ms: number): string => {
  if (ms >= DAY_MS) return plural(Math.floor(ms / DAY_MS), 'day')
  return ms >= HOUR_MS ? plural(Math.floor(ms / HOUR_MS), 'hour') : 'under an hour'
}

const holdsWords = (issues: number, rows: number): string =>
  `holds ${[...(issues > 0 ? [plural(issues, 'Issue')] : []), ...(rows > 0 ? [plural(rows, 'row')] : [])].join(', ')}`

/** An unknown stored kind is no reason to fail the whole read: it names no root. */
function reasonKind(issue: WorkInput): ReasonKind | null {
  try {
    return reasonOf(issue)?.kind ?? null
  } catch {
    return null
  }
}

const countsOf = (held: readonly string[]) => {
  const rows = held.filter((id) => id.startsWith('row:')).length
  return { holdsRows: rows, holdsIssues: held.length - rows }
}

/** The roots of a product's members (the node ids of its plan rows and of its repos' open Issues). */
export function productRootsOf(
  facts: RootFacts,
): (members: ReadonlySet<string>, projects: readonly string[]) => ProductRoots {
  const nodes = new Map<string, ChainNode>(facts.chain.nodes.map((node) => [node.id, node]))
  const holds = holdsOf(facts.chain)
  const roots = rootsOf(facts.chain)
  const ageOf = (since: string | Date | null): number | null =>
    since === null ? null : Math.max(0, facts.now.getTime() - new Date(since).getTime())
  /** every node behind a head, in the ids the chain uses */
  const behind = (head: string): string[] => {
    const held = holds(head)
    return [...held.issues.map((i) => i.issue), ...held.rows.map((r) => `row:${r.row}`)]
  }

  /** A node others wait behind, as a head; null for a closed one, or one that holds nothing of the product. */
  const chainHead = (id: string, members: ReadonlySet<string>): Head | null => {
    const node = nodes.get(id)
    const issue = facts.issues.get(id)
    const reason = issue ? reasonKind(issue) : null
    if (!node || (node.kind === 'issue' && reason === null)) return null
    const held = behind(id).filter((member) => members.has(member))
    if (held.length === 0) return null
    // a row not yet filed waits for its date, or for the factory to file it
    const dated = node.notBefore !== null && Date.parse(node.notBefore) > facts.now.getTime()
    const name =
      node.kind === 'row'
        ? `row ${nodeName(id)}`
        : `${(reason && NOUNS[reason]) ?? 'issue'} ${id.replace('issue_', '')}`
    const ageMs = ageOf(node.since)
    const counts = countsOf(held)
    const words = [
      node.title.replace(/[\s.]+$/, ''),
      name,
      ...(ageMs === null ? [] : [ageWords(ageMs)]),
      holdsWords(counts.holdsIssues, counts.holdsRows),
    ].join(', ')
    return {
      reason,
      held,
      root: {
        kind: rootKindOf(reason ?? (dated ? 'date' : 'chain')),
        ref: nodeName(id),
        title: node.title,
        ageMs,
        ...counts,
        words,
      },
    }
  }

  /** The owner's drain over these projects: the Issues it keeps out and everything behind them. */
  const drainHead = (members: ReadonlySet<string>, projects: readonly string[]): Head | null => {
    const [first] = ['', ...projects]
      .flatMap((project) => {
        const at = facts.drains.get(project)
        return at ? [{ project, at }] : []
      })
      .sort((a, b) => a.at.getTime() - b.at.getTime())
    if (!first) return null
    const kept = [...members].filter((id) => {
      const issue = facts.issues.get(id)
      return issue !== undefined && reasonKind(issue) === 'drain'
    })
    const held = [...new Set([...kept, ...kept.flatMap(behind)])].filter((member) => members.has(member))
    if (held.length === 0) return null
    const counts = countsOf(held)
    const since = `${first.at.getUTCDate()} ${MONTHS[first.at.getUTCMonth()]}`
    return {
      reason: 'drain',
      held,
      root: {
        kind: rootKindOf('drain'),
        ref: `switch:${first.project}`,
        title: 'your drain',
        ageMs: ageOf(first.at),
        ...counts,
        words: `your drain since ${since}, ${holdsWords(counts.holdsIssues, counts.holdsRows)}`,
      },
    }
  }

  return (members, projects) => {
    const drain = drainHead(members, projects)
    const heads = [...new Set([...members].flatMap(roots))].flatMap((id) => {
      const head = chainHead(id, members)
      // an Issue the drain keeps out is counted under the drain
      return head && !(drain && head.reason === 'drain') ? [head] : []
    })
    if (drain) heads.push(drain)
    const [largest] = heads.sort(
      (a, b) =>
        b.held.length - a.held.length ||
        (b.root.ageMs ?? 0) - (a.root.ageMs ?? 0) ||
        a.root.ref.localeCompare(b.root.ref, 'en', { numeric: true }),
    )
    return {
      root: largest?.root ?? null,
      reason: largest?.reason ?? null,
      behindYou: new Set(heads.filter((head) => head.root.kind === 'you').flatMap((head) => head.held)),
    }
  }
}
