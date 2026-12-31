import { NOW_CAN_START, isQueueKind } from '@software-factory/contract'
import type { PlanGraphModel, PlanRoadmapModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import type { PlanLook, PlanStill } from '../domains/threads/news.ts'
import type { QueueReasons } from './flow.ts'
import type { HorizonOptions, SlateOf } from './horizon.ts'
import { readPlanGraph, readPlanGraphShared, readPlanGraphs } from './plan-graph.ts'
import { readPlanRoadmap } from './plan-roadmap.ts'
import { isUnstarted, readReadySince, waitsOf } from './step-waits.ts'

/**
 * Where the plans chats hold stand, as their news reads it: the roadmap's `now` of each, and of a stopped one the rows that
 * stopped it. A plan the roadmap does not carry (paused plans aside: later or closed, a work repo's, or finished
 * long ago) is in no answer. With `held`, each plan being built or waiting also names its step that stands still.
 * Read-only SQL.
 */

type Options = HorizonOptions & {
  slate: SlateOf
  /** asks for the step that stands still, with the queue reasons as read now (null: unread); they change nothing else */
  held?: { queue: QueueReasons | null } | undefined
}

/** How long a step stands before it is news. */
const STILL_MS = 60 * 60_000

/** How many open nodes wait behind `id`, over the unsatisfied `after` and `needs` edges and on through them. */
function behindOf(graph: PlanGraphModel, id: string): number {
  const open = new Set(graph.nodes.flatMap((node) => (node.closed ? [] : [node.id])))
  const seen = new Set([id])
  for (const from of seen)
    for (const edge of graph.edges)
      if (
        edge.from === from &&
        !edge.satisfied &&
        (edge.kind === 'after' || edge.kind === 'needs') &&
        open.has(edge.to)
      )
        seen.add(edge.to)
  return seen.size - 1
}

/**
 * The step of one plan that has stood still for an hour with the most behind it (of two, the longer still): one the host, an
 * account or the pace of starts keeps in the queue, or one that waits held on itself. One with nothing behind it is none.
 */
function stillOf(
  graph: PlanGraphModel,
  queue: QueueReasons | null,
  readySince: ReadonlyMap<string, Date>,
  now: Date,
): PlanStill | null {
  const found = graph.nodes.flatMap((node): PlanStill[] => {
    if (node.closed) return []
    const wait = waitsOf(node, queue, readySince)
    const queued = node.state === 'queued' && wait.kind !== null && isQueueKind(wait.kind) && NOW_CAN_START[wait.kind]
    const held = node.state === 'waiting' && node.root?.class === 'held' && node.root.ref === node.id
    if (!(queued || held) || wait.since === null || now.getTime() - wait.since.getTime() < STILL_MS) return []
    const behind = behindOf(graph, node.id)
    if (behind === 0) return []
    // the reason of a held Issue can name the day itself: the message says it once
    const words = wait.waits.replace(/(, since .+?), since \d{4}-\d{2}-\d{2}$/, '$1')
    return [{ id: node.id, key: node.key, title: node.title, words, since: wait.since, behind }]
  })
  const [most] = found.sort((a, b) => b.behind - a.behind || a.since.getTime() - b.since.getTime())
  return most ?? null
}

const lookOf = (entry: PlanRoadmapModel['entries'][number]): PlanLook => ({
  ref: entry.plan,
  name: entry.name,
  state:
    entry.now.state === 'over'
      ? 'over'
      : entry.now.state === 'waiting' && entry.now.holder === 'stopped'
        ? 'stopped'
        : 'other',
  holds: entry.now.state === 'building' || (entry.now.state === 'waiting' && entry.now.holder !== 'date'),
  until: entry.now.until === null ? null : new Date(entry.now.until),
  since: entry.now.since === null ? null : new Date(entry.now.since),
  rows: [],
  card: null,
  still: null,
})

export async function readPlanNews(sql: SQL, refs: readonly string[], options: Options): Promise<PlanLook[]> {
  if (refs.length === 0) return []
  const graphOptions = {
    now: options.now,
    queue: options.queue,
    productsFile: options.productsFile,
    seatTable: options.seatTable,
    groups: { order: [], of: () => 'Other' },
    redact: true,
  }
  const shared = await readPlanGraphShared(sql, graphOptions)
  const model = await readPlanRoadmap(sql, { ...options, only: new Set(refs), shared })
  const open: PlanLook[] = []
  for (const entry of model.entries) {
    const look = lookOf(entry)
    if (look.state !== 'stopped') open.push(look)
    else {
      const graph = await readPlanGraph(sql, { ...graphOptions, id: entry.plan, shared })
      const stopped = (graph?.nodes ?? []).flatMap((node) =>
        !node.closed && (node.root?.class === 'held' || node.root?.class === 'stranded')
          ? [
              {
                own: node.root.ref === node.id || node.root.ref.startsWith('cycle:'),
                row: { key: node.key, title: node.title, why: node.root.why },
              },
            ]
          : [],
      )
      // a row that only waits behind a stopped one did not stop the plan (rows that wait on each other did); with the root outside the plan they are all there is
      const roots = stopped.filter((one) => one.own)
      open.push({ ...look, rows: (roots.length > 0 ? roots : stopped).map((one) => one.row) })
    }
  }
  const over = model.recent.map((done): PlanLook => ({
    ref: done.plan,
    name: done.name,
    state: 'over',
    holds: false,
    until: null,
    since: new Date(done.at),
    rows: [],
    card: done.card,
    still: null,
  }))
  if (options.held) {
    const moving = new Set(
      model.entries.flatMap((entry) =>
        entry.now.state === 'building' || entry.now.state === 'waiting' ? [entry.plan] : [],
      ),
    )
    const asked = open.filter((look) => look.state === 'other' && moving.has(look.ref))
    const graphs = await readPlanGraphs(
      sql,
      { ...graphOptions, shared },
      asked.map((look) => look.ref),
    )
    const unstarted = [...graphs.values()].flatMap((graph) => graph?.nodes.filter(isUnstarted) ?? [])
    const readySince = await readReadySince(
      sql,
      unstarted.map((node) => node.id),
    )
    for (const look of asked) {
      const graph = graphs.get(look.ref)
      if (graph) look.still = stillOf(graph, options.held.queue, readySince, options.now)
    }
  }
  return [...open, ...over]
}
