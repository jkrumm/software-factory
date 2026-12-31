import {
  notBeforeMs,
  PLAN_CARD_DOCUMENTS,
  PLAN_GATE_KINDS,
  PLAN_ROADMAP_DAYS,
  PLAN_SHIPPED_OUTCOMES,
  type PlanStepKind,
  type PlanGateKind,
  type PlanClosingCard,
  type PlanGraphModel,
  type PlanGraphNode,
  type PlanRoadmapDone,
  type PlanRoadmapEntry,
  type PlanRoadmapInitiative,
  type PlanRoadmapMark,
  type PlanRoadmapMeasure,
  type PlanRoadmapModel,
  type PlanRoadmapPhase,
  type PlanRoadmapState,
  hasAgent,
  pulseStateOf,
  type PlanHolder,
  type PlanNow,
  holdKindOf,
  chunkOfKey,
  doneCount,
} from '@software-factory/contract'
import { Gate } from '@software-factory/contract/plan-folder'
import { DEFAULT_LEADS } from '@software-factory/contract/project'
import type { SQL } from 'bun'
import * as z from 'zod'
import { type PlanEndFacts, planEndOf, planNextOf } from '../kernel/plan-end.ts'
import { dayOf as dayWords, planOver, planStateOf, type PlanStateRow } from '../kernel/plan-state.ts'
import type { PlanStatus } from '../kernel/plan-status.ts'
import type { QueueReasons } from './flow.ts'
import { placesInForce } from '../kernel/places.ts'
import { projectOf } from '../kernel/project-of.ts'
import { requestPart } from '../kernel/telemetry.ts'
import { type HorizonOptions, readPlans, readSlate, type SlateOf } from './horizon.ts'
import {
  type InitiativeFacts,
  type LaterPlanFacts,
  projectOfRef,
  laterOf,
  readInitiatives,
  readLaterPlans,
} from './later-plans.ts'
import { readPlanClosing } from './plan-closing.ts'
import type { KeptPicture } from './ship-shown.ts'
import { type GroupMember, groupOf, inStepOrder, readGroupCounts } from './plan-group.ts'
import { readPlanDocuments } from './plan-documents.ts'
import {
  type ChainRead,
  type PlanGraphShared,
  readChainRead,
  readPlanGraphShared,
  readPlanGraphs,
} from './plan-graph.ts'
import { readPlanRows } from './plan-rows.ts'
import { productOfAbout } from './products.ts'
import { loadProjects } from './project-page.ts'
import { readDrains } from './roadmap.ts'
import { readAgentPausedPlans } from './set-by-you.ts'
import { shortNameOf, storedPlanName } from './short-name.ts'

export { shortNameOf }

/**
 * The roadmap by plan (`read plan-roadmap`): each plan with an open row, read off the live chain (`readPlanGraphs`): what it
 * builds and its phase (the later plans and the initiatives beside them), its rows by where they stand, its chunks, the rows it closed per day, the days of its critical path and the gates and dates ahead.
 * `planRoadmapOf` is pure over facts; `readPlanRoadmap` reads them. A work repo is on none of it.
 */

const DAY_MS = 86_400_000
/** the drains' key of the whole queue (`WHOLE_QUEUE` of the capacity domain) */
const WHOLE_QUEUE = ''
const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

/** One gate that holds a row, with what it names and when it ends. */
export interface GateFact {
  kind: PlanGateKind
  /** the owner's question, the release, the pull request or the date as written */
  ref: string | null
  /** a date gate's date; an owner gate's default date */
  at: Date | null
  /** an owner gate's default answer */
  default: string | null
}

export interface PlanRoadmapFacts {
  /** `<project>/<plan>` */
  plan: string
  product: string
  title: string
  name: string
  /** the projects it builds, work projects left out */
  about: readonly string[]
  unknownAbout: readonly string[]
  outcome: string | null
  /** the plan.md `not_looked_at` */
  notLookedAt?: string | null
  /** why each queued Issue stays queued; absent: none was read */
  queue?: QueueReasons | null | undefined
  /** the lead places of each project, by its name */
  places?: ReadonlyMap<string, number>
  /** the project a node's repo text belongs to; required, so the reader cannot leave a path uncapped */
  projectName: (repo: string) => string
  /** every project it builds, or the whole queue, is drained */
  drained: boolean
  /** the read rows by key: the figure the row names, null when only its template says it reads */
  measures: ReadonlyMap<string, string | null>
  status: Exclude<PlanStatus, 'closed' | 'later'>
  /** paused by a chat's agent on its own */
  agentPause?: boolean
  graph: PlanGraphModel
  /** when each closed Issue closed, the plan's and those its rows wait for */
  closedAt: ReadonlyMap<string, Date>
  /** when each of those Issues was filed */
  filedAt?: ReadonlyMap<string, Date>
  /** until when a lead's timer or a pause holds an Issue */
  timers?: ReadonlyMap<string, Date>
  /** the open gates of each node */
  gates: ReadonlyMap<string, readonly GateFact[]>
}

type Standing = 'done' | 'inWork' | 'ready' | 'waiting' | 'held' | 'stopped'

/** Where a node stands; `stopped` is a row whose Issue closed without shipping: it holds nothing and is not counted. */
function standingOf(node: PlanGraphNode): Standing {
  if (node.closed) return node.outcome === null || SHIPPED.has(node.outcome) ? 'done' : 'stopped'
  if (node.root?.class === 'held' || node.root?.class === 'stranded') return 'held'
  if (node.issue !== null && hasAgent(pulseStateOf({ state: node.state, queueKind: null }))) return 'inWork'
  if (node.root === null) return node.state === 'waiting' ? 'waiting' : 'ready'
  return 'waiting'
}

const dayOf = (at: Date): string => at.toISOString().slice(0, 10)

const byDate = (a: PlanRoadmapMark, b: PlanRoadmapMark): number =>
  (a.at === null ? Infinity : Date.parse(a.at)) - (b.at === null ? Infinity : Date.parse(b.at)) ||
  (a.row ?? '').localeCompare(b.row ?? '', 'en')

