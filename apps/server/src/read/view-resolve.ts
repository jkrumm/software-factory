import {
  type ChainModel,
  isReadId,
  type ResolvedBinding,
  type ResolvedBlock,
  type ViewBinding,
  type ViewBlock,
  type ViewReadId,
  type ViewScalar,
  type ViewSpec,
} from '@software-factory/contract'

/**
 * Resolves a view when it opens: every binding is a read of the factory, run through `ViewReader` (in the server, the in-process
 * handler of that read with the caller's own token), then its dotted path is taken from the answer. Nothing here makes a figure:
 * a binding that does not resolve says why, and its block degrades to a plain table of what did.
 */

export type ReadResult = { ok: true; value: unknown } | { ok: false; detail: string }

/** Runs one read with its arguments (path parameters and query values alike, as the binding names them). */
export type ViewReader = (
  read: ViewReadId,
  args: Readonly<Record<string, string | number | boolean>>,
) => Promise<ReadResult>

type Picked = { ok: true; value: unknown } | { ok: false; detail: string }

/** The value at a dotted path of a JSON answer; an empty path is the answer itself. */
export function pick(answer: unknown, path: string): Picked {
  if (path === '') return { ok: true, value: answer }
  let here = answer
  const walked: string[] = []
  for (const key of path.split('.')) {
    const at = walked.length > 0 ? `"${walked.join('.')}"` : 'the answer'
    if (Array.isArray(here)) {
      if (!/^\d+$/.test(key) || Number(key) >= here.length)
        return { ok: false, detail: `no ${key} in the list at ${at}` }
      here = here[Number(key)]
    } else if (typeof here === 'object' && here !== null) {
      if (!Object.hasOwn(here, key)) return { ok: false, detail: `no ${key} at ${at}` }
      here = (here as Record<string, unknown>)[key]
    } else {
      return { ok: false, detail: `${at} is ${here === null ? 'null' : 'a single value'}, it has no ${key}` }
    }
    walked.push(key)
  }
  return { ok: true, value: here }
}

const isScalar = (value: unknown): value is ViewScalar =>
  value === null ||
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value))

/** What a bound read gave: the answer's value at the path, or the reason there is none. */
type Bound = { status: 'ok'; value: unknown } | { status: 'no_such_path' | 'read_failed'; detail: string }

const orNull = (value: unknown): ViewScalar => (isScalar(value) ? value : null)

const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/** One block's resolution is the bindings it asked for, each with its status. */
class Block {
  readonly bindings: ResolvedBinding[] = []
  constructor(private readonly bound: (binding: ViewBinding) => Promise<Bound>) {}

  private async take(label: string, binding: ViewBinding, want: 'figure' | 'cited' | 'list' | 'any'): Promise<Bound> {
    const path = binding.path ?? ''
    // the slot is taken before the read is awaited, so the bindings stay in the order the spec declares them
    const slot = this.bindings.length
    this.bindings.push({ label, read: binding.read, path, status: 'read_failed' })
    const got = await this.bound(binding)
    let result: Bound = got
    const figure = want === 'figure' || want === 'cited'
    if (got.status === 'ok' && figure && !isScalar(got.value)) {
      result = {
        status: 'no_such_path',
        detail: `"${path}" ends at ${Array.isArray(got.value) ? 'a list' : 'an object'}, not a figure`,
      }
    }
    if (got.status === 'ok' && want === 'cited' && got.value === null) {
      result = { status: 'no_such_path', detail: `"${path}" is null: there is no figure to put in a sentence` }
    }
    if (got.status === 'ok' && want === 'list' && !Array.isArray(got.value)) {
      result = { status: 'no_such_path', detail: `"${path}" is not a list` }
    }
    this.bindings[slot] = {
      label,
      read: binding.read,
      path,
      status: result.status,
      ...(result.status === 'ok'
        ? want === 'list' && Array.isArray(result.value)
          ? { value: result.value.length }
          : figure && isScalar(result.value)
            ? { value: result.value }
            : {}
        : { detail: result.detail }),
    }
    return result
  }

  figure = (label: string, binding: ViewBinding) => this.take(label, binding, 'figure')
  /** a figure a sentence cites: null is a gap there, where a tile or a cell can stay empty */
  cited = (label: string, binding: ViewBinding) => this.take(label, binding, 'cited')
  list = (label: string, binding: ViewBinding) => this.take(label, binding, 'list')
  whole = (label: string, binding: ViewBinding) => this.take(label, binding, 'any')

  get ok(): boolean {
    return this.bindings.every((binding) => binding.status === 'ok')
  }

  /** The figures the block asked for, as a plain table: what resolved with its value, what did not with its status and no value. */
  get table() {
    return {
      columns: ['figure', 'value', 'status'],
      rows: this.bindings.map((binding): ViewScalar[] => [binding.label, binding.value ?? null, binding.status]),
    }
  }
}

/** `{name}` filled with the figure bound to it; `{{` and `}}` are braces, as `templateNames` reads them. */
function fill(text: string, figures: ReadonlyMap<string, ViewScalar>): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if ((char === '{' || char === '}') && text[i + 1] === char) {
      out += char
      i++
    } else if (char === '{') {
      const end = text.indexOf('}', i)
      const name = text.slice(i + 1, end)
      out += end === -1 ? text.slice(i) : figureText(figures.get(name))
      i = end === -1 ? text.length : end
    } else {
      out += char
    }
  }
  return out
}

const figureText = (value: ViewScalar | undefined): string =>
  value === undefined || value === null ? 'none' : String(value)

const elements = (list: Bound): unknown[] => (list.status === 'ok' && Array.isArray(list.value) ? list.value : [])

