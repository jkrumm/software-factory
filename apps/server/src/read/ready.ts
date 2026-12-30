import type { SQL } from 'bun'
import * as z from 'zod'
import {
  type ChainModel,
  type ChainNode,
  PLAN_SHIPPED_OUTCOMES,
  hasAgent,
  pulseStateOf,
  READY_CLASSES,
  type ReadyClass,
  type ReadyModel,
  type ReadyRoot,
  reasonOf,
  rootClassOf,
  holdKindOf,
} from '@software-factory/contract'
import { PLAN_EVENT_KINDS, STATUS_AFTER } from '../kernel/plan-status.ts'
import { readChain, type RedactedChain } from './chain.ts'
import { liveQueueRows, QueueRow, type QueueReasons, switchesOf } from './flow.ts'
import { nodeName, rootsOf } from './holds.ts'
import { productsOf, type ProductProject } from './products.ts'
import { readLater } from './plan-later.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import type { ProjectGroups } from './project-groups.ts'
import { isWorkRepo, loadOpenProjects, REDACTED_REPO } from './work.ts'

/**
 * Why each open Issue that is neither ready nor running waits: the walk down its open edges to the first node that waits on
 * nothing in the graph, and what kind of root that is. A read over stored facts and the queue reasons, never a stored flag.
 */

/** A gate not yet passed. */
export interface OpenGate {
  issue: string
  kind: string
  /** a date, a release, a pull request, or an owner gate's question */
  ref: string
  due: Date | null
  createdAt: Date
}

/** An edge not released though its blocker has closed. */
export interface ClosedWait {
  from: string
  to: string
  /** set when the blocker closed without shipping and the edge needs it shipped */
  heldAt: Date | null
  days: number | null
  closedAt: Date | null
  outcome: string | null
}

export interface ReadyFacts {
  now: Date
  chain: Pick<ChainModel, 'nodes' | 'edges'>
  queue: QueueReasons | null
  queueOrder: readonly string[]
  gates: readonly OpenGate[]
  closedWaits: readonly ClosedWait[]
  /** the plan row's key of a filed Issue */
  keys: ReadonlyMap<string, string>
  /** the plans paused or later, by `<project>/<plan>` */
  stoppedPlans: ReadonlyMap<string, 'paused' | 'later'>
  /** the plan `<project>/<plan>` of an Issue or a plan row, by chain node id */
  plans: ReadonlyMap<string, string>
  /** a plan whose name the reader may not see */
  hiddenPlan: (plan: string) => boolean
  drained: (node: ChainNode) => boolean
  /** whether a node is among those asked for */
  inScope: (node: ChainNode) => boolean
  /** told the root of every node that waits, a row that is its own root included */
  onRoot?: ((id: string, root: Pick<ReadyRoot, 'ref' | 'class' | 'why' | 'gate' | 'since'>) => void) | undefined
}

/** The most stuck first: an Issue that waits on several roots is counted under the one that moves last. */
const STUCK: readonly ReadyClass[] = ['held', 'stranded', 'owner', 'gate', 'work']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)
const QUESTION_MAX = 60

/** One collator: `localeCompare` with options makes one per call. */
const byId = new Intl.Collator('en', { numeric: true }).compare
const day = (date: Date): string => `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
const short = (text: string): string => (text.length > QUESTION_MAX ? `${text.slice(0, QUESTION_MAX - 1)}…` : text)
const ref = (id: string): string => (id.startsWith('issue_') ? `#${id.slice('issue_'.length)}` : nodeName(id))

/** A root before the Issues and rows behind it are put under it. */
type Found = Omit<ReadyRoot, 'issues' | 'rows'>

/** The cycles among the open edges, each as its nodes in order; one per back edge of a depth-first walk. */
function cyclesOf(blockers: ReadonlyMap<string, readonly string[]>): string[][] {
  const done = new Set<string>()
  const path: string[] = []
  const cycles: string[][] = []
  const walk = (node: string): void => {
    path.push(node)
    for (const next of blockers.get(node) ?? []) {
      const at = path.indexOf(next)
      if (at >= 0) cycles.push(path.slice(at))
      else if (!done.has(next)) walk(next)
    }
    path.pop()
    done.add(node)
  }
  for (const node of [...blockers.keys()].sort(byId)) if (!done.has(node)) walk(node)
  return cycles
}