/** The days of closes, today last. */
function closesOf(now: Date, closed: readonly Date[]): PlanRoadmapEntry['closed'] {
  const days = Array.from({ length: PLAN_ROADMAP_DAYS }, (_, back) =>
    dayOf(new Date(now.getTime() - (PLAN_ROADMAP_DAYS - 1 - back) * DAY_MS)),
  )
  return days.map((day) => ({ day, rows: closed.filter((at) => dayOf(at) === day).length }))
}

/**
 * Whether nothing but capacity keeps a free step: a row, or a queued Issue `pulseStateOf` calls ready (the host, an
 * account or the pace of starts holds it), the rule Work and every page read.
 */
const canStart = (node: PlanGraphNode, queue: QueueReasons | null | undefined): boolean => {
  if (node.state !== 'queued') return node.state === 'row'
  // unread queue reasons say nothing about what holds it: never "can start"
  if (!queue) return false
  return pulseStateOf({ state: 'queued', queueKind: holdKindOf(queue.get(node.id)) }) === 'ready'
}

function stepKindOf(node: PlanGraphNode, standing: Standing, queue: QueueReasons | null | undefined): PlanStepKind {
  if (standing === 'done') return 'shipped'
  if (standing === 'inWork') return 'at_work'
  // what waits behind a held row is not stuck itself
  if (standing === 'held' && node.root?.class === 'held' && node.root.ref === node.id) return 'stuck'
  const free = node.root === null ? node.state !== 'waiting' : node.root.class === 'work' && node.root.ref === node.id
  return free && canStart(node, queue) ? 'can_start' : 'cannot_yet'
}

/**
 * The most open steps that stand at one depth of the open waits between them, at most the lead places of the projects
 * they build in. A step in work stands at the start.
 */
function atOnceOf(facts: PlanRoadmapFacts, build: readonly { node: PlanGraphNode; standing: Standing }[]): number {
  const open = new Map(build.filter((one) => one.standing !== 'done').map((one) => [one.node.id, one]))
  const ups = new Map<string, string[]>()
  for (const edge of facts.graph.edges) {
    if (edge.satisfied || (edge.kind !== 'after' && edge.kind !== 'needs')) continue
    if (open.has(edge.from) && open.has(edge.to)) ups.set(edge.to, [...(ups.get(edge.to) ?? []), edge.from])
  }
  const depths = new Map<string, number>()
  const depthOf = (id: string): number => {
    const known = depths.get(id)
    if (known !== undefined) return known
    depths.set(id, 0)
    const depth =
      open.get(id)?.standing === 'inWork' ? 0 : Math.max(0, ...(ups.get(id) ?? []).map((up) => depthOf(up) + 1))
    depths.set(id, depth)
    return depth
  }
  const layers = Map.groupBy(open.values(), (one) => depthOf(one.node.id))
  return Math.max(
    0,
    ...[...layers.values()].map((layer) =>
      [...Map.groupBy(layer, (one) => facts.projectName(one.node.repo))].reduce(
        (sum, [repo, same]) => sum + Math.min(same.length, facts.places?.get(repo) ?? same.length),
        0,
      ),
    ),
  )
}

/** A plan's build and read rows: its phase and what is left to read. */
function progressOf(
  facts: PlanRoadmapFacts,
  counted: readonly { node: PlanGraphNode; standing: Standing }[],
  marks: readonly PlanRoadmapMark[],
): Pick<PlanRoadmapEntry, 'phase' | 'paused' | 'built' | 'buildTotal' | 'steps' | 'atOnce' | 'proofDate' | 'measures'> {
  const reads = (node: PlanGraphNode): boolean => node.key !== null && facts.measures.has(node.key)
  const build = counted.filter(({ node }) => !reads(node))
  const built = build.filter((one) => one.standing === 'done').length
  // the marks are sorted by date, so the last dated one of a row is its latest
  const dateOfRow = new Map(
    marks.flatMap((mark) => (mark.kind === 'date' && mark.row && mark.at ? [[mark.row, mark.at] as const] : [])),
  )
  const measures: PlanRoadmapMeasure[] = counted.flatMap(({ node, standing }) =>
    standing === 'done' || node.key === null || !reads(node)
      ? []
      : [{ row: node.key, figure: facts.measures.get(node.key) ?? node.title, at: dateOfRow.get(node.key) ?? null }],
  )
  let phase: PlanRoadmapPhase = 'building'
  if (facts.status !== 'active' || facts.drained) phase = 'paused'
  else if (built === build.length) phase = 'proving'
  const dates = measures.flatMap((measure) => (measure.at ? [Date.parse(measure.at)] : []))
  const proofDate = phase === 'proving' && dates.length > 0 ? new Date(Math.max(...dates)).toISOString() : null
  const steps = inStepOrder(
    build.map(({ node, standing }) => ({
      key: node.key,
      issue: node.issue,
      title: node.title,
      short: node.short,
      kind: stepKindOf(node, standing, facts.queue),
    })),
  )
  return {
    phase,
    paused: facts.status === 'paused',
    built,
    buildTotal: build.length,
    steps,
    atOnce: atOnceOf(facts, build),
    proofDate,
    measures,
  }
}

/** What the root of a wait says about who ends it. */
const GATE_HOLDERS: Record<string, PlanHolder> = {
  owner: 'you',
  release: 'release',
  pr: 'pull_request',
  external: 'pull_request',
  date: 'date',
  timer: 'date',
  wall: 'date',
}