/** The value at a path inside one element of a list; null where the element lacks it. */
const inRow = (row: unknown, path: string): unknown => {
  const found = pick(row, path)
  return found.ok ? found.value : null
}

async function resolveBlock(block: ViewBlock, bound: (binding: ViewBinding) => Promise<Bound>): Promise<ResolvedBlock> {
  const frame = new Block(bound)
  const title = 'title' in block && block.title !== undefined ? { title: block.title } : {}
  const done = (status: 'ok' | 'degraded') => ({ ...title, status, bindings: frame.bindings })

  switch (block.block) {
    case 'Headline':
    case 'Text': {
      const named = Object.entries(block.bind ?? {})
      const got = await Promise.all(named.map(([name, binding]) => frame.cited(name, binding)))
      if (!frame.ok) return { block: block.block, ...done('degraded'), table: frame.table }
      const figures = new Map(named.map(([name], i) => [name, orNull(got[i]?.status === 'ok' ? got[i].value : null)]))
      return { block: block.block, ...done('ok'), text: fill(block.text, figures) }
    }
    case 'StatRow': {
      const got = await Promise.all(block.stats.map((stat) => frame.figure(stat.label, stat.value)))
      if (!frame.ok) return { block: 'StatRow', ...done('degraded'), table: frame.table }
      return {
        block: 'StatRow',
        ...done('ok'),
        stats: block.stats.map((stat, i) => ({
          label: stat.label,
          value: orNull(got[i]?.status === 'ok' ? got[i].value : null),
          ...(stat.unit === undefined ? {} : { unit: stat.unit }),
        })),
      }
    }
    case 'BarList': {
      const list = await frame.list('rows', block.rows)
      if (!frame.ok)
        return { block: 'BarList', ...done('degraded'), table: { columns: [block.label, block.value], rows: [] } }
      const rows = elements(list).flatMap((row) => {
        const value = number(inRow(row, block.value))
        return value === null ? [] : [{ label: orNull(inRow(row, block.label)), value }]
      })
      return {
        block: 'BarList',
        ...done('ok'),
        ...(block.unit === undefined ? {} : { unit: block.unit }),
        rows: rows.slice(0, block.limit ?? rows.length),
      }
    }
    case 'Lines': {
      const lists = await Promise.all(block.series.map((series) => frame.list(series.label, series.points)))
      const series = block.series.map((one, i) => ({
        label: one.label,
        points: elements(lists[i] as Bound).flatMap((row) => {
          const y = number(inRow(row, one.y))
          return y === null ? [] : [{ x: orNull(inRow(row, one.x)), y }]
        }),
      }))
      if (!frame.ok) {
        const resolved = block.series.flatMap((one, i) => (lists[i]?.status === 'ok' ? [series[i]] : []))
        return {
          block: 'Lines',
          ...done('degraded'),
          table: {
            columns: ['series', 'x', 'y'],
            rows: resolved.flatMap((one) =>
              one ? one.points.map((point): ViewScalar[] => [one.label, point.x, point.y]) : [],
            ),
          },
        }
      }
      return { block: 'Lines', ...done('ok'), series }
    }
    case 'Heatmap': {
      const list = await frame.list('cells', block.cells)
      if (!frame.ok)
        return { block: 'Heatmap', ...done('degraded'), table: { columns: [block.x, block.y, block.value], rows: [] } }
      const cells = elements(list).flatMap((row) => {
        const value = number(inRow(row, block.value))
        return value === null ? [] : [{ x: orNull(inRow(row, block.x)), y: orNull(inRow(row, block.y)), value }]
      })
      return { block: 'Heatmap', ...done('ok'), cells }
    }
    case 'DataTable': {
      const list = await frame.list('rows', block.rows)
      const columns = block.columns.map((column) => column.title)
      if (!frame.ok) return { block: 'DataTable', ...done('degraded'), table: { columns, rows: [] } }
      const rows = elements(list)
        .slice(0, block.limit ?? 200)
        .map((row) => block.columns.map((column) => orNull(inRow(row, column.path))))
      return { block: 'DataTable', ...done('ok'), columns, rows }
    }
    case 'ChainView': {
      const chain = await frame.whole('chain', block.chain)
      if (!frame.ok) return { block: 'ChainView', ...done('degraded'), table: frame.table }
      return {
        block: 'ChainView',
        ...done('ok'),
        chain: (chain.status === 'ok' ? chain.value : undefined) as ChainModel,
      }
    }
  }
}

/**
 * The blocks of a spec with every binding resolved. Blocks resolve side by side and never see each other's failures; a read
 * that several bindings share (the same read and arguments) runs once.
 */
export async function resolveBlocks(spec: ViewSpec, read: ViewReader): Promise<ResolvedBlock[]> {
  const answers = new Map<string, Promise<ReadResult>>()
  const bound = async (binding: ViewBinding): Promise<Bound> => {
    if (!isReadId(binding.read)) {
      return { status: 'read_failed', detail: `${binding.read} is not a read a view may bind to` }
    }
    const args = binding.args ?? {}
    const id = JSON.stringify([binding.read, Object.entries(args).sort(([a], [b]) => a.localeCompare(b))])
    let answer = answers.get(id)
    if (!answer) {
      answer = read(binding.read, args).catch((error: unknown): ReadResult => ({
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      }))
      answers.set(id, answer)
    }
    const got = await answer
    if (!got.ok) return { status: 'read_failed', detail: got.detail }
    const found = pick(got.value, binding.path ?? '')
    return found.ok ? { status: 'ok', value: found.value } : { status: 'no_such_path', detail: found.detail }
  }
  return Promise.all(spec.blocks.map((block) => resolveBlock(block, bound)))
}
