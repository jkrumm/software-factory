import { lightChecklist, type PlanEdgeKind, type PlanGateKind, type PlanGraphModel } from '@software-factory/contract'
import { localRef, type PlanFile } from '@software-factory/contract/plan'
import type { FolderRow, PlanRowFile } from '@software-factory/contract/plan-folder'

type PlanRow = PlanFile['rows'][number]

export type SeatWord = 'light' | 'lead' | 'opus'

/** What the seat estimate reads of a row: a plan file row and a plan folder row both have it. */
interface SeatedRow {
  seat?: PlanRow['seat']
  kind?: string
  issue?: unknown
  facts?: Record<string, unknown>
  paths?: readonly string[]
}

/** A row's starting seat by the offline estimate `factory plan check` prints, so the picture and the check agree. */
export function rowSeat(row: SeatedRow): { seat: SeatWord; misses: string[]; filed: string | null } {
  const misses = lightChecklist(row.facts ?? {}, row.paths)
  if (row.seat !== undefined) {
    const byRole = 'role' in row.seat
    const word = 'role' in row.seat ? row.seat.role : row.seat.tier
    const seat =
      word === (byRole ? 'light' : 'haiku') ? 'light' : word === (byRole ? 'strong' : 'opus') ? 'opus' : 'lead'
    return { seat, misses, filed: word }
  }
  const light = row.issue !== undefined || row.kind === 'docs' || (row.kind !== 'incident' && misses.length === 0)
  return { seat: light ? 'light' : 'lead', misses, filed: null }
}

/** No `after`, `after_days` or `not_before`: the row can be filed the moment the plan lands. */
export const freeAtLanding = (row: PlanRow): boolean =>
  (row.after?.length ?? 0) === 0 && row.after_days === undefined && row.not_before === undefined

export interface GraphNode {
  key: string
  lane: string
  depth: number
  seat: SeatWord
  filed: string | null
  free: boolean
  /** what it waits on outside the graph, each drawn as a glyph */
  gates: PlanGateKind[]
  /** the Issue's number once filed; live only */
  issue: number | null
  closed: boolean
  /** the root class of a held or stranded node; live only */
  root: 'held' | 'stranded' | null
  crit: boolean
}

export interface GraphEdge {
  from: string
  to: string
  kind: PlanEdgeKind
  /** broken: the blocker closed without shipping */
  held: boolean
  /** `from` is no node of this graph: another project's row, an Issue, a row of another plan */
  external: boolean
  crit: boolean
}

export interface PlanGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  /** the largest node depth: edges on the longest chain, the columns of the picture */
  depth: number
  /** the longest chain of waits, start first; empty when no row waits for another */
  crit: string[]
  free: string[]
}

type NodeInput = Omit<GraphNode, 'depth' | 'crit'>
type EdgeInput = Omit<GraphEdge, 'external' | 'crit'>

/** Whether an edge makes its row wait: `follows` and `supersedes` never do. */
const blocks = (kind: PlanEdgeKind): boolean => kind === 'after' || kind === 'needs'

/**
 * Places nodes in columns by what comes before them and marks the chain: `chain` when the caller has one (the live read
 * weighs it by working minutes), else the first longest chain of waits in node order.
 */
function assemble(inputs: readonly NodeInput[], edges: readonly EdgeInput[], chain?: readonly string[]): PlanGraph {
  const keys = new Set(inputs.map((node) => node.key))
  const before = (key: string, only: (edge: EdgeInput) => boolean): string[] =>
    edges.flatMap((edge) => (edge.to === key && keys.has(edge.from) && only(edge) ? [edge.from] : []))
  const depthsBy = (only: (edge: EdgeInput) => boolean) => {
    const depths = new Map<string, number>()
    const depthOf = (key: string): number => {
      const known = depths.get(key)
      if (known !== undefined) return known
      // The schema does not follow `<project>:<key>` refs to its own file, so a cycle through one ends here.
      depths.set(key, 0)
      const depth = Math.max(0, ...before(key, only).map((on) => depthOf(on) + 1))
      depths.set(key, depth)
      return depth
    }
    for (const node of inputs) depthOf(node.key)
    return depthOf
  }
  const column = depthsBy(() => true)
  const waits = (edge: EdgeInput) => blocks(edge.kind)
  const waited = depthsBy(waits)

  const crit: string[] = [...(chain ?? [])]
  const longest = Math.max(0, ...inputs.map((node) => waited(node.key)))
  let at = chain === undefined && longest > 0 ? inputs.find((node) => waited(node.key) === longest) : undefined
  while (at) {
    crit.unshift(at.key)
    const wanted = waited(at.key) - 1
    const on = new Set(before(at.key, waits))
    at = inputs.find((node) => on.has(node.key) && waited(node.key) === wanted)
  }
  const critAt = new Map(crit.map((key, i) => [key, i]))

  const nodes = inputs.map((node): GraphNode => ({ ...node, depth: column(node.key), crit: critAt.has(node.key) }))
  return {
    nodes,
    edges: edges.map((edge): GraphEdge => {
      const start = critAt.get(edge.from)
      return {
        ...edge,
        external: !keys.has(edge.from),
        crit: waits(edge) && start !== undefined && critAt.get(edge.to) === start + 1,
      }
    }),
    depth: Math.max(0, ...nodes.map((node) => node.depth)),
    crit,
    free: nodes.filter((node) => node.free).map((node) => node.key),
  }
}

