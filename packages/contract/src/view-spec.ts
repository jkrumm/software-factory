import * as z from 'zod'
import { CapacityView } from './capacity.ts'
import { DoneModel, DoneQuery } from './done.ts'
import { HorizonModel, PlanListModel, PlanListQuery, PlanStatsModel } from './horizon.ts'
import { RunwayModel } from './runway.ts'
import { OpenForYouModel } from './open-for-you.ts'
import { LibraryModel, LibraryQuery } from './library.ts'
import { PlanRoadmapServed } from './plan-roadmap.ts'
import { ReadHealthList, ReadOverview } from './read.ts'
import {
  CapacityLoopModel,
  PlanRoadmapQuery,
  ChainModel,
  DaysQuery,
  DecidedModel,
  DecidedQuery,
  FindersModel,
  FixFollowModel,
  FlowModel,
  FlowTrendQuery,
  FlowTrendSeries,
  FollowUpsModel,
  FollowUpsQuery,
  FrictionModel,
  HostHistoryModel,
  HoursQuery,
  JudgmentsModel,
  KpiModel,
  MachinesModel,
  MachineUseModel,
  MachineUseQuery,
  NeedsModel,
  NeedsQuery,
  ReadyModel,
  ReadyQuery,
  RetroModel,
  SeatsModel,
  TestFailuresModel,
  TestFailuresQuery,
  ThroughputModel,
} from './read-models.ts'
import { RoadmapModel } from './roadmap.ts'
import { ShipSplitModel, ShipSplitQuery } from './ship-split.ts'

/**
 * A view: a spec from the Console's own catalogue whose every number is bound to a factory read, so no figure is typed by a
 * model (`docs/design/artifact-views.md`). The catalogue is closed and so is the list of reads: a question no read answers
 * files the missing read instead of guessing. `checkView` is the one check, run offline by `factory artifact check` and by
 * the server before it stores an artifact of the format `view`; it names every problem at its path.
 */

export const VIEW_VERSION = 1

/** One read a view may bind to: `<noun>.<verb>`, as `factory <noun> <verb>` and the OpenAPI operation id say it. */
interface ViewRead {
  /** the path parameters, in order: each is a required argument */
  params: readonly string[]
  /** the route's query schema, whose values are strings on the wire: an argument is parsed against it as written in a URL */
  query: z.ZodObject
  /** the answer a `path` is resolved in */
  answer: z.ZodType
}

const NONE = z.object({})
/** `read flow` and `read chain` declare their query in the route, not in the contract: the same bounds, copied here: `apps/cli/test/artifact-check.test.ts` holds only the keys equal, so a change of a bound on either route is made here too. */
const FlowQuery = z.object({ repo: z.string().min(1).max(200).optional() })
const ChainQuery = z.object({
  paths: z.enum(['true', 'false']).optional(),
  issue: z.string().optional(),
  repo: z.string().min(1).max(256).optional(),
})