export function readyOf(facts: ReadyFacts, explain: boolean): ReadyModel {
  const nodes = new Map(facts.chain.nodes.map((node) => [node.id, node]))
  const queueKind = (id: string): string | null => {
    const node = nodes.get(id)
    return node?.state === 'queued' || node?.state === 'settling' ? holdKindOf(facts.queue?.get(id)) : null
  }
  const stateOf = (node: ChainNode) => pulseStateOf({ state: node.state, queueKind: queueKind(node.id) })
  const isOpenIssue = (node: ChainNode): boolean => node.kind === 'issue' && node.state !== 'closed'
  const running = (id: string): boolean => {
    const node = nodes.get(id)
    return node !== undefined && isOpenIssue(node) && hasAgent(stateOf(node))
  }

  // a running Issue waits for nothing, whatever edge it still carries
  const edges = facts.chain.edges.filter((edge) => !edge.closed && !running(edge.from))
  const blockers = new Map<string, string[]>()
  for (const edge of edges) blockers.set(edge.from, [...(blockers.get(edge.from) ?? []), edge.to])
  const cycles = cyclesOf(blockers)
  const cycleOf = new Map(cycles.flatMap((cycle) => cycle.map((id) => [id, cycle] as const)))
  const roots = rootsOf({ edges })

  const keyOf = (id: string): string | null =>
    id.startsWith('row:') ? nodeName(id).split(':').slice(1).join(':') || null : (facts.keys.get(id) ?? null)
  const about = (node: ChainNode) => ({
    ref: node.id,
    key: keyOf(node.id),
    repo: node.repo,
    title: node.title,
    short: node.short,
    since: node.since,
  })
  const found = (node: ChainNode, cls: ReadyClass, why: string, gate: ReadyRoot['gate'] = null): Found => ({
    ...about(node),
    class: cls,
    why,
    gate,
  })

  /** A root that is a closed Issue: the edge into it is not released. */
  const closedRoot = (node: ChainNode, from: readonly string[]): Found => {
    const wait = facts.closedWaits.find((w) => w.to === node.id && from.includes(w.from))
    const outcome = wait?.outcome ?? 'unshipped'
    if (wait && !wait.heldAt && wait.days !== null && wait.closedAt) {
      const ends = new Date(wait.closedAt.getTime() + wait.days * 86_400_000)
      const gate = { kind: 'date', ref: ends.toISOString(), nextCheck: ends.toISOString() }
      return found(node, 'gate', `date gate: ${wait.days} days after ${ref(node.id)} closed, ends ${day(ends)}`, gate)
    }
    if (wait && !wait.heldAt && SHIPPED.has(outcome))
      return found(node, 'work', `${ref(node.id)} shipped, the edge is not released yet`)
    return found(node, 'held', `broken edge: ${ref(node.id)} closed ${outcome}`)
  }

  /** a hidden node's plan, and a work project's, is never named */
  const planWords = (node: ChainNode, plan: string | undefined, stopped: string): string => {
    const named = plan && node.repo !== REDACTED_REPO && !facts.hiddenPlan(plan)
    return `${named ? `plan ${plan}` : 'its plan'} is ${stopped}`
  }

  /** The stop of a node not started: its plan is paused or later, or its project drains. */
  const strandedRoot = (node: ChainNode): Found | null => {
    const plan = facts.plans.get(node.id)
    const stopped = plan === undefined ? undefined : facts.stoppedPlans.get(plan)
    if (stopped) return found(node, 'stranded', planWords(node, plan, stopped))
    return facts.drained(node) ? found(node, 'stranded', `project ${node.repo} is drained`) : null
  }

  const rowRoot = (node: ChainNode): Found => {
    if (node.rowBlock === 'invalid') return found(node, 'held', 'row held: its file is invalid')
    if (node.rowBlock === 'later' || node.rowBlock === 'closed')
      return found(node, 'stranded', planWords(node, facts.plans.get(node.id), node.rowBlock))
    const stopped = strandedRoot(node)
    if (stopped) return stopped
    const gate = node.gates?.find((g) => !g.passed && g.kind === 'owner') ?? node.gates?.find((g) => !g.passed)
    if (gate) {
      const named = gate.ref ? ` ${short(gate.ref)}` : ''
      return found(node, gate.kind === 'owner' ? 'owner' : 'gate', `${gate.kind} gate${named}`, {
        kind: gate.kind,
        ref: gate.ref,
        nextCheck: gate.kind === 'date' ? gate.ref : null,
      })
    }
    if (node.notBefore && Date.parse(node.notBefore) > facts.now.getTime()) {
      const until = new Date(node.notBefore)
      return found(node, 'gate', `row not before ${day(until)}`, {
        kind: 'date',
        ref: node.notBefore,
        nextCheck: node.notBefore,
      })
    }
    if (node.planned === 'issue')
      return found(node, 'held', 'row held: a blocker closed without shipping, or its key was used before')
    return found(node, 'work', 'row to be filed')
  }

  const issueRoot = (node: ChainNode): Found => {
    const state = stateOf(node)
    if (hasAgent(state)) return found(node, 'work', 'running')
    if (state === 'ready') return found(node, 'work', 'ready')
    const queued = queueKind(node.id)
    const reason = reasonOf({ state: node.state, waitReason: node.waitReason, queueKind: queued })?.kind ?? null
    const byReason = reason === null ? 'work' : rootClassOf(reason)
    const mine = facts.gates.filter((g) => g.issue === node.id)
    const other = mine.find((g) => g.kind !== 'owner')
    const asked = mine.find((g) => g.kind === 'owner')
    const opensAt = facts.queue?.get(node.id)?.opensAt ?? null
    const hidden = node.repo === REDACTED_REPO
    // a queue reason `gate` names an owner gate too, which is the owner's
    if (other || (byReason === 'gate' && !asked)) {
      const kind = other?.kind ?? reason ?? 'gate'
      const named = other && !hidden ? other.ref : null
      const nextCheck = opensAt ?? other?.due?.toISOString() ?? null
      const next = nextCheck ? `, next check ${day(new Date(nextCheck))}` : ''
      const words = other ? `${kind} gate${named ? ` ${short(named)}` : ''}` : (WAIT_WORDS[kind] ?? kind)
      return found(node, 'gate', `${words}${next}`, { kind, ref: named, nextCheck })
    }
    if (asked) {
      const question = hidden ? '' : ` (${short(asked.ref)})`
      return found(node, 'owner', `owner gate${question}, asked ${day(asked.createdAt)}`, {
        kind: 'owner',
        ref: hidden ? null : asked.ref,
        nextCheck: asked.due?.toISOString() ?? null,
      })
    }
    const since = node.since ? `, since ${day(new Date(node.since))}` : ''
    if (byReason === 'owner' || byReason === 'held' || reason === 'paused')
      return found(node, byReason, `${WAIT_WORDS[reason ?? ''] ?? reason}${since}`)
    if (queued === 'drain') return found(node, 'stranded', `project ${node.repo} is drained`)
    if (queued === 'plan_paused' || queued === 'plan_later') {
      const plan = (facts.queue?.get(node.id) as { ref?: string } | undefined)?.ref
      return found(node, 'stranded', planWords(node, plan, queued.slice('plan_'.length)))
    }
    return found(node, 'work', 'nothing it waits on is open')
  }

  /** What a node on the way waits for beside its edges; null when it waits for them alone. */
  const ownWait = (node: ChainNode): Found | null => {
    if (node.kind === 'row') {
      const own = rowRoot(node)
      return own.class === 'work' || (own.class === 'held' && !node.rowBlock) ? null : own
    }
    if (!isOpenIssue(node)) return null
    const own = issueRoot(node)
    if (own.class !== 'work') return own
    return node.state === 'queued' ? strandedRoot(node) : null
  }

  const cycleRoot = (cycle: readonly string[]): Found => ({
    ref: `cycle:${cycle[0]}`,
    class: 'held',
    key: null,
    repo: null,
    title: 'a cycle of waits',
    short: 'a cycle of waits',
    why: `cycle: ${[...cycle, cycle[0] ?? ''].map(ref).join(' -> ')}`,
    gate: null,
    since: null,
  })

  /** Every node behind a node, itself included, down the open edges. */
  const reach = (id: string): string[] => {
    const seen = new Set([id])
    for (const next of seen) for (const blocker of blockers.get(next) ?? []) seen.add(blocker)
    return [...seen]
  }

  /** The one root of a node: a cycle it runs into, else the most stuck of what it walks to and of the waits on the way. */
  const rootOf = (node: ChainNode): Found => {
    const walked = reach(node.id)
    const looped = walked.find((id) => cycleOf.has(id))
    if (looped) return cycleRoot(cycleOf.get(looped) ?? [looped])
    const heads = blockers.has(node.id) ? roots(node.id) : [node.id]
    const ends = heads
      .flatMap((id) => {
        const head = nodes.get(id)
        if (!head) return []
        if (head.kind === 'row') return [rowRoot(head)]
        return [head.state === 'closed' ? closedRoot(head, walked) : issueRoot(head)]
      })
      .sort((a, b) => (a.since ?? '').localeCompare(b.since ?? '') || byId(a.ref, b.ref))
    // the nodes on the way, the deepest first, so that of two equal waits the one nearer the root names it
    const between = walked
      .filter((id) => !heads.includes(id))
      .reverse()
      .flatMap((id) => {
        const on = nodes.get(id)
        const own = on ? ownWait(on) : null
        return own ? [own] : []
      })
    const [worst] = [...ends, ...between].sort((a, b) => STUCK.indexOf(a.class) - STUCK.indexOf(b.class))
    return worst ?? issueRoot(node)
  }

  const groups = new Map<string, ReadyRoot>()
  const groupOf = (root: Found): ReadyRoot => {
    const key = `${root.ref}|${root.class}`
    const group = groups.get(key) ?? { ...root, issues: [], rows: [] }
    groups.set(key, group)
    return group
  }

  const classes = Object.fromEntries(READY_CLASSES.map((cls) => [cls, 0])) as Record<ReadyClass, number>
  const ready: ChainNode[] = []
  let runningCount = 0
  let waiting = 0
  const asked = facts.chain.nodes.filter(facts.inScope)
  for (const node of asked) {
    if (node.kind === 'row') {
      if (node.state !== 'waiting' && !node.gates?.some((gate) => !gate.passed)) continue
      const root = rootOf(node)
      facts.onRoot?.(node.id, root)
      if (root.ref !== node.id) groupOf(root).rows.push(nodeName(node.id))
      continue
    }
    if (!isOpenIssue(node)) continue
    const state = stateOf(node)
    if (hasAgent(state)) runningCount++
    else if (state === 'ready') ready.push(node)
    else {
      const root = rootOf(node)
      facts.onRoot?.(node.id, root)
      waiting++
      classes[root.class]++
      groupOf(root).issues.push(node.id)
    }
  }

  const place = new Map(facts.queueOrder.map((id, at) => [id, at]))
  const last = facts.queueOrder.length
  ready.sort((a, b) => (place.get(a.id) ?? last) - (place.get(b.id) ?? last) || byId(a.id, b.id))
  const model: ReadyModel = {
    at: facts.now.toISOString(),
    queueRead: facts.queue !== null,
    counts: { ready: ready.length, running: runningCount, waiting, classes },
    ready: ready.map((node) => ({
      issue: node.id,
      key: keyOf(node.id),
      repo: node.repo,
      title: node.title,
      short: node.short,
    })),
  }
  if (!explain) return model

  const size = (root: ReadyRoot): number => root.issues.length + root.rows.length
  const inCycle = new Set(cycleOf.keys())
  const depth = new Map<string, string[]>()
  /** the longest chain from a node down to a node that waits on nothing, the node last */
  const longest = (id: string): string[] => {
    const known = depth.get(id)
    if (known) return known
    const below = (blockers.get(id) ?? [])
      .filter((next) => !inCycle.has(next))
      .map(longest)
      .sort((a, b) => b.length - a.length)[0]
    const chain = [...(below ?? []), id]
    depth.set(id, chain)
    return chain
  }
  const path = asked
    .filter((node) => blockers.has(node.id) && !inCycle.has(node.id))
    .map((node) => longest(node.id))
    .sort((a, b) => b.length - a.length || byId(a[0] ?? '', b[0] ?? ''))[0]
  const seen = new Set(asked.flatMap((node) => reach(node.id)))
  return {
    ...model,
    roots: [...groups.values()]
      .map((root) => ({ ...root, issues: root.issues.sort(byId), rows: root.rows.sort(byId) }))
      .sort((a, b) => size(b) - size(a) || byId(a.ref, b.ref)),
    cycles: cycles.filter((cycle) => cycle.some((id) => seen.has(id))),
    criticalPath: path ?? [],
  }
}