const planned = (key: string, lane: string, node: Partial<NodeInput> & Pick<NodeInput, 'seat'>): NodeInput => ({
  key,
  lane,
  filed: null,
  free: false,
  gates: [],
  issue: null,
  closed: false,
  root: null,
  ...node,
})

/** The graph of a plan file the schema accepted; `project` is the lane of a row with no `repo`. */
export function planGraph(plan: PlanFile, project: string): PlanGraph {
  const keys = new Set(plan.rows.map((row) => row.key))
  const nodes = plan.rows.map((row) => {
    const { seat, filed } = rowSeat(row)
    const gates: PlanGateKind[] = []
    if (row.not_before !== undefined || row.after_days !== undefined) gates.push('date')
    if (row.checkpoint === 'gate') gates.push('owner')
    return planned(row.key, row.repo ?? project, { seat, filed, free: freeAtLanding(row), gates })
  })
  const edges = plan.rows.flatMap((row) =>
    (row.after ?? []).map((ref): EdgeInput => {
      const own = localRef(ref, project)
      return {
        from: keys.has(own) ? own : ref,
        to: row.key,
        kind: row.after_needs === 'shipped' ? 'needs' : 'after',
        held: false,
      }
    }),
  )
  return assemble(nodes, edges)
}

/**
 * The graph of a plan folder: the rows of `rows` (every open one, and a done one an open row names), in the order given.
 * A ref to a row not drawn is a stub.
 */
export function planFolderGraph(rows: readonly FolderRow[], project: string): PlanGraph {
  const edgesOf = ({ key, row }: FolderRow): EdgeInput[] => {
    const head: Partial<PlanRowFile> = row
    const edge = (kind: PlanEdgeKind, ref: string): EdgeInput => ({
      from: localRef(ref, project),
      to: key,
      kind,
      held: false,
    })
    return [
      ...(head.after ?? []).map((ref) => edge('after', ref)),
      ...(head.needs ?? []).map((need) =>
        typeof need === 'string' ? edge('needs', need) : edge(need.closed ? 'after' : 'needs', need.row),
      ),
      ...(head.follows ?? []).map((ref) => edge('follows', ref)),
      ...(head.supersedes ?? []).map((ref) => edge('supersedes', ref)),
    ]
  }
  const open = rows.filter((row) => !row.done)
  const named = new Set(open.flatMap(edgesOf).map((edge) => edge.from))
  const drawn = rows.filter((row) => !row.done || named.has(row.key))
  const nodes = drawn.map(({ key, done, row }) => {
    const head: Partial<PlanRowFile> & { issue?: number } = row
    const { seat, filed } = rowSeat(head)
    const gates: PlanGateKind[] = (head.gates ?? []).map((gate) => Object.keys(gate)[0] as PlanGateKind)
    if ((head.needs ?? []).some((need) => typeof need !== 'string')) gates.push('date')
    if (head.checkpoint === 'gate') gates.push('owner')
    const free = !done && (head.after?.length ?? 0) + (head.needs?.length ?? 0) + (head.gates?.length ?? 0) === 0
    return planned(key, head.repo ?? project, {
      seat,
      filed,
      free,
      gates: done ? [] : [...new Set(gates)],
      issue: head.issue ?? null,
      closed: done,
    })
  })
  const keys = new Set(drawn.map((row) => row.key))
  return assemble(
    nodes,
    drawn
      .filter((row) => !row.done)
      .flatMap(edgesOf)
      .filter((edge) => keys.has(edge.to)),
  )
}