export const VIEW_READS = {
  'capacity.get': { params: [], query: NONE, answer: CapacityView },
  'plan.list': { params: [], query: PlanListQuery, answer: PlanListModel },
  'plan.ready': { params: [], query: ReadyQuery, answer: ReadyModel },
  'plan.stats': { params: ['name'], query: DaysQuery, answer: PlanStatsModel },
  'read.capacity-loop': { params: [], query: DaysQuery, answer: CapacityLoopModel },
  'read.chain': { params: [], query: ChainQuery, answer: ChainModel },
  'read.decided': { params: [], query: DecidedQuery, answer: DecidedModel },
  'read.done': { params: [], query: DoneQuery, answer: DoneModel },
  'read.finders': { params: [], query: NONE, answer: FindersModel },
  'read.fix-follow': { params: [], query: DaysQuery, answer: FixFollowModel },
  'read.flow': { params: [], query: FlowQuery, answer: FlowModel },
  'read.flow-trend': { params: [], query: FlowTrendQuery, answer: FlowTrendSeries },
  'read.follow-ups': { params: [], query: FollowUpsQuery, answer: FollowUpsModel },
  'read.friction': { params: [], query: DaysQuery, answer: FrictionModel },
  'read.health': { params: [], query: NONE, answer: ReadHealthList },
  'read.horizon': { params: [], query: NONE, answer: HorizonModel },
  'read.host': { params: [], query: NONE, answer: HostHistoryModel },
  'read.judgments': { params: [], query: DaysQuery, answer: JudgmentsModel },
  'read.kpis': { params: [], query: DaysQuery, answer: KpiModel },
  'read.machine-use': { params: [], query: MachineUseQuery, answer: MachineUseModel },
  'read.machines': { params: [], query: NONE, answer: MachinesModel },
  'read.needs': { params: [], query: NeedsQuery, answer: NeedsModel },
  'read.library': { params: [], query: LibraryQuery, answer: LibraryModel },
  'read.open-for-you': { params: [], query: NONE, answer: OpenForYouModel },
  'read.overview': { params: [], query: NONE, answer: ReadOverview },
  'read.plan-roadmap': { params: [], query: PlanRoadmapQuery, answer: PlanRoadmapServed },
  'read.ready': { params: [], query: ReadyQuery, answer: ReadyModel },
  'read.retro': { params: [], query: DaysQuery, answer: RetroModel },
  'read.roadmap': { params: [], query: NONE, answer: RoadmapModel },
  'read.runway': { params: [], query: NONE, answer: RunwayModel },
  'read.seats': { params: [], query: DaysQuery, answer: SeatsModel },
  'read.ship-split': { params: [], query: ShipSplitQuery, answer: ShipSplitModel },
  'read.test-failures': { params: [], query: TestFailuresQuery, answer: TestFailuresModel },
  'read.throughput': { params: [], query: HoursQuery, answer: ThroughputModel },
} as const satisfies Record<string, ViewRead>

export type ViewReadId = keyof typeof VIEW_READS
export const VIEW_READ_IDS = Object.keys(VIEW_READS) as ViewReadId[]

/** Whether a name is a read on the list; the server asks it again when a view opens, for a stored spec the list has since lost a read of. */
export const isReadId = (id: string): id is ViewReadId => Object.hasOwn(VIEW_READS, id)

// -- the nearest name ---------------------------------------------------------------------------------------------------

/** The edit distance of two names: the single-character changes that turn one into the other. */
export function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min((next[j - 1] ?? 0) + 1, (row[j] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    row = next
  }
  return row[b.length] ?? 0
}

/** Words every read has in its name (`read.`, `.get`): they say nothing about which read is meant. */
const GENERIC = new Set(['read', 'get', 'show', 'list'])

const wordsOf = (id: string): string[] =>
  id
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '' && !GENERIC.has(word))
    .map((word) => word.replace(/s$/, ''))

/**
 * The read on the list nearest to a name that is not on it: the one sharing the most words with it (`kpis.get` and
 * `read.kpi` both name `read.kpis`), then the one closest in spelling.
 */
export function nearestRead(name: string): ViewReadId {
  const wanted = wordsOf(name)
  const ranked = VIEW_READ_IDS.map((id) => ({
    id,
    shared: wanted.filter((word) => wordsOf(id).includes(word)).length,
    spelling: distance(name.toLowerCase(), id),
  })).sort((a, b) => b.shared - a.shared || a.spelling - b.spelling)
  return ranked[0]?.id ?? 'read.flow'
}

/** The name in `offered` nearest to `name`, or null when none is near. */
function nearestName(name: string, offered: readonly string[]): string | null {
  const ranked = offered
    .map((candidate) => ({ candidate, spelling: distance(name.toLowerCase(), candidate.toLowerCase()) }))
    .sort((a, b) => a.spelling - b.spelling)
  const best = ranked[0]
  return best && best.spelling <= Math.max(2, Math.floor(name.length / 2)) ? best.candidate : null
}

// -- the shape of an answer ---------------------------------------------------------------------------------------------

type Node = z.core.$ZodType