/** The words of a wait that is no stored gate. */
const WAIT_WORDS: Record<string, string> = {
  date: 'filed date',
  gate: 'gate',
  timer: 'timer',
  external: 'a reviewer outside',
  wall: 'usage limit',
  decision: 'an open Decision',
  review: 'an artifact under review',
  errand: 'an open Errand',
  paused: 'paused',
  blocked: 'stalled: its lead reported it blocked',
  unreported: 'stalled: its lead stopped without a report',
  lead_gone: 'stalled: its lead is gone',
  regressed: 'stalled: it regressed',
}

const GateRow = z.object({
  issue_id: z.string(),
  kind: z.string(),
  ref: z.string(),
  due: z.date().nullable(),
  created_at: z.date(),
})
const ClosedWaitRow = z.object({
  issue_id: z.string(),
  after_issue: z.string(),
  held_at: z.date().nullable(),
  days: z.number().nullable(),
  closed_at: z.date().nullable(),
  outcome: z.string().nullable(),
})
const KeyRow = z.object({ project: z.string(), row_key: z.string(), issue_id: z.string() })
const IssuePlanRow = z.object({ id: z.string(), repo: z.string(), plan: z.string().nullable() })
const PlanOfRow = z.object({ project: z.string(), key: z.string(), plan: z.string() })
const PlanEventRow = z.object({ plan_id: z.string(), kind: z.enum(PLAN_EVENT_KINDS) })
const ProjectRow = z.object({ name: z.string(), repo: z.string() })