const TIER_SEAT: Record<string, SeatWord> = { haiku: 'light', opus: 'opus', fable: 'opus' }

/** What a node or an edge end of the live read is called on a card. */
const refName = (id: string): string =>
  id.startsWith('issue_') ? `#${id.slice('issue_'.length)}` : id.slice('row:'.length)

/** The graph of `read plan-graph`; `critical` marks its longest remaining chain. */
export function liveGraph(model: PlanGraphModel, options: { critical: boolean }): PlanGraph {
  const names = new Map(model.nodes.map((node) => [node.id, node.key ?? refName(node.id)]))
  const name = (id: string): string => names.get(id) ?? refName(id)
  const nodes = model.nodes.map((node) => {
    const root = node.root?.class
    return planned(name(node.id), node.repo, {
      seat: TIER_SEAT[node.seat?.tier ?? ''] ?? 'lead',
      filed: node.seat?.tier ?? null,
      gates: node.gates,
      issue: node.issue,
      closed: node.closed,
      root: root === 'held' || root === 'stranded' ? root : null,
    })
  })
  const edges = model.edges.map((edge): EdgeInput => ({
    from: name(edge.from),
    to: name(edge.to),
    kind: edge.kind,
    held: edge.held,
  }))
  return assemble(nodes, edges, options.critical ? model.critical.map(name) : [])
}