/** The parts of a zod 4 definition the walk reads; every schema has a `type`, the rest only where its type has them. */
interface Def {
  type: string
  shape?: Record<string, Node>
  element?: Node
  items?: readonly Node[]
  innerType?: Node
  options?: readonly Node[]
  valueType?: Node
  left?: Node
  right?: Node
  out?: Node
  catchall?: Node
  getter?: () => Node
}

const defOf = (node: Node): Def => node._zod.def

const WRAPPERS = new Set(['optional', 'nullable', 'default', 'prefault', 'nonoptional', 'readonly', 'catch'])
const SCALARS = new Set([
  'string',
  'number',
  'int',
  'boolean',
  'bigint',
  'enum',
  'literal',
  'date',
  'null',
  'undefined',
  'template_literal',
])
const ANYTHING = new Set(['unknown', 'any', 'custom', 'transform', 'file', 'symbol', 'void', 'nan'])

/** What a schema can be once its wrappers and unions are opened: an object, array, record, tuple or intersection stays, the rest is a scalar or anything. */
function alternatives(node: Node): Node[] {
  const def = defOf(node)
  if (WRAPPERS.has(def.type) && def.innerType) return alternatives(def.innerType)
  if (def.type === 'pipe' && def.out) return alternatives(def.out)
  if (def.type === 'lazy' && def.getter) return alternatives(def.getter())
  if (def.type === 'union') return (def.options ?? []).flatMap(alternatives)
  return [node]
}

type Kind = 'scalar' | 'list' | 'object' | 'any'

function kindOf(node: Node): Kind {
  const { type } = defOf(node)
  if (type === 'array') return 'list'
  if (SCALARS.has(type)) return 'scalar'
  if (ANYTHING.has(type)) return 'any'
  return 'object'
}

/** What the key can name inside one alternative; nothing when it names nothing. */
function child(node: Node, key: string): Node[] {
  const def = defOf(node)
  if (def.type === 'object') {
    const own = def.shape && Object.hasOwn(def.shape, key) ? def.shape[key] : undefined
    if (own) return alternatives(own)
    // a strict object has a catchall of type never: it admits no other key
    return def.catchall && defOf(def.catchall).type !== 'never' ? alternatives(def.catchall) : []
  }
  if (def.type === 'array') return /^\d+$/.test(key) && def.element ? alternatives(def.element) : []
  if (def.type === 'tuple') {
    const item = /^\d+$/.test(key) ? def.items?.[Number(key)] : undefined
    return item ? alternatives(item) : []
  }
  if (def.type === 'record') return def.valueType ? alternatives(def.valueType) : []
  if (def.type === 'intersection') {
    return [def.left, def.right].flatMap((side) => (side ? alternatives(side).flatMap((alt) => child(alt, key)) : []))
  }
  return ANYTHING.has(def.type) ? [node] : []
}

/** The names an object alternative offers, for a hint. */
function keysOf(node: Node): string[] {
  const def = defOf(node)
  if (def.type === 'object') return Object.keys(def.shape ?? {})
  if (def.type === 'intersection') {
    return [def.left, def.right].flatMap((side) => (side ? alternatives(side).flatMap(keysOf) : []))
  }
  return []
}

type Walk = { ok: true; alternatives: Node[] } | { ok: false; at: string; offered: string[] }

/** Walks the segments of a dotted path from some alternatives; an empty path stays where it is. */
function walk(from: Node[], path: string): Walk {
  let here = from
  if (path === '') return { ok: true, alternatives: here }
  for (const key of path.split('.')) {
    const next = here.flatMap((node) => child(node, key))
    if (next.length === 0) return { ok: false, at: key, offered: [...new Set(here.flatMap(keysOf))] }
    here = next
  }
  return { ok: true, alternatives: here }
}

/** Walks a dotted path through an answer's schema; an empty path is the answer itself. */
export const resolvePath = (answer: Node, path: string): Walk => walk(alternatives(answer), path)

// -- the spec -----------------------------------------------------------------------------------------------------------