/** One counted row as `planStateOf` reads it: `waits` are the open waits by the node that waits. */
function stateRowOf(
  { node, standing }: { node: PlanGraphNode; standing: Standing },
  input: {
    measurement: boolean
    members: ReadonlySet<string>
    waits: ReadonlyMap<string, PlanGraphModel['edges']>
    date: Date | null
    closedAt: Date | null
  },
): PlanStateRow {
  const { measurement, members, waits, date, closedAt } = input
  const { root } = node
  const open = standing !== 'done'
  const ahead = waits.get(node.id) ?? []
  // an owner gate asks him only where nothing stands ahead of it
  const asks = (id: string): boolean => (waits.get(id) ?? []).length === 0
  const outside = root !== null && !root.ref.startsWith('cycle:') && !members.has(root.ref)
  // a root of work that is the node itself is a row to be filed or an Issue the queue takes next
  const underway =
    standing === 'inWork' || standing === 'ready' || (root?.class === 'work' && root.ref === node.id && asks(node.id))
  const holderOf = (): PlanHolder | null => {
    if (node.gates.includes('owner') && asks(node.id)) return 'you'
    if (root?.class === 'owner' && asks(root.ref)) return 'you'
    if (root?.class === 'held' || root?.class === 'stranded') return 'stopped'
    if (outside || ahead.some((edge) => !members.has(edge.from))) return 'plan'
    // an owner gate behind a wait is not the holder: the row it waits for names it
    const kind = root?.class === 'gate' ? (root.gate?.kind ?? node.gates.find((gate) => gate !== 'owner')) : undefined
    return kind ? (GATE_HOLDERS[kind] ?? null) : null
  }
  const stopped = root?.class === 'held' || root?.class === 'stranded'
  return {
    open,
    measurement,
    underway: open && underway,
    holder: open && !underway ? holderOf() : null,
    why: stopped ? root.why : null,
    since: root?.since ? new Date(root.since) : null,
    date,
    closedAt,
  }
}

/** What stops anyone from saying when the plan ends; null: an end can be said. */
function unknownEndOf(paused: boolean, held: number, marks: readonly PlanRoadmapMark[]): string | null {
  if (paused) return 'Paused'
  if (held > 0) return 'A step is stopped'
  const undated = new Set(marks.flatMap((mark) => (mark.at === null && mark.days === null ? [mark.kind] : [])))
  if (undated.has('owner')) return 'A step waits for your answer'
  if (undated.has('release')) return 'A step waits for a release'
  return undated.has('pr') ? 'A step waits for a pull request' : null
}

/** Every open node of the graph as the end reads it, and the build steps the pace is of. */
function endStepsOf(
  facts: PlanRoadmapFacts,
  now: Date,
  waits: ReadonlyMap<string, PlanGraphModel['edges']>,
  dated: (id: string) => boolean,
): Pick<PlanEndFacts, 'open' | 'paced'> {
  const { graph, closedAt, gates } = facts
  const open = graph.nodes.filter((node) => !node.closed)
  const steps = open.map((node): PlanEndFacts['open'][number] => {
    const ups = waits.get(node.id) ?? []
    const notBefore = [
      ...(gates.get(node.id) ?? []).flatMap((gate) => (gate.at ? [gate.at.getTime()] : [])),
      facts.timers?.get(node.id)?.getTime() ?? 0,
      ...ups.flatMap((edge) => {
        const at = closedAt.get(edge.from)
        return edge.days !== null && at ? [at.getTime() + edge.days * DAY_MS] : []
      }),
    ].filter((at) => at > now.getTime())
    return {
      id: node.id,
      // what is in its Watch has shipped: nothing of its work is left
      minutes: node.state === 'watching' ? 0 : node.minutes,
      notBefore: notBefore.length > 0 ? Math.max(...notBefore) : null,
      after: ups.map((edge) => ({ id: edge.from, days: closedAt.has(edge.from) ? 0 : (edge.days ?? 0) })),
    }
  })
  const paced = open.filter(
    (node) =>
      node.state !== 'watching' &&
      standingOf(node) !== 'stopped' &&
      !(node.key !== null && facts.measures.has(node.key)) &&
      !dated(node.id),
  )
  return { open: steps, paced: new Set(paced.map((node) => node.id)) }
}

/** The pace the plan has shipped its build steps at; null: none yet. */
function shippedOf(
  facts: PlanRoadmapFacts,
  counted: readonly { node: PlanGraphNode; standing: Standing }[],
): PlanEndFacts['shipped'] {
  const done = counted.filter(
    ({ node, standing }) => standing === 'done' && !(node.key !== null && facts.measures.has(node.key)),
  )
  const filed = done.flatMap(({ node }) => facts.filedAt?.get(node.id)?.getTime() ?? [])
  const closed = done.flatMap(({ node }) => facts.closedAt.get(node.id)?.getTime() ?? [])
  if (filed.length === 0 || closed.length === 0) return null
  return { steps: closed.length, since: Math.min(...filed), until: Math.max(...closed) }
}

/** Why nothing of a plan moves, in the line of what comes next. */
function waitsWords({ holder, until }: PlanNow, now: Date): string | null {
  switch (holder) {
    case 'you':
      return 'Waits for your answer'
    case 'release':
      return 'Waits for a release'
    case 'pull_request':
      return 'Waits for a pull request'
    case 'plan':
      return 'Waits for work outside this plan'
    case 'date':
      return until ? `Waits until ${dayWords(new Date(until), now)}` : 'Waits for a date'
    default:
      return null
  }
}