const CARD = { width: 214, height: 44 }
const GAP = { column: 44, row: 16 }
const MARGIN = 12
const LANE_LABEL = 156
const STUB_LINE = 13
const KEY_CHARS = 28
const LANE_CHARS = 22
// A label starts inside its card and must end before the right margin of the last column.
const STUB_CHARS = 30

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** Text for an XML node or attribute; control characters have no XML form and are dropped. */
const xml = (text: string): string =>
  text
    .replace(/\p{Cc}/gu, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

// The Console's token names; the fallbacks are CSS colour words, so a standalone file follows the viewer's scheme.
const INK = 'var(--basalt-ink, CanvasText)'
const MUTED = 'var(--basalt-ink-muted, GrayText)'
const BROKEN = 'var(--basalt-bad, crimson)'
const STYLE = [
  '{max-width:100%;height:auto;font-family:var(--basalt-font-mono, ui-monospace, monospace)}',
  ` text{fill:${INK};font-size:11px}`,
  ` .muted{fill:${MUTED}}`,
  ' .rule{stroke:var(--basalt-hairline, GrayText);stroke-width:1}',
  ' .box{fill:var(--basalt-card, Canvas);stroke:var(--basalt-hairline, GrayText);stroke-width:1}',
  ` .crit .box{stroke:${INK};stroke-width:2.5}`,
  ' .seat-light .bar{fill:var(--basalt-good, seagreen)}',
  ' .seat-lead .bar{fill:var(--basalt-brand, steelblue)}',
  ' .seat-opus .bar{fill:var(--basalt-warn, darkorange)}',
  ` .edge{fill:none;stroke:${MUTED};stroke-width:1}`,
  ' .edge.needs{stroke-width:2.5}',
  ' .edge.follows{stroke-dasharray:7 4}',
  ' .edge.supersedes{stroke-dasharray:2 3}',
  ` .edge.crit{stroke:${INK};stroke-width:4}`,
  ` .edge.broken,.plan-graph .crack{fill:none;stroke:${BROKEN}}`,
  ' .crack{stroke-width:2}',
  ` .closed .box{fill:${MUTED};fill-opacity:0.3}`,
  ` .root{fill:${BROKEN};font-weight:bold}`,
  ` .head{fill:${MUTED}}`,
  ` .head.crit{fill:${INK}}`,
  ` .glyph{fill:none;stroke:${INK};stroke-width:1.2}`,
  ` .glyph .solid,.plan-graph .glyph.free{fill:${INK};stroke:none}`,
]
  .map((rule) => `.plan-graph${rule}`)
  .join('')

const clock = (x: number, y: number): string =>
  `<g class="glyph clock"><title>waits on a date</title><circle cx="${x}" cy="${y}" r="5.5"/><path d="M${x} ${y - 3.5}V${y}H${x + 3}"/></g>`

const face = (x: number, y: number): string =>
  `<g class="glyph owner"><title>waits on the owner's verdict</title><circle cx="${x}" cy="${y}" r="5.5"/><circle class="solid" cx="${x - 2}" cy="${y - 1.5}" r="0.9"/><circle class="solid" cx="${x + 2}" cy="${y - 1.5}" r="0.9"/><path d="M${x - 2.5} ${y + 2}Q${x} ${y + 3.8} ${x + 2.5} ${y + 2}"/></g>`

const release = (x: number, y: number): string =>
  `<g class="glyph release"><title>waits on a release</title><path d="M${x - 5.5} ${y - 3}L${x} ${y - 5.5}L${x + 5.5} ${y - 3}V${y + 3}L${x} ${y + 5.5}L${x - 5.5} ${y + 3}ZM${x - 5.5} ${y - 3}L${x} ${y - 0.5}L${x + 5.5} ${y - 3}M${x} ${y - 0.5}V${y + 5.5}"/></g>`

const pull = (x: number, y: number): string =>
  `<g class="glyph pr"><title>waits on a pull request</title><circle cx="${x - 3.5}" cy="${y - 3.5}" r="2"/><circle cx="${x - 3.5}" cy="${y + 3.5}" r="2"/><circle cx="${x + 3.5}" cy="${y + 3.5}" r="2"/><path d="M${x - 3.5} ${y - 1.5}V${y + 1.5}M${x + 3.5} ${y + 1.5}V${y - 2}Q${x + 3.5} ${y - 3.5} ${x} ${y - 3.5}"/></g>`

const GATE_GLYPH: Record<PlanGateKind, (x: number, y: number) => string> = {
  date: clock,
  release,
  owner: face,
  pr: pull,
}

const dot = (x: number, y: number): string =>
  `<circle class="glyph free" cx="${x}" cy="${y}" r="3.5"><title>free at landing</title></circle>`

/** The zigzag across a broken line. */
const crack = (x: number, y: number): string =>
  `<path class="crack" d="M${x + 3} ${y - 8}L${x - 2} ${y - 2}L${x + 2} ${y + 1}L${x - 3} ${y + 8}"><title>broken: its blocker closed without shipping</title></path>`

const edgeClass = (edge: GraphEdge): string =>
  [edge.kind, edge.held && 'broken', edge.crit && 'crit'].filter(Boolean).join(' ')

interface Place {
  x: number
  y: number
  /** the top of the stub labels above the card */
  top: number
}

/** Lanes top to bottom, depth left to right; rows of one lane and depth stack in file order. */
function layout(graph: PlanGraph) {
  const stubs = new Map<string, GraphEdge[]>()
  for (const edge of graph.edges) if (edge.external) stubs.set(edge.to, [...(stubs.get(edge.to) ?? []), edge])
  const lanes = new Map<string, GraphNode[][]>()
  const filled = new Map<string, number>()
  for (const node of graph.nodes) {
    const slots = lanes.get(node.lane) ?? []
    const cell = JSON.stringify([node.lane, node.depth])
    const slot = filled.get(cell) ?? 0
    filled.set(cell, slot + 1)
    ;(slots[slot] ??= []).push(node)
    lanes.set(node.lane, slots)
  }
  const places = new Map<string, Place>()
  const bands: { name: string; top: number; height: number }[] = []
  let y = MARGIN
  for (const [name, slots] of lanes) {
    const top = y
    for (const slot of slots) {
      const above = Math.max(0, ...slot.map((node) => stubs.get(node.key)?.length ?? 0)) * STUB_LINE
      for (const node of slot) {
        const x = MARGIN + LANE_LABEL + node.depth * (CARD.width + GAP.column)
        places.set(node.key, { x, y: y + GAP.row / 2 + above, top: y + GAP.row / 2 })
      }
      y += above + CARD.height + GAP.row
    }
    bands.push({ name, top, height: y - top })
  }
  const width = MARGIN * 2 + LANE_LABEL + (graph.depth + 1) * (CARD.width + GAP.column) - GAP.column
  return { places, bands, stubs, width, height: y + MARGIN }
}

/**
 * An edge between neighbouring columns turns in the gap between them; a longer one runs along the gap under its
 * target's row, so it never passes behind a card.
 */
function edgePath(edge: GraphEdge, from: Place, to: Place, span: number): string {
  const x1 = from.x + CARD.width
  const y1 = from.y + CARD.height / 2
  const x2 = to.x
  const y2 = to.y + CARD.height / 2
  const turn = GAP.column / 2
  const d =
    span === 1
      ? `M${x1} ${y1}H${x1 + turn}V${y2}H${x2}`
      : `M${x1} ${y1}H${x1 + turn}V${to.y + CARD.height + GAP.row / 2}H${x2 - turn}V${y2}H${x2}`
  const broken = edge.held ? crack(x2 - 14, y2) : ''
  return `<path class="edge ${edgeClass(edge)}" d="${d}"/><path class="head${edge.crit ? ' crit' : ''}" d="M${x2} ${y2}l-7 -4v8z"/>${broken}`
}

function stubPath(edge: GraphEdge, to: Place, line: number): string {
  const x = to.x + 10
  const y = to.top + line * STUB_LINE + 9
  const broken = edge.held ? crack(x + 4, y - 4) : ''
  return `${broken}<path class="edge ext ${edgeClass(edge)}" d="M${x + 8} ${y - 4}H${x}V${to.y}"/><path class="head" d="M${x} ${to.y}l-4 -6h8z"/><text class="muted" x="${x + 12}" y="${y}">${xml(clip(edge.from, STUB_CHARS))}</text>`
}

function card(node: GraphNode, at: Place): string {
  const classes = [
    'card',
    `seat-${node.seat}`,
    node.filed !== null && 'seat-set',
    node.closed && 'closed',
    node.root !== null && `root-${node.root}`,
    node.crit && 'crit',
  ]
  const right = at.x + CARD.width - 12
  const line = at.y + CARD.height - 13
  const marks = [...(node.free ? [dot] : []), ...node.gates.map((gate) => GATE_GLYPH[gate])]
  const words = [node.issue !== null && `#${node.issue}`, clip(node.filed ?? node.seat, 12)].filter(Boolean).join(' ')
  const root = node.root === null ? '' : ` <tspan class="root">${node.root}</tspan>`
  return [
    `<g class="${classes.filter(Boolean).join(' ')}"><title>${xml(node.key)}</title>`,
    `<rect class="box" x="${at.x}" y="${at.y}" width="${CARD.width}" height="${CARD.height}" rx="8"/>`,
    `<rect class="bar" x="${at.x + 5}" y="${at.y + 7}" width="4" height="${CARD.height - 14}" rx="2"/>`,
    `<text x="${at.x + 15}" y="${at.y + 18}">${xml(clip(node.key, KEY_CHARS))}</text>`,
    `<text class="muted" x="${at.x + 15}" y="${at.y + 34}">${xml(words)}${root}</text>`,
    ...marks.map((mark, i) => mark(right - i * 16, line)),
    '</g>',
  ].join('')
}

/** The graph as one self-contained SVG: it paints through CSS custom properties, so it can be inlined in a Report. */
export function planSvg(graph: PlanGraph): string {
  const { places, bands, stubs, width, height } = layout(graph)
  const depths = new Map(graph.nodes.map((node) => [node.key, node.depth]))
  // Heavier edges are drawn last, so a thin one sharing a segment never covers them.
  const drawn = graph.edges.filter((edge) => !edge.external).toSorted((a, b) => Number(a.crit) - Number(b.crit))
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" class="plan-graph" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Plan graph: ${graph.nodes.length} rows">`,
    `<style>${STYLE}</style>`,
    ...bands.map(
      (band) =>
        `<g class="lane"><line class="rule" x1="${MARGIN}" y1="${band.top}" x2="${width - MARGIN}" y2="${band.top}"/><text class="muted" x="${MARGIN}" y="${band.top + band.height / 2 + 4}">${xml(clip(band.name, LANE_CHARS))}</text></g>`,
    ),
    ...drawn.map((edge) => {
      const from = places.get(edge.from)
      const to = places.get(edge.to)
      const span = (depths.get(edge.to) ?? 0) - (depths.get(edge.from) ?? 0)
      return from && to ? edgePath(edge, from, to, span) : ''
    }),
    ...graph.nodes.flatMap((node) => {
      const at = places.get(node.key)
      if (!at) return []
      return [...(stubs.get(node.key) ?? []).map((edge, line) => stubPath(edge, at, line)), card(node, at)]
    }),
    '</svg>',
    '',
  ]
    .filter((part, i, all) => part !== '' || i === all.length - 1)
    .join('\n')
}