const Label = z.string().trim().min(1).max(120)
const PathText = z.string().max(200)
const ArgValue = z.union([z.string().max(300), z.number(), z.boolean()])

/** What a data block shows is read from the factory: `read` from the list, its `args`, and the dotted `path` into its answer (empty: the answer itself). */
export const ViewBinding = z.strictObject({
  read: z.string().min(1).max(100),
  args: z.record(z.string(), ArgValue).optional(),
  path: PathText.optional(),
})
export type ViewBinding = z.infer<typeof ViewBinding>

const FigureName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'a name like share or slowDays')

/** A sentence that cites a figure: `{name}` in `text` is the value of the binding `bind.name`; `{{` and `}}` are braces. A figure that reads null is a binding that is not `ok`: no sentence is written around it. */
const templated = (max: number) => ({
  text: z.string().trim().min(1).max(max),
  bind: z.record(FigureName, ViewBinding).optional(),
})

const Title = Label.optional()

export const HeadlineBlock = z.strictObject({ block: z.literal('Headline'), ...templated(300) })
export const TextBlock = z.strictObject({ block: z.literal('Text'), ...templated(2000) })
export const StatRowBlock = z.strictObject({
  block: z.literal('StatRow'),
  stats: z
    .array(z.strictObject({ label: Label, value: ViewBinding, unit: z.string().max(20).optional() }))
    .min(1)
    .max(8),
})
export const BarListBlock = z.strictObject({
  block: z.literal('BarList'),
  title: Title,
  /** a list in the answer: one bar per element */
  rows: ViewBinding,
  /** inside an element: the bar's name and its length */
  label: PathText.min(1),
  value: PathText.min(1),
  unit: z.string().max(20).optional(),
  limit: z.number().int().min(1).max(50).optional(),
})
export const LinesBlock = z.strictObject({
  block: z.literal('Lines'),
  title: Title,
  series: z
    .array(z.strictObject({ label: Label, points: ViewBinding, x: PathText.min(1), y: PathText.min(1) }))
    .min(1)
    .max(6),
})
export const HeatmapBlock = z.strictObject({
  block: z.literal('Heatmap'),
  title: Title,
  cells: ViewBinding,
  x: PathText.min(1),
  y: PathText.min(1),
  value: PathText.min(1),
})
export const DataTableBlock = z.strictObject({
  block: z.literal('DataTable'),
  title: Title,
  rows: ViewBinding,
  columns: z
    .array(z.strictObject({ title: Label, path: PathText.min(1) }))
    .min(1)
    .max(12),
  limit: z.number().int().min(1).max(200).optional(),
})
export const ChainViewBlock = z.strictObject({ block: z.literal('ChainView'), title: Title, chain: ViewBinding })

/** The closed catalogue, in the order the design page names it. */
export const VIEW_BLOCKS = [
  'Headline',
  'StatRow',
  'BarList',
  'Lines',
  'Heatmap',
  'DataTable',
  'ChainView',
  'Text',
] as const
export type ViewBlockName = (typeof VIEW_BLOCKS)[number]

const BLOCK_SCHEMAS = {
  Headline: HeadlineBlock,
  StatRow: StatRowBlock,
  BarList: BarListBlock,
  Lines: LinesBlock,
  Heatmap: HeatmapBlock,
  DataTable: DataTableBlock,
  ChainView: ChainViewBlock,
  Text: TextBlock,
} as const satisfies Record<ViewBlockName, z.ZodType>

export const ViewBlock = z.discriminatedUnion('block', [
  HeadlineBlock,
  StatRowBlock,
  BarListBlock,
  LinesBlock,
  HeatmapBlock,
  DataTableBlock,
  ChainViewBlock,
  TextBlock,
])
export type ViewBlock = z.infer<typeof ViewBlock>

export const MAX_VIEW_BLOCKS = 40

export const ViewSpec = z.strictObject({
  version: z.literal(VIEW_VERSION),
  title: Label,
  blocks: z.array(ViewBlock).min(1).max(MAX_VIEW_BLOCKS),
})
export type ViewSpec = z.infer<typeof ViewSpec>