/** The entry of a plan; null when it has no open row. */
function entryOf(
  facts: PlanRoadmapFacts,
  now: Date,
): Omit<PlanRoadmapEntry, 'initiative' | 'documents' | 'documentCount'> | null {
  const { graph, closedAt, gates } = facts
  const legacy = facts.plan.endsWith('/plan.yaml')
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const counted = graph.nodes
    .filter((node) => legacy || node.key !== null)
    .map((node) => ({ node, standing: standingOf(node) }))
    .filter((one) => one.standing !== 'stopped')
  const open = counted.filter((one) => one.standing !== 'done')
  if (open.length === 0) return null

  // the waits that still hold, by the node that waits
  const waits = new Map<string, PlanGraphModel['edges']>()
  for (const edge of graph.edges) {
    if (edge.satisfied || (edge.kind !== 'after' && edge.kind !== 'needs')) continue
    waits.set(edge.to, [...(waits.get(edge.to) ?? []), edge])
  }

  const seenOnYou = new Set<string>()
  const onYou = (id: string): boolean => {
    const node = byId.get(id)
    if (!node || node.closed || seenOnYou.has(id)) return false
    seenOnYou.add(id)
    const ahead = waits.get(id) ?? []
    // an owner gate asks him only where nothing stands ahead of it: behind a date or a row of work it waits its turn,
    // and the owner's list (`read needs`) has nothing for him yet
    if (node.gates.includes('owner') && ahead.length === 0) return true
    return ahead.some((edge) => onYou(edge.from))
  }
  // a dated read waits on a date alone: its own, or a days wait after a closed blocker, or only on dated reads
  const datedMemo = new Map<string, boolean>()
  const dated = (id: string): boolean => {
    const known = datedMemo.get(id)
    if (known !== undefined) return known
    datedMemo.set(id, false)
    const node = byId.get(id)
    if (!node || node.closed || standingOf(node) === 'inWork' || !node.gates.every((gate) => gate === 'date'))
      return false
    const ups = waits.get(id) ?? []
    const only = ups.every((edge) => {
      const blocker = byId.get(edge.from)
      if (!blocker) return false
      return blocker.closed ? edge.days !== null && !edge.held : dated(edge.from)
    })
    // a timer still ahead is a date like any other
    const timed = (facts.timers?.get(id)?.getTime() ?? 0) > now.getTime()
    const result = (timed || node.gates.includes('date') || ups.length > 0) && only
    datedMemo.set(id, result)
    return result
  }

  const marks: PlanRoadmapMark[] = open.flatMap(({ node }) => {
    const facts = gates.get(node.id) ?? []
    const own = facts.map((gate): PlanRoadmapMark => ({
      kind: gate.kind,
      row: node.key,
      title: node.title,
      short: node.short,
      at: gate.at?.toISOString() ?? null,
      days: null,
      ref: gate.ref,
      default: gate.default,
    }))
    const checkpoint =
      node.gates.includes('owner') && !facts.some((gate) => gate.kind === 'owner')
        ? [
            {
              kind: 'owner' as const,
              row: node.key,
              title: node.title,
              short: node.short,
              at: null,
              days: null,
              ref: null,
              default: null,
            },
          ]
        : []
    const waited = (waits.get(node.id) ?? []).flatMap((edge): PlanRoadmapMark[] => {
      if (edge.days === null) return []
      const closed = closedAt.get(edge.from)
      const base = {
        kind: 'date' as const,
        row: node.key,
        title: node.title,
        short: node.short,
        ref: null,
        default: null,
      }
      if (closed) return [{ ...base, at: new Date(closed.getTime() + edge.days * DAY_MS).toISOString(), days: null }]
      return [{ ...base, at: null, days: edge.days }]
    })
    return [...own, ...checkpoint, ...waited]
  })
  marks.sort(byDate)

  const classes = { done: 0, inWork: 0, ready: 0, waiting: 0, held: 0 }
  for (const { standing } of counted) if (standing !== 'stopped') classes[standing]++
  const waitingRows = classes.ready + classes.waiting

  // the chunks: a plan.md name for a group of segments, else the segment itself
  const chunks = new Map<string, { name: string; done: number; total: number }>()
  for (const { node, standing } of [...counted].sort((a, b) =>
    (a.node.key ?? '').localeCompare(b.node.key ?? '', 'en'),
  )) {
    if (node.key === null) continue
    const name = chunkOfKey(graph.chunks, node.key)
    const chunk = chunks.get(name) ?? { name, done: 0, total: 0 }
    chunk.total++
    if (standing === 'done') chunk.done++
    chunks.set(name, chunk)
  }

  const closed = counted.flatMap(({ node, standing }) => {
    const at = standing === 'done' ? closedAt.get(node.id) : undefined
    return at ? [at] : []
  })

  let state: PlanRoadmapState
  if (facts.status !== 'active') state = 'paused'
  else if (classes.inWork > 0) state = 'building'
  else if (classes.ready > 0 || open.some(({ node }) => node.root?.class === 'work')) state = 'next'
  else if (open.some(({ node }) => onYou(node.id))) state = 'waits_on_you'
  else if (open.some(({ node }) => dated(node.id))) state = 'waiting_for_date'
  else state = 'runs_dry'

  // what holds it while nothing of it is being built: rows in their Watch, dated reads, or a row of another plan
  const watching = open.filter(({ node }) => node.state === 'watching').length
  const building = classes.inWork - watching
  const allDated = open.every(({ node }) => dated(node.id))
  const behindAnother = open.some(({ node }) => (waits.get(node.id) ?? []).some((edge) => !byId.has(edge.from)))
  let pending: PlanRoadmapEntry['pending'] = null
  if (state !== 'paused' && state !== 'waits_on_you' && state !== 'next' && building === 0 && classes.ready === 0) {
    if (watching > 0) pending = 'watch'
    else if (allDated) pending = 'date'
    else if (behindAnother) pending = 'programme'
  }
  const members = new Set(counted.map(({ node }) => node.id))
  // the marks are sorted by date: the first dated one of a row is its next date, the last its latest
  const datesOf = (key: string | null): Date[] =>
    marks.flatMap((mark) => (mark.row === key && mark.at ? [new Date(mark.at)] : []))
  const stateRows = counted.map((one) => {
    const measurement = one.node.key !== null && facts.measures.has(one.node.key)
    const dates = one.node.key === null ? [] : datesOf(one.node.key)
    return stateRowOf(one, {
      measurement,
      members,
      waits,
      date: (measurement ? dates.at(-1) : dates[0]) ?? null,
      closedAt: closedAt.get(one.node.id) ?? null,
    })
  })
  const parked = facts.status === 'active' ? null : { kind: facts.status, agent: facts.agentPause === true }
  const standing = planStateOf({ now, parked, rows: stateRows })
  const progress = progressOf(facts, counted, marks)
  const paused = facts.status !== 'active' || facts.drained
  const endFacts = {
    now,
    ...endStepsOf(facts, now, waits, dated),
    shipped: shippedOf(facts, counted),
    atOnce: progress.atOnce,
  }
  const { end, decides } = planEndOf({ ...endFacts, unknown: unknownEndOf(paused, classes.held, marks) })
  // a paused plan holds each step, so "a step is stopped" says nothing about what a start would meet
  const unbegun = facts.status !== 'active' && !facts.drained && progress.built === 0 && classes.inWork === 0
  const ifStarted = unbegun ? planEndOf({ ...endFacts, unknown: unknownEndOf(false, 0, marks) }).end : null
  const decided = new Set(graph.nodes.flatMap((node) => (decides.has(node.id) ? [node.issue ?? node.key] : [])))
  const reads = progress.measures.flatMap((measure) => (measure.at ? [Date.parse(measure.at)] : []))

  return {
    now: standing,
    end,
    ...(ifStarted ? { ifStarted } : {}),
    next: planNextOf({
      now,
      steps: progress.steps.map((step) => step.kind),
      paused,
      waits: waitsWords(standing, now),
      read: reads.length > 0 ? new Date(Math.min(...reads)) : null,
    }),
    plan: facts.plan,
    product: facts.product,
    title: facts.title,
    name: facts.name,
    about: [...facts.about],
    unknownAbout: [...facts.unknownAbout],
    outcome: facts.outcome,
    ...progress,
    steps: progress.steps.map((step) => (decided.has(step.issue ?? step.key) ? { ...step, decides: true } : step)),
    ...(facts.notLookedAt ? { notLookedAt: facts.notLookedAt } : {}),
    state,
    rows: {
      done: classes.done,
      inWork: classes.inWork,
      waiting: waitingRows,
      held: classes.held,
      total: classes.done + classes.inWork + waitingRows + classes.held,
    },
    chunks: [...chunks.values()],
    closed: closesOf(now, closed),
    pending,
    marks,
  }
}

