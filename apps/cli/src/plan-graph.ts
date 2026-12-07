import { lightChecklist } from '@software-factory/contract'
import type { PlanFile } from '@software-factory/contract/plan'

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
  clock: boolean
  gate: boolean
  crit: boolean
}

export interface GraphEdge {
  from: string
  to: string
  needs: 'closed' | 'shipped'
  /** `from` is a row of another project's plan */
  external: boolean
  crit: boolean
}

export interface PlanGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  /** the largest node depth: edges on the longest chain */
  depth: number
  /** the first longest chain in file order, start first; empty when no row waits for another */
  crit: string[]
  free: string[]
}

/** The graph of a plan the schema accepted; `project` is the lane of a row with no `repo`. */
export function planGraph(plan: PlanFile, project: string): PlanGraph {
  const rows = new Map(plan.rows.map((row) => [row.key, row]))
  const localKey = (ref: string): string | null => {
    const own = ref.startsWith(`${project}:`) ? ref.slice(project.length + 1) : ref
    return rows.has(own) ? own : null
  }
  const before = (row: PlanRow): string[] => (row.after ?? []).flatMap((ref) => localKey(ref) ?? [])

  const depths = new Map<string, number>()
  const depthOf = (key: string): number => {
    const known = depths.get(key)
    if (known !== undefined) return known
    // The schema does not follow `<project>:<key>` refs to this file, so a cycle through one ends here.
    depths.set(key, 0)
    const row = rows.get(key)
    const depth = row ? Math.max(0, ...before(row).map((on) => depthOf(on) + 1)) : 0
    depths.set(key, depth)
    return depth
  }
  const depth = Math.max(0, ...plan.rows.map((row) => depthOf(row.key)))

  const crit: string[] = []
  let at = depth > 0 ? plan.rows.find((row) => depthOf(row.key) === depth) : undefined
  while (at) {
    crit.unshift(at.key)
    const wanted = depthOf(at.key) - 1
    const on = new Set(before(at))
    at = plan.rows.find((row) => on.has(row.key) && depthOf(row.key) === wanted)
  }
  const critAt = new Map(crit.map((key, i) => [key, i]))

  const nodes = plan.rows.map((row): GraphNode => {
    const { seat, filed } = rowSeat(row)
    return {
      key: row.key,
      lane: row.repo ?? project,
      depth: depthOf(row.key),
      seat,
      filed,
      free: freeAtLanding(row),
      clock: row.not_before !== undefined || row.after_days !== undefined,
      gate: row.checkpoint === 'gate',
      crit: critAt.has(row.key),
    }
  })
  const edges = plan.rows.flatMap((row) =>
    (row.after ?? []).map((ref): GraphEdge => {
      const local = localKey(ref)
      const from = local ?? ref
      const start = critAt.get(from)
      return {
        from,
        to: row.key,
        needs: row.after_needs ?? 'closed',
        external: local === null,
        crit: local !== null && start !== undefined && critAt.get(row.key) === start + 1,
      }
    }),
  )
  return { nodes, edges, depth, crit, free: nodes.filter((node) => node.free).map((node) => node.key) }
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
  ' .edge.shipped{stroke-width:2.5}',
  ` .edge.crit{stroke:${INK};stroke-width:4}`,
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
  `<g class="glyph gate"><title>waits on the owner's verdict</title><circle cx="${x}" cy="${y}" r="5.5"/><circle class="solid" cx="${x - 2}" cy="${y - 1.5}" r="0.9"/><circle class="solid" cx="${x + 2}" cy="${y - 1.5}" r="0.9"/><path d="M${x - 2.5} ${y + 2}Q${x} ${y + 3.8} ${x + 2.5} ${y + 2}"/></g>`

const dot = (x: number, y: number): string =>
  `<circle class="glyph free" cx="${x}" cy="${y}" r="3.5"><title>free at landing</title></circle>`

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
  const kind = `${edge.needs === 'shipped' ? 'shipped' : 'after'}${edge.crit ? ' crit' : ''}`
  return `<path class="edge ${kind}" d="${d}"/><path class="head${edge.crit ? ' crit' : ''}" d="M${x2} ${y2}l-7 -4v8z"/>`
}

function stubPath(edge: GraphEdge, to: Place, line: number): string {
  const x = to.x + 10
  const y = to.top + line * STUB_LINE + 9
  const kind = edge.needs === 'shipped' ? 'shipped' : 'after'
  return `<path class="edge ext ${kind}" d="M${x + 8} ${y - 4}H${x}V${to.y}"/><path class="head" d="M${x} ${to.y}l-4 -6h8z"/><text class="muted" x="${x + 12}" y="${y}">${xml(clip(edge.from, STUB_CHARS))}</text>`
}

function card(node: GraphNode, at: Place): string {
  const classes = ['card', `seat-${node.seat}`, node.filed !== null && 'seat-set', node.crit && 'crit']
  const right = at.x + CARD.width - 12
  const line = at.y + CARD.height - 13
  const marks = [node.free && dot, node.clock && clock, node.gate && face].filter((mark) => mark !== false)
  return [
    `<g class="${classes.filter(Boolean).join(' ')}"><title>${xml(node.key)}</title>`,
    `<rect class="box" x="${at.x}" y="${at.y}" width="${CARD.width}" height="${CARD.height}" rx="8"/>`,
    `<rect class="bar" x="${at.x + 5}" y="${at.y + 7}" width="4" height="${CARD.height - 14}" rx="2"/>`,
    `<text x="${at.x + 15}" y="${at.y + 18}">${xml(clip(node.key, KEY_CHARS))}</text>`,
    `<text class="muted" x="${at.x + 15}" y="${at.y + 34}">${xml(clip(node.filed ?? node.seat, 20))}</text>`,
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