// -- the resolved view --------------------------------------------------------------------------------------------------

/**
 * What came of one binding when the view opened: `ok`, `no_such_path` (the read answered but the path is not in its answer,
 * or ends where the block cannot use it) or `read_failed` (the read is off the list, was refused to this caller or failed).
 */
export const BindingStatus = z.enum(['ok', 'no_such_path', 'read_failed'])
export type BindingStatus = z.infer<typeof BindingStatus>

const Scalar = z.union([z.string(), z.number(), z.boolean(), z.null()])
export type ViewScalar = z.infer<typeof Scalar>

/** One binding of a block as it resolved: what it is called there (a figure name, a stat label, `rows`), the read and path, and the value (a figure, or the list's length) or why there is none. */
export const ResolvedBinding = z.strictObject({
  label: z.string(),
  read: z.string(),
  path: z.string(),
  status: BindingStatus,
  value: Scalar.optional(),
  detail: z.string().optional(),
})
export type ResolvedBinding = z.infer<typeof ResolvedBinding>

/** The plain table a block degrades to when a binding did not resolve: only what resolved, the rest by status. */
export const ViewTable = z.strictObject({ columns: z.array(z.string()), rows: z.array(z.array(Scalar)) })
export type ViewTable = z.infer<typeof ViewTable>

const resolvedBlock = <Name extends ViewBlockName, Shape extends z.ZodRawShape>(block: Name, shape: Shape) =>
  z.strictObject({
    block: z.literal(block),
    title: z.string().optional(),
    /** `degraded`: a binding of the block did not resolve; `table` holds what did and the block's own fields are absent */
    status: z.enum(['ok', 'degraded']),
    bindings: z.array(ResolvedBinding),
    table: ViewTable.optional(),
    ...shape,
  })

export const ResolvedBlock = z.discriminatedUnion('block', [
  resolvedBlock('Headline', { text: z.string().optional() }),
  resolvedBlock('Text', { text: z.string().optional() }),
  resolvedBlock('StatRow', {
    stats: z.array(z.strictObject({ label: z.string(), value: Scalar, unit: z.string().optional() })).optional(),
  }),
  resolvedBlock('BarList', {
    unit: z.string().optional(),
    rows: z.array(z.strictObject({ label: Scalar, value: z.number() })).optional(),
  }),
  resolvedBlock('Lines', {
    series: z
      .array(
        z.strictObject({
          label: z.string(),
          points: z.array(z.strictObject({ x: Scalar, y: z.number() })),
        }),
      )
      .optional(),
  }),
  resolvedBlock('Heatmap', {
    cells: z.array(z.strictObject({ x: Scalar, y: Scalar, value: z.number() })).optional(),
  }),
  resolvedBlock('DataTable', {
    columns: z.array(z.string()).optional(),
    rows: z.array(z.array(Scalar)).optional(),
  }),
  resolvedBlock('ChainView', { chain: ChainModel.optional() }),
])
export type ResolvedBlock = z.infer<typeof ResolvedBlock>

/** `GET /v1/artifacts/<id>/view`: the latest revision of a view with its figures filled in, as the caller's own token reads them. */
export const ResolvedView = z
  .strictObject({
    artifact: z.string(),
    revision: z.number().int().min(1),
    version: z.literal(VIEW_VERSION),
    title: z.string(),
    /** when the figures were read; a view opened within 60 seconds of it is served from the same reading */
    resolvedAt: z.iso.datetime(),
    blocks: z.array(ResolvedBlock),
  })
  .meta({ id: 'ResolvedView' })
export type ResolvedView = z.infer<typeof ResolvedView>

// -- the check ----------------------------------------------------------------------------------------------------------

type Path = (string | number)[]

export interface ViewProblem {
  /** where in the spec: `['blocks', 2, 'rows', 'read']` */
  path: Path
  message: string
  hint?: string
}

