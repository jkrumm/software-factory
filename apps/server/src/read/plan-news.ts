import type { PlanRoadmapModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import type { PlanLook } from '../domains/threads/news.ts'
import type { HorizonOptions, SlateOf } from './horizon.ts'
import { readPlanGraph, readPlanGraphShared } from './plan-graph.ts'
import { readPlanRoadmap } from './plan-roadmap.ts'

/**
 * Where the plans chats hold stand, as their news reads it: the roadmap's `now` of each, and of a stopped one the rows that
 * stopped it. A plan the roadmap does not carry (paused plans aside: later, shelved or closed, a work repo's, or finished
 * long ago) is in no answer. Read-only SQL.
 */

type Options = HorizonOptions & { slate: SlateOf }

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
  }))
  return [...open, ...over]
}