/** The name of the project a stored repo text belongs to; a text of no project stands for itself. */
export const projectNameOf =
  (projects: readonly { name: string; repo: string }[]) =>
  (repo: string): string =>
    projectOf(projects, repo)?.name ?? repo

const PlacesRow = z.object({ project: z.string(), places: z.coerce.number() })

/**
 * The leads admission takes in each project at once: `placesInForce`, else `leads:`.
 */
export async function readLeadPlaces(
  sql: SQL,
  projects: Awaited<ReturnType<typeof loadProjects>>,
  now: Date,
): Promise<Map<string, number>> {
  const [counted, ruled] = (await Promise.all([
    sql`SELECT project, places FROM factory.repo_places`,
    sql`SELECT project, places FROM factory.queue_places WHERE until > ${now}`,
  ])) as [unknown[], unknown[]]
  const byProject = (rows: unknown[]) =>
    new Map(rows.map((raw) => PlacesRow.parse(raw)).map((row) => [row.project, row.places]))
  const counts = byProject(counted)
  const overrides = byProject(ruled)
  return new Map(
    projects.map(({ name, stored }) => {
      const leads = stored.leads || DEFAULT_LEADS
      const count = counts.get(name)
      const places = placesInForce(
        { ship: stored.ship, leads },
        count === undefined ? undefined : { count },
        overrides.get(name),
      )
      return [name, places ?? leads]
    }),
  )
}

/** The rows not filed yet of the active plans, by the project each builds; a paused or drained plan adds none. */
export function plannedOf(plans: readonly PlanRoadmapFacts[]): PlanRoadmapModel['planned'] {
  const rows = new Map<string, number>()
  for (const facts of plans) {
    if (facts.status !== 'active' || facts.drained) continue
    for (const node of facts.graph.nodes)
      if (!node.closed && node.issue === null && node.key !== null) rows.set(node.repo, (rows.get(node.repo) ?? 0) + 1)
  }
  return [...rows]
    .map(([project, count]) => ({ project, rows: count }))
    .sort((a, b) => a.project.localeCompare(b.project))
}

/** A plan that is neither later nor an entry, as an initiative names it. */
export type OutsidePlan = Pick<PlanRoadmapInitiative['plans'][number], 'name' | 'phase'>

/** The roadmap of the plans given, in their order: an entry for each with an open row. */
export function planRoadmapOf(input: {
  now: Date
  plans: readonly PlanRoadmapFacts[]
  /** the plans that finished lately, the latest first */
  recent: readonly Omit<PlanRoadmapDone, 'initiative'>[]
  later?: readonly LaterPlanFacts[]
  /** by id; a work project's and its plans are already left out */
  initiatives?: readonly InitiativeFacts[]
  /** the stored plans that are neither later nor an entry, by `<project>/<plan>` */
  outside?: ReadonlyMap<string, OutsidePlan>
  /** the rows, closes and cards of the plans of a group, by `<project>/<plan>` */
  members?: ReadonlyMap<string, GroupMember>
}): PlanRoadmapModel {
  const { initiatives = [], outside = new Map<string, OutsidePlan>(), members = new Map<string, GroupMember>() } = input
  const later = laterOf(input.later ?? [], initiatives)
  const initiativeOf = (plan: string): string | null => initiatives.find((one) => one.plans.includes(plan))?.id ?? null
  const entries = input.plans.flatMap((facts) => {
    const entry = entryOf(facts, input.now)
    return entry ? [{ ...entry, initiative: initiativeOf(facts.plan), documents: [], documentCount: 0 }] : []
  })
  const planned = (ref: string): { plan: string; name: string; phase: PlanRoadmapPhase } => {
    const waiting = later.find((plan) => plan.plan === ref)
    if (waiting) return { plan: ref, name: waiting.name, phase: 'later' }
    const entry = entries.find((one) => one.plan === ref)
    if (entry) return { plan: ref, name: entry.name, phase: entry.phase }
    // a ref no stored plan has is still to be written
    const { name, phase } = outside.get(ref) ?? { name: ref.slice(ref.indexOf('/') + 1), phase: 'later' as const }
    return { plan: ref, name, phase }
  }
  return {
    at: input.now.toISOString(),
    doneRecently: input.recent.length,
    recent: input.recent.map((done) => ({ ...done, initiative: initiativeOf(done.plan) })),
    planned: plannedOf(input.plans),
    entries,
    later,
    initiatives: initiatives.map((one) =>
      groupOf(one, {
        plans: one.plans.map(planned),
        entries: new Map(entries.map((entry) => [entry.plan, entry])),
        members,
      }),
    ),
    folded: { count: 0, items: [], next: null, plans: [] },
  }
}