const problem = (path: Path, message: string, hint?: string | null): ViewProblem => ({
  path,
  message,
  ...(hint ? { hint } : {}),
})

const at = (path: Path, ...more: (string | number)[]): Path => [...path, ...more]

/** `{name}` placeholders of a template, in order, and what is wrong with a brace that opens or closes nothing. */
export function templateNames(text: string): { names: string[]; stray: string[] } {
  const names: string[] = []
  const stray: string[] = []
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if ((char === '{' || char === '}') && text[i + 1] === char) {
      i++
      continue
    }
    if (char === '}') {
      stray.push('a `}` with no `{` (write `}}` for a brace)')
      continue
    }
    if (char !== '{') continue
    const end = text.indexOf('}', i)
    if (end === -1) {
      stray.push('a `{` that is never closed (write `{{` for a brace)')
      break
    }
    const name = text.slice(i + 1, end)
    if (/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) names.push(name)
    else stray.push(`\`{${name}}\` is no figure name`)
    i = end
  }
  return { names, stray }
}

/** What a binding must end at: a figure, a list, or anything (the whole answer). */
type Want = 'scalar' | 'list' | 'any'

/** One binding: the read, its arguments, its path, and that the path ends where the block needs it. */
function bindingProblems(binding: ViewBinding, want: Want, where: Path): ViewProblem[] {
  if (!isReadId(binding.read)) {
    return [
      problem(
        at(where, 'read'),
        `unknown read "${binding.read}": a view binds only to the reads on the list`,
        `nearest: ${nearestRead(binding.read)}; a question no read answers files the missing read, it is not guessed`,
      ),
    ]
  }
  const read = VIEW_READS[binding.read]
  const problems: ViewProblem[] = []
  const args = binding.args ?? {}
  const params: readonly string[] = read.params
  const accepted = [...params, ...Object.keys(read.query.shape)]
  for (const key of Object.keys(args)) {
    if (accepted.includes(key)) continue
    problems.push(
      problem(
        at(where, 'args', key),
        `${binding.read} takes no argument ${key}`,
        accepted.length === 0 ? `${binding.read} takes no arguments` : `it takes: ${accepted.join(', ')}`,
      ),
    )
  }
  for (const key of params) {
    if (args[key] === undefined || String(args[key]).trim() === '') {
      problems.push(problem(at(where, 'args'), `${binding.read} needs the argument ${key}`))
    }
  }
  const wire = Object.fromEntries(
    Object.entries(args)
      .filter(([key]) => accepted.includes(key) && !params.includes(key))
      .map(([key, value]) => [key, String(value)]),
  )
  const parsed = read.query.safeParse(wire)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path.filter((part): part is string | number => typeof part !== 'symbol')
      problems.push(
        problem(at(where, 'args', ...key), `${binding.read} args: ${key.join('.') || 'args'}: ${issue.message}`),
      )
    }
  }
  const path = binding.path ?? ''
  const found = resolvePath(read.answer, path)
  if (!found.ok) {
    const near = nearestName(found.at, found.offered)
    problems.push(
      problem(
        at(where, 'path'),
        `${binding.read} has no ${found.at} at "${path}"`,
        near ? `nearest: ${near}` : found.offered.length > 0 ? `it offers: ${found.offered.join(', ')}` : null,
      ),
    )
    return problems
  }
  const kinds = found.alternatives.map(kindOf)
  const fits =
    want === 'any' ||
    (want === 'list'
      ? kinds.some((kind) => kind === 'list' || kind === 'any')
      : kinds.some((kind) => kind === 'scalar' || kind === 'any'))
  if (!fits) {
    const what = kinds.includes('list') ? 'a list' : 'an object'
    problems.push(
      problem(
        at(where, 'path'),
        want === 'list'
          ? `"${path}" of ${binding.read} is not a list: a block that draws rows binds to a list`
          : `"${path}" of ${binding.read} is ${what}, not a figure: a figure is a number, a text or a flag`,
        'name a field inside it',
      ),
    )
  }
  return problems
}