export interface ReadyOptions {
  now: Date
  queue?: QueueReasons | null | undefined
  queueOrder?: readonly string[] | null | undefined
  /** the read token: a work repo's words go */
  redact?: boolean
  plan?: string | undefined
  repo?: string | undefined
  product?: string | undefined
  explain?: boolean
  onRoot?: ReadyFacts['onRoot']
  /** the unredacted chain the caller read with the same `now` and `queue`; a redacted read never takes it and reads its own */
  chain?: ChainModel | undefined
  /** a redacted read's chain from one the caller read with the same `now` and `queue`; absent, it is read here */
  redactedChain?: RedactedChain | undefined
  groups: ProjectGroups
  productsFile: unknown
}

export async function readReady(sql: SQL, options: ReadyOptions): Promise<ReadyModel> {
  const { now } = options
  const queue = options.queue ?? null
  const parse = <T extends z.ZodType>(schema: T, rows: unknown): z.output<T>[] =>
    (rows as unknown[]).map((raw) => schema.parse(raw))
  const openProjects = await loadOpenProjects(sql)
  const hidden = (repo: string): boolean => options.redact === true && isWorkRepo(repo, openProjects)
  const [chain, gates, closedWaits, keys, issuePlans, rowPlans, planEvents, projects, states] = await Promise.all([
    (options.redact === true ? options.redactedChain?.(openProjects) : options.chain) ||
      readChain(sql, now, { redact: options.redact === true, queue: queue ?? undefined }),
    sql`SELECT g.issue_id, g.kind, g.ref, g.due, g.created_at FROM factory.planning_gates g
      JOIN factory.issues i ON i.id = g.issue_id AND i.state <> 'closed'
      WHERE g.passed_at IS NULL ORDER BY g.issue_id, g.created_at, g.id`,
    sql`SELECT e.issue_id, e.after_issue, e.held_at, e.days, ${sql.unsafe(PLAN_OUTCOME_SQL)} AS outcome,
        (SELECT max(x.at) FROM factory.issue_events x WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state = 'closed') AS closed_at
      FROM factory.planning_edges e
      JOIN factory.issues d ON d.id = e.issue_id AND d.state <> 'closed'
      JOIN factory.issues i ON i.id = e.after_issue AND i.state = 'closed'
      WHERE e.satisfied_at IS NULL AND e.kind IN ('after', 'needs')
      ORDER BY e.held_at NULLS LAST`,
    sql`SELECT project, row_key, issue_id FROM factory.planning_filed_rows`,
    // an Issue's plan as the planning store reads it: filed into it, or filed from a row of it
    sql`SELECT i.id, i.repo, coalesce(i.plan, f.plan, r.project || '/' || r.plan) AS plan
      FROM factory.issues i
      LEFT JOIN factory.planning_filed_rows f ON f.issue_id = i.id
      LEFT JOIN factory.plan_rows r ON r.project = f.project AND r.key = f.row_key AND r.plan <> ''
      WHERE i.state <> 'closed'`,
    sql`SELECT project, key, plan FROM factory.plan_rows`,
    sql`SELECT DISTINCT ON (plan_id) plan_id, kind FROM factory.plan_events WHERE kind <> 'ranked' ORDER BY plan_id, id DESC`,
    sql`SELECT name, repo FROM factory.planning_projects`,
    sql`SELECT project, state, prio, set_at, set_by, reason, until, paused FROM factory.capacity_queue_states`,
  ])

  const later = await readLater(sql)
  const switches = switchesOf(liveQueueRows(parse(QueueRow, states), now))
  const open = parse(IssuePlanRow, issuePlans)
  // the stored repo, not the node's: the switch of a hidden repo holds for every caller
  const repos = new Map(open.map((row) => [row.id, row.repo]))
  const drained = (node: ChainNode): boolean =>
    switches.queue?.state === 'drain' || switches.projects[repos.get(node.id) ?? node.repo ?? '']?.state === 'drain'
  const plans = new Map<string, string>([
    ...open.flatMap((row) => (row.plan === null ? [] : [[row.id, row.plan] as const])),
    ...parse(PlanOfRow, rowPlans).map(
      (row) => [`row:${row.project}:${row.key}`, `${row.project}/${row.plan}`] as const,
    ),
  ])
  const hiddenPlan = (plan: string): boolean => hidden(plan.slice(0, plan.indexOf('/')))
  const known = parse(ProjectRow, projects).map((row): ProductProject => ({
    ...row,
    work: isWorkRepo(row.name, openProjects),
  }))
  const products = productsOf(options.productsFile, options.groups, known)
  const repoNames = new Map(chain.nodes.map((node) => [node.id, node.repo]))
  const { plan, repo, product } = options
  const inScope = (node: ChainNode): boolean => {
    if (repo !== undefined && node.repo !== repo) return false
    if (product !== undefined && (node.repo === null || products.productOf(node.repo) !== product)) return false
    if (plan === undefined) return true
    // a hidden node's plan, and a work project's, is never matched: the filter would tell its name
    const own = node.repo === REDACTED_REPO ? undefined : plans.get(node.id)
    return own !== undefined && !hiddenPlan(own) && (own === plan || own.slice(own.indexOf('/') + 1) === plan)
  }

  return readyOf(
    {
      now,
      chain,
      queue,
      queueOrder: options.queueOrder ?? [],
      gates: parse(GateRow, gates).map((row) => ({
        issue: row.issue_id,
        kind: row.kind,
        ref: row.ref,
        due: row.due,
        createdAt: row.created_at,
      })),
      closedWaits: parse(ClosedWaitRow, closedWaits).map((row) => ({
        from: row.issue_id,
        to: row.after_issue,
        heldAt: row.held_at,
        days: row.days,
        closedAt: row.closed_at,
        outcome: row.outcome,
      })),
      keys: new Map(
        parse(KeyRow, keys)
          .filter((row) => !hidden(row.project) && repoNames.get(row.issue_id) !== REDACTED_REPO)
          .map((row) => [row.issue_id, row.row_key] as const),
      ),
      stoppedPlans: new Map<string, 'paused' | 'later'>([
        ...parse(PlanEventRow, planEvents).flatMap((row) =>
          STATUS_AFTER[row.kind] === 'paused' ? [[row.plan_id, 'paused'] as const] : [],
        ),
        // later wins over an older pause, as on the slate
        ...[...later.keys()].map((plan) => [plan, 'later'] as const),
      ]),
      plans,
      hiddenPlan,
      drained,
      inScope,
      onRoot: options.onRoot,
    },
    options.explain === true,
  )
}