const PlanRow = z.object({
  id: z.string(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  about: z.array(z.string()).nullable().catch(null),
  outcome: z.string().nullable(),
  not_looked_at: z.string().nullable().catch(null),
})
/** What a stored row file says about reading a build: the two fields `isReadRow` judges. */
const MeasureHead = z.object({ measures: z.string().optional(), template: z.string().optional() })
const GateRow = z.object({
  issue_id: z.string(),
  kind: z.string(),
  ref: z.string(),
  default_answer: z.string().nullable(),
  due: z.date().nullable(),
})
/** The stored gate kind when the contract lists it; a kind it does not list is left out of the roadmap, never a failure of it. */
const gateKindOf = (kind: string): PlanGateKind | null => PLAN_GATE_KINDS.find((known) => known === kind) ?? null
const TimerRow = z.object({ issue_id: z.string(), until: z.string() })
const CloseRow = z.object({ issue_id: z.string(), at: z.date() })

const dateOf = (value: string): Date | null => {
  const at = notBeforeMs(value)
  return Number.isNaN(at) ? null : new Date(at)
}

/** The read rows of a project's row files, with the figure each names. */
function measuresOf(rows: readonly { key: string; head: unknown }[]): PlanRoadmapFacts['measures'] {
  return new Map(
    rows.flatMap(({ key, head }): [string, string | null][] => {
      const parsed = MeasureHead.safeParse(head)
      if (!parsed.success) return []
      const { measures, template } = parsed.data
      if (measures) return [[key, measures]]
      return template?.split('@')[0] === 'read' ? [[key, null]] : []
    }),
  )
}

/** What a stored row file writes about its gates, as a gate fact. */
function writtenGates(head: unknown): GateFact[] {
  const gates = z.array(Gate).safeParse((head as { gates?: unknown } | null)?.gates ?? [])
  if (!gates.success) return []
  return gates.data.map((gate): GateFact => {
    if ('date' in gate) return { kind: 'date', ref: gate.date, at: dateOf(gate.date), default: null }
    if ('release' in gate) return { kind: 'release', ref: gate.release, at: null, default: null }
    if ('pr' in gate) return { kind: 'pr', ref: gate.pr, at: null, default: null }
    return { kind: 'owner', ref: gate.owner, at: gate.by ? dateOf(gate.by) : null, default: gate.default ?? null }
  })
}

const DoneRow = z.object({ issue_id: z.string(), at: z.date(), outcome: z.string().nullable() })

/** A quiet plan whose last row closed within the window: when that was, and how many of its Issues shipped. */
interface Finished {
  plan: string
  at: Date
  shipped: number
}

/**
 * The quiet plans (active, no open row) whose last row closed within the window, the latest first: the one record of when
 * a plan finished is its Issues' close events. Which plan an Issue belongs to is the horizon's own resolution (`issues`).
 */
async function readFinished(
  sql: SQL,
  now: Date,
  input: {
    quiet: readonly string[]
    issues: readonly { id: string; plan: string }[]
    dating: ReadonlySet<string>
    /** how long ago the last row may have closed; null: ever */
    days: number | null
  },
): Promise<Finished[]> {
  const quiet = new Set(input.quiet)
  const planOf = new Map(
    input.issues.filter((issue) => quiet.has(issue.plan)).map((issue) => [issue.id, issue.plan] as const),
  )
  if (planOf.size === 0) return []
  const since = input.days === null ? null : new Date(now.getTime() - input.days * DAY_MS)
  const rows = (await sql`
    SELECT e.issue_id, max(e.at) AS at, i.outcome FROM factory.issue_events e
    JOIN factory.issues i ON i.id = e.issue_id AND i.state = 'closed'
    WHERE e.result = 'applied' AND e.to_state = 'closed' AND e.issue_id IN ${sql([...planOf.keys()])}
    GROUP BY e.issue_id, i.outcome`) as unknown[]
  const byPlan = new Map<string, Omit<Finished, 'at'> & { at: Date | null }>()
  for (const row of rows.map((raw) => DoneRow.parse(raw))) {
    const plan = planOf.get(row.issue_id)
    if (!plan) continue
    const seen = byPlan.get(plan) ?? { plan, at: null, shipped: 0 }
    const dates = input.dating.has(row.issue_id) && (seen.at === null || row.at > seen.at)
    byPlan.set(plan, {
      plan,
      at: dates ? row.at : seen.at,
      shipped: seen.shipped + (row.outcome === null || SHIPPED.has(row.outcome) ? 1 : 0),
    })
  }
  return [...byPlan.values()]
    .flatMap(({ at, ...one }): Finished[] => (at && (since === null || at >= since) ? [{ ...one, at }] : []))
    .sort((a, b) => b.at.getTime() - a.at.getTime())
}

/**
 * The mark of the plans and rows the roadmap lists, cheap to ask: it moves when one is added, changed or removed. A sync
 * writes a row only when its file changed (`planning-store.ts`), so the mark stands still between real changes.
 */
export async function planStamp(sql: SQL): Promise<string> {
  const found: unknown[] = await sql`
    SELECT concat_ws(' ', (SELECT concat(count(*), '@', max(synced_at)) FROM factory.plans),
      (SELECT concat(count(*), '@', max(synced_at)) FROM factory.plan_rows)) AS stamp`
  return StampRow.parse(found[0]).stamp
}

const StampRow = z.object({ stamp: z.string() })

/**
 * The roadmap over the database: the plans of the slate that are not later or closed and hold an open row or Issue, each read off the
 * live chain. Plans are named by `plan.md` `name`, else title; a legacy `plan.yaml` by its product. Read-only SQL.
 */
export async function readPlanRoadmap(
  sql: SQL,
  options: HorizonOptions & {
    slate: SlateOf
    /** read the graphs of these plans alone: `entries` and `recent` hold no other (a chat's packet asks for its few) */
    only?: ReadonlySet<string>
    /** `only` holds one plan read by itself (its page): finished or closed however long ago, and no later plan or group of another */
    alone?: boolean
    /** what the caller reads for its own graphs (`readPlanGraphShared`, redacted), under way or done */
    shared?: PlanGraphShared | Promise<PlanGraphShared>
    /** whether a ship's picture is still kept (`Pictures.has`); absent, no card shows one */
    keptPicture?: KeptPicture
    /** `entries` alone, for a chat's figures: no finished, later or grouped plan is read and no document */
    entriesOnly?: boolean
    /** the unredacted chain the caller read at the same `now`; absent, it is read here */
    chainRead?: ChainRead
    /** `readPlans` over that chain, for a caller that counts more plans off the same reading; absent, it is read here */
    plansRead?: Awaited<ReturnType<typeof readPlans>>
  },
): Promise<PlanRoadmapModel> {
  const { now, entriesOnly = false, alone = false } = options
  // one unredacted chain serves the standing of the plans and the graphs: it is the costliest part of the reading
  const read = options.shared
    ? undefined
    : (options.chainRead ?? (await requestPart('roadmap.chain', () => readChainRead(sql, options))))
  const found =
    options.plansRead ?? (await requestPart('roadmap.plans', () => readPlans(sql, { ...options, chain: read?.chain })))
  // a plan the owner closed with no open Issue is in play nowhere: asked for by itself, it is put on the slate
  const asked = alone ? found.read.plans.map((plan) => plan.id).filter((id) => options.only?.has(id) === true) : []
  const inPlay = { ...found, read: { ...found.read, standing: [...found.read.standing, ...asked] } }
  const slated = await requestPart('roadmap.slate', () => readSlate(sql, inPlay, options.slate))
  const slate = slated.flatMap((entry) =>
    (entry.status === 'closed' && !alone) || entry.status === 'later' || options.only?.has(entry.plan) === false
      ? []
      : [{ ...entry, status: entry.status }],
  )
  const graphOptions = {
    now,
    queue: options.queue,
    productsFile: options.productsFile,
    seatTable: options.seatTable,
    groups: { order: [], of: () => 'Other' },
    redact: true,
  }
  const shared = await requestPart(
    'roadmap.shared',
    async () => options.shared ?? readPlanGraphShared(sql, graphOptions, read),
  )
  // a work project's initiative and plans are on no caller's roadmap
  const [allProjects, allInitiatives] = await Promise.all([loadProjects(sql), entriesOnly ? [] : readInitiatives(sql)])
  const workProjects = new Set(allProjects.filter((project) => project.work).map((project) => project.name))
  const initiatives = allInitiatives
    .filter((one) => !workProjects.has(one.project))
    .map((one) => ({ ...one, plans: one.plans.filter((ref) => !workProjects.has(projectOfRef(ref))) }))
  const grouped = [...new Set(initiatives.flatMap((one) => one.plans))]
  const counted = new Set(found.counted.map((issue) => `${issue.id}>${issue.plan}`))
  const planRowsOf = await readPlanRows(sql, {
    shared,
    plans: [...new Set([...slate.map((entry) => entry.plan), ...grouped])],
    issues: found.read.issues.map((issue) => ({
      id: issue.id,
      plan: issue.plan,
      open: counted.has(`${issue.id}>${issue.plan}`),
    })),
  })
  const holdsOpen = (plan: string): boolean => planRowsOf.open.has(plan)
  // a closed plan is finished, whatever row of it is still open: it is never one being built
  const holding = slate.flatMap((entry) =>
    entry.status === 'closed' || !holdsOpen(entry.plan) ? [] : [{ ...entry, status: entry.status }],
  )
  const built = await requestPart('roadmap.graphs', () =>
    readPlanGraphs(
      sql,
      { ...graphOptions, shared },
      holding.map((entry) => entry.plan),
    ),
  )
  const graphs = holding.flatMap((plan) => {
    const graph = built.get(plan.plan)
    return graph ? [{ plan, graph }] : []
  })

  const finished = entriesOnly
    ? []
    : await readFinished(sql, now, {
        quiet: slate
          .filter(
            (entry) => entry.status === 'closed' || ((entry.status === 'active' || alone) && !holdsOpen(entry.plan)),
          )
          .map((entry) => entry.plan),
        days: alone ? null : PLAN_ROADMAP_DAYS,
        issues: planRowsOf.issues,
        dating: planRowsOf.dating,
      })

  const issueIds = [
    ...new Set(
      graphs.flatMap(({ graph }) => [...graph.nodes.map((node) => node.id), ...graph.edges.map((edge) => edge.from)]),
    ),
  ].filter((id) => id.startsWith('issue_'))
  const agentPaused = await readAgentPausedPlans(sql)
  const [planRows, drains, gateRows, closeRows, filedRows, timerRows] = await Promise.all([
    sql`SELECT id, title, name, about, outcome, not_looked_at FROM factory.plans` as Promise<unknown[]>,
    readDrains(sql, now),
    issueIds.length === 0
      ? []
      : (sql`
          SELECT issue_id, kind, ref, default_answer, due FROM factory.planning_gates
          WHERE passed_at IS NULL AND issue_id IN ${sql(issueIds)}` as Promise<unknown[]>),
    issueIds.length === 0
      ? []
      : (sql`
          SELECT e.issue_id, max(e.at) AS at FROM factory.issue_events e
          JOIN factory.issues i ON i.id = e.issue_id AND i.state = 'closed'
          WHERE e.result = 'applied' AND e.to_state = 'closed' AND e.issue_id IN ${sql(issueIds)}
          GROUP BY e.issue_id` as Promise<unknown[]>),
    issueIds.length === 0
      ? []
      : (sql`
          SELECT issue_id, min(at) AS at FROM factory.issue_events WHERE issue_id IN ${sql(issueIds)}
          GROUP BY issue_id` as Promise<unknown[]>),
    issueIds.length === 0
      ? []
      : (sql`
          SELECT i.id AS issue_id, e.wait->>'until' AS until FROM factory.issues i
          JOIN LATERAL (
            SELECT wait FROM factory.issue_events x
            WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
          ) e ON true
          WHERE i.state = 'waiting' AND i.wait_reason IN ('timer', 'paused') AND e.wait->>'until' IS NOT NULL
            AND i.id IN ${sql(issueIds)}` as Promise<unknown[]>),
  ])
  const projects = allProjects
  const planOf = new Map(planRows.map((raw) => PlanRow.parse(raw)).map((row) => [row.id, row] as const))
  const places = await readLeadPlaces(sql, projects, now)
  const projectName = projectNameOf(projects)
  const workOf = new Map(projects.map((project) => [project.name, project.work] as const))
  const closedAt = new Map(closeRows.map((raw) => CloseRow.parse(raw)).map((row) => [row.issue_id, row.at] as const))
  const filedAt = new Map(filedRows.map((raw) => CloseRow.parse(raw)).map((row) => [row.issue_id, row.at] as const))
  const timers = new Map(
    timerRows
      .map((raw) => TimerRow.parse(raw))
      .flatMap((row) => {
        const until = dateOf(row.until)
        return until ? [[row.issue_id, until] as const] : []
      }),
  )
  const stored = new Map<string, GateFact[]>()
  for (const row of gateRows.map((raw) => GateRow.parse(raw))) {
    const kind = gateKindOf(row.kind)
    if (kind === null) continue
    const gate: GateFact =
      kind === 'date'
        ? { kind: 'date', ref: row.ref, at: row.due ?? dateOf(row.ref), default: null }
        : kind === 'owner'
          ? { kind: 'owner', ref: row.ref, at: row.due, default: row.default_answer }
          : { kind, ref: row.ref, at: null, default: null }
    stored.set(row.issue_id, [...(stored.get(row.issue_id) ?? []), gate])
  }

  // a work project's plan is on no caller's roadmap
  const ended = finished.filter((one) => workOf.get(projectOfRef(one.plan)) !== true)
  const cards = entriesOnly
    ? new Map<string, PlanClosingCard>()
    : await requestPart('roadmap.closing', () =>
        readPlanClosing(sql, {
          plans: [...new Set([...ended.map((one) => one.plan), ...grouped])],
          issues: planRowsOf.issues,
          shared,
          projects,
          keptPicture: options.keptPicture,
        }),
      )
  const counts = entriesOnly
    ? new Map<string, never>()
    : await requestPart('roadmap.groups', () =>
        readGroupCounts(sql, {
          plans: [...new Set([...ended.map((one) => one.plan), ...grouped])],
          issues: planRowsOf.issues,
          shared,
          projects,
        }),
      )
  const closedPlans = new Set(slated.flatMap((entry) => (entry.status === 'closed' ? [entry.plan] : [])))
  const members = new Map(
    grouped.map((plan): [string, GroupMember] => [
      plan,
      { counts: counts.get(plan), closed: closedPlans.has(plan), card: cards.get(plan) },
    ]),
  )
  const recent = ended.flatMap((one): Omit<PlanRoadmapDone, 'initiative'>[] => {
    const [project = '', folder = ''] = one.plan.split('/')
    const card = cards.get(one.plan)
    if (!card) return []
    const synced = planOf.get(one.plan)
    const about = (synced?.about ?? [project]).filter((name) => workOf.get(name) === false)
    const product = productOfAbout(found.read.products, { about, project })
    // a project's plan.yaml is named by its product, as an open one is below
    const title = folder === 'plan.yaml' ? product : (synced?.title ?? folder)
    const { built = 0, total = 0 } = counts.get(one.plan) ?? {}
    return [
      {
        plan: one.plan,
        product,
        name: synced?.name ?? shortNameOf(title, folder === 'plan.yaml' ? product : folder),
        outcome: synced?.outcome ?? null,
        now: planOver({ now, at: one.at, built: doneCount({ built, total, shipped: one.shipped }).built }),
        card,
        shipped: one.shipped,
        built,
        total,
        at: one.at.toISOString(),
        documents: [],
        documentCount: 0,
      },
    ]
  })

  const open = new Set(projects.filter((project) => !project.work).map((project) => project.name))
  const paused = new Set(slated.flatMap((entry) => (entry.status === 'paused' ? [entry.plan] : [])))
  const outside = new Map(
    [...planOf.values()].map((row): [string, OutsidePlan] => [
      row.id,
      {
        name: storedPlanName(row.id, row),
        phase: paused.has(row.id) ? 'paused' : 'done',
      },
    ]),
  )

  const model = planRoadmapOf({
    now,
    recent,
    // asked for one plan by itself (`?plan=`), the answer holds that plan alone: its group would read the siblings left
    // out of `entries` as done
    later: entriesOnly
      ? []
      : (await readLaterPlans(sql, { now, products: found.read.products, open })).filter(
          (one) => !alone || options.only?.has(one.plan) === true,
        ),
    initiatives: alone ? [] : initiatives,
    members,
    outside,
    plans: graphs.map(({ plan, graph }) => {
      const [project = '', folder = ''] = plan.plan.split('/')
      const rows = shared.folderRows.get(project) ?? []
      const heads = new Map(rows.map((row) => [row.key, row.head] as const))
      const gates = new Map<string, readonly GateFact[]>()
      for (const node of graph.nodes) {
        if (node.closed) continue
        const own =
          node.id.startsWith('row:') && node.key !== null
            ? writtenGates(heads.get(node.key))
            : (stored.get(node.id) ?? [])
        if (own.length > 0) gates.set(node.id, own)
      }
      const synced = planOf.get(plan.plan)
      const named = synced?.about ?? [project]
      const about = named.filter((one) => workOf.get(one) === false)
      const built = about.length > 0 ? about : [project]
      const product = productOfAbout(found.read.products, { about, project })
      const title = folder === 'plan.yaml' ? product : (synced?.title ?? folder)
      return {
        plan: plan.plan,
        product,
        title,
        name: synced?.name ?? shortNameOf(title, folder === 'plan.yaml' ? product : folder),
        about,
        unknownAbout: named.filter((one) => !workOf.has(one)),
        outcome: synced?.outcome ?? null,
        notLookedAt: synced?.not_looked_at ?? null,
        queue: options.queue,
        places,
        projectName,
        drained: drains.has(WHOLE_QUEUE) || built.every((one) => drains.has(one)),
        measures: measuresOf(rows),
        status: plan.status,
        agentPause: agentPaused.has(plan.plan),
        graph,
        closedAt,
        filedAt,
        timers,
        gates,
      }
    }),
  })
  // only documents of projects that are not work: a work repo is on this roadmap for no caller
  if (entriesOnly) return model
  const documents = await readPlanDocuments(sql, {
    plans: [...model.entries, ...model.recent].map((one) => one.plan),
    open: projects.filter((project) => !project.work),
  })
  const withDocuments = <T extends { plan: string }>(one: T) => {
    const own = documents.get(one.plan) ?? []
    return { ...one, documents: own.slice(0, PLAN_CARD_DOCUMENTS), documentCount: own.length }
  }
  return { ...model, entries: model.entries.map(withDocuments), recent: model.recent.map(withDocuments) }
}