/** What an element of the list a binding resolves to can be: the base of its block's row paths; null when the binding is no list. */
function elementsOf(binding: ViewBinding): Node[] | null {
  if (!isReadId(binding.read)) return null
  const found = resolvePath(VIEW_READS[binding.read].answer, binding.path ?? '')
  if (!found.ok) return null
  const lists = found.alternatives.flatMap((node) => {
    const def = defOf(node)
    return def.type === 'array' && def.element ? alternatives(def.element) : []
  })
  if (lists.length > 0) return lists
  return found.alternatives.some((node) => kindOf(node) === 'any') ? found.alternatives : null
}

/** A path inside one element of a list: it must exist and end in a figure. */
function rowPathProblems(elements: Node[] | null, path: string, where: Path, what: string): ViewProblem[] {
  if (elements === null) return []
  const found = walk(elements, path)
  if (!found.ok) {
    const near = nearestName(found.at, found.offered)
    return [problem(where, `${what}: no ${found.at} in a row at "${path}"`, near ? `nearest: ${near}` : null)]
  }
  const kinds = found.alternatives.map(kindOf)
  if (kinds.some((kind) => kind === 'scalar' || kind === 'any')) return []
  return [problem(where, `${what}: "${path}" is not a figure`, 'name a field inside it')]
}

/** A bound list and the row paths that read it: the list's own problems first, row paths checked once it is a list. */
function listProblems(
  list: ViewBinding,
  where: Path,
  rows: { path: string; where: Path; what: string }[],
): ViewProblem[] {
  const elements = elementsOf(list)
  return [
    ...bindingProblems(list, 'list', where),
    ...rows.flatMap((row) => rowPathProblems(elements, row.path, row.where, row.what)),
  ]
}

function templateProblems(
  block: { text: string; bind?: Record<string, ViewBinding> | undefined },
  where: Path,
): ViewProblem[] {
  const bind = block.bind ?? {}
  const { names, stray } = templateNames(block.text)
  const problems: ViewProblem[] = stray.map((message) => problem(at(where, 'text'), message))
  for (const name of new Set(names)) {
    if (Object.hasOwn(bind, name)) continue
    const offered = Object.keys(bind)
    problems.push(
      problem(
        at(where, 'text'),
        `{${name}} names no binding in bind`,
        offered.length > 0 ? `bound: ${offered.join(', ')}` : 'add it under bind with a read, args and path',
      ),
    )
  }
  for (const [name, binding] of Object.entries(bind)) {
    if (!names.includes(name)) problems.push(problem(at(where, 'bind', name), `bind.${name} is not used in text`))
    problems.push(...bindingProblems(binding, 'scalar', at(where, 'bind', name)))
  }
  return problems
}

/** What one block's data says, once its shape is right: every binding resolved, every row path found. */
function blockProblems(block: ViewBlock, where: Path): ViewProblem[] {
  switch (block.block) {
    case 'Headline':
    case 'Text':
      return templateProblems(block, where)
    case 'StatRow':
      return block.stats.flatMap((stat, i) => bindingProblems(stat.value, 'scalar', at(where, 'stats', i, 'value')))
    case 'BarList':
      return listProblems(block.rows, at(where, 'rows'), [
        { path: block.label, where: at(where, 'label'), what: 'label' },
        { path: block.value, where: at(where, 'value'), what: 'value' },
      ])
    case 'Lines':
      return block.series.flatMap((series, i) =>
        listProblems(series.points, at(where, 'series', i, 'points'), [
          { path: series.x, where: at(where, 'series', i, 'x'), what: 'x' },
          { path: series.y, where: at(where, 'series', i, 'y'), what: 'y' },
        ]),
      )
    case 'Heatmap':
      return listProblems(block.cells, at(where, 'cells'), [
        { path: block.x, where: at(where, 'x'), what: 'x' },
        { path: block.y, where: at(where, 'y'), what: 'y' },
        { path: block.value, where: at(where, 'value'), what: 'value' },
      ])
    case 'DataTable':
      return listProblems(
        block.rows,
        at(where, 'rows'),
        block.columns.map((column, i) => ({
          path: column.path,
          where: at(where, 'columns', i, 'path'),
          what: `column ${column.title}`,
        })),
      )
    case 'ChainView': {
      const { read, path } = block.chain
      if (read !== 'read.chain' || (path ?? '') !== '') {
        return [
          problem(
            at(where, 'chain', read === 'read.chain' ? 'path' : 'read'),
            'a ChainView draws the whole answer of read.chain, with no path',
            'bind it to {"read": "read.chain", "args": {...}}',
          ),
        ]
      }
      return bindingProblems(block.chain, 'any', at(where, 'chain'))
    }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const issuesOf = (error: z.ZodError, base: Path): ViewProblem[] =>
  error.issues.flatMap((issue): ViewProblem[] => {
    const path = issue.path.filter((part): part is string | number => typeof part !== 'symbol')
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => problem([...base, ...path, key], `unknown key ${key}`))
    }
    return [problem([...base, ...path], (path.length > 0 ? `${path.join('.')}: ` : '') + issue.message)]
  })

export type ViewCheck = { ok: true; spec: ViewSpec } | { ok: false; problems: ViewProblem[] }

const Frame = z.strictObject({
  version: z.literal(VIEW_VERSION),
  title: Label,
  blocks: z.array(z.unknown()).min(1).max(MAX_VIEW_BLOCKS),
})

/**
 * Checks a parsed JSON document as a view: its shape, then every binding against the list of reads (the read, its
 * arguments parsed against that read's query schema, the path against its answer) and every template against its
 * bindings. One block's wrong shape does not hide the problems of another.
 */
export function checkView(raw: unknown): ViewCheck {
  if (!isRecord(raw)) {
    return {
      ok: false,
      problems: [problem([], 'a view is a JSON object: {"version": 1, "title": "...", "blocks": [...]}')],
    }
  }
  const problems: ViewProblem[] = []
  const head = Frame.safeParse(raw)
  if (!head.success) problems.push(...issuesOf(head.error, []))
  const blocks: unknown[] = Array.isArray(raw.blocks) ? raw.blocks : []
  const checked: ViewBlock[] = []
  blocks.forEach((block, index) => {
    const where: Path = ['blocks', index]
    const name = isRecord(block) ? block.block : undefined
    if (typeof name !== 'string' || !(VIEW_BLOCKS as readonly string[]).includes(name)) {
      problems.push(
        problem(
          at(where, 'block'),
          `unknown block ${typeof name === 'string' ? `"${name}"` : '(none)'}: the catalogue is closed`,
          `one of ${VIEW_BLOCKS.join(', ')}`,
        ),
      )
      return
    }
    const parsed = BLOCK_SCHEMAS[name as ViewBlockName].safeParse(block)
    if (!parsed.success) {
      problems.push(...issuesOf(parsed.error, where))
      return
    }
    const data = parsed.data
    problems.push(...blockProblems(data, where))
    checked.push(data)
  })
  // one failing check can name the same path twice (a refine and a pattern of one query schema)
  const seen = new Set<string>()
  const unique = problems.filter((found) => {
    const id = JSON.stringify([found.path, found.message])
    return seen.has(id) ? false : Boolean(seen.add(id))
  })
  if (unique.length > 0) return { ok: false, problems: unique }
  return { ok: true, spec: { version: VIEW_VERSION, title: String(raw.title), blocks: checked } }
}

/** Checks the text of an artifact of the format `view`: JSON first, then `checkView`. */
export function checkViewText(text: string): ViewCheck {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      problems: [problem([], `not JSON: ${error instanceof Error ? error.message : String(error)}`)],
    }
  }
  return checkView(raw)
}

/** One line per problem: `blocks.2.rows.read: message (hint)`. */
export const viewProblemLine = (found: ViewProblem): string => {
  const where = found.path.length > 0 ? found.path.join('.') : '(spec)'
  return `${where}: ${found.message}${found.hint ? ` (${found.hint})` : ''}`
}
