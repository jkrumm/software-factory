import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  checkView,
  checkViewText,
  nearestRead,
  templateNames,
  VIEW_READ_IDS,
  type ViewProblem,
} from '../src/view-spec.ts'

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dir, 'fixtures', 'view', `${name}.json`), 'utf8')

const spec = (...blocks: unknown[]) => ({ version: 1, title: 'a view', blocks })
const done = (path: string) => ({ read: 'read.done', path })

/** the problem a check names at a path, or fails the test */
function at(found: ReturnType<typeof checkView>, path: string): ViewProblem {
  if (found.ok) throw new Error('expected problems, the spec passed')
  const hit = found.problems.find((problem) => problem.path.join('.') === path)
  if (!hit) throw new Error(`no problem at ${path}: ${found.problems.map((p) => p.path.join('.')).join(', ')}`)
  return hit
}

describe('a valid view', () => {
  test('the fixture passes: every block of the catalogue but Heatmap, bound to real reads', () => {
    const found = checkViewText(fixture('valid'))
    expect(found.ok).toBe(true)
    if (found.ok) {
      expect(found.spec.blocks.map((block) => block.block)).toEqual([
        'Headline',
        'StatRow',
        'Lines',
        'BarList',
        'DataTable',
        'ChainView',
        'Text',
      ])
    }
  })

  test('a Heatmap binds a list and three paths in its rows', () => {
    const heat = {
      block: 'Heatmap',
      cells: { read: 'read.flow-trend', path: 'buckets' },
      x: 'at',
      y: 'running.avg',
      value: 'running.peak',
    }
    expect(checkView(spec(heat)).ok).toBe(true)
  })

  test('a path parameter is an argument, and an argument may be a number', () => {
    const stat = {
      label: 'Median',
      value: { read: 'plan.stats', args: { name: 'free-planning-poker', days: 14 }, path: 'medianFiledToClosedHours' },
    }
    expect(checkView(spec({ block: 'StatRow', stats: [stat] })).ok).toBe(true)
  })

  test('a doubled brace is a brace, not a figure', () => {
    expect(checkView(spec({ block: 'Text', text: 'Written as {{share}}' })).ok).toBe(true)
  })
})

describe('a broken view', () => {
  test('an unknown block names the catalogue', () => {
    const found = checkView(spec({ block: 'Pie', slices: [] }))
    const problem = at(found, 'blocks.0.block')
    expect(problem.message).toContain('unknown block "Pie"')
    expect(problem.hint).toContain('BarList')
  })

  test('an unknown read names the nearest one on the list', () => {
    const found = checkView(
      spec({ block: 'StatRow', stats: [{ label: 'x', value: { read: 'read.kpi', path: 'days' } }] }),
    )
    const problem = at(found, 'blocks.0.stats.0.value.read')
    expect(problem.message).toContain('unknown read "read.kpi"')
    expect(problem.hint).toContain('nearest: read.kpis')
  })

  test('a read that is no read at all still gets a nearest one', () => {
    expect(nearestRead('kpis.get')).toBe('read.kpis')
    expect(nearestRead('flow.trend')).toBe('read.flow-trend')
    expect(VIEW_READ_IDS).toContain(nearestRead('anything at all'))
  })

  test('bad arguments are parsed against the read query schema', () => {
    const bind = (args: Record<string, string | number | boolean>) =>
      checkView(spec({ block: 'StatRow', stats: [{ label: 'x', value: { read: 'read.kpis', args, path: 'days' } }] }))
    expect(at(bind({ days: 400 }), 'blocks.0.stats.0.value.args.days').message).toContain('1 to 90')
    expect(at(bind({ window: '7d' }), 'blocks.0.stats.0.value.args.window').hint).toContain('days')
    const bare = checkView(
      spec({ block: 'StatRow', stats: [{ label: 'x', value: { read: 'plan.stats', path: 'days' } }] }),
    )
    expect(at(bare, 'blocks.0.stats.0.value.args').message).toContain('needs the argument name')
  })

  test('a bad path names the segment and the nearest field', () => {
    const found = checkView(spec({ block: 'StatRow', stats: [{ label: 'x', value: done('totals.shiped') }] }))
    const problem = at(found, 'blocks.0.stats.0.value.path')
    expect(problem.message).toContain('no shiped')
    expect(problem.hint).toBe('nearest: shipped')
  })

  test('a template naming an unbound figure is refused, and so is a bound figure it never uses', () => {
    const bind = { shipped: done('totals.shipped'), extra: done('totals.dropped') }
    const found = checkView(spec({ block: 'Headline', text: '{shipped} shipped, {share} of them product', bind }))
    expect(at(found, 'blocks.0.text').message).toContain('{share} names no binding')
    expect(at(found, 'blocks.0.bind.extra').message).toContain('not used')
  })

  test('a figure is a number, text or flag, never a list or an object', () => {
    const stats = [
      { label: 'x', value: done('totals') },
      { label: 'y', value: { read: 'read.kpis', path: 'kpis' } },
    ]
    const found = checkView(spec({ block: 'StatRow', stats }))
    expect(at(found, 'blocks.0.stats.0.value.path').message).toContain('an object, not a figure')
    expect(at(found, 'blocks.0.stats.1.value.path').message).toContain('a list, not a figure')
  })

  test('a block that draws rows binds a list and finds its row paths', () => {
    const rows = checkView(spec({ block: 'BarList', rows: done('totals'), label: 'a', value: 'b' }))
    expect(at(rows, 'blocks.0.rows.path').message).toContain('not a list')
    const fields = checkView(
      spec({ block: 'BarList', rows: { read: 'read.kpis', path: 'kpis' }, label: 'label', value: 'valeu' }),
    )
    expect(at(fields, 'blocks.0.value').hint).toBe('nearest: value')
  })

  test('a ChainView draws the whole answer of read.chain', () => {
    const other = checkView(spec({ block: 'ChainView', chain: { read: 'read.done' } }))
    expect(at(other, 'blocks.0.chain.read').message).toContain('read.chain')
    const pathed = checkView(spec({ block: 'ChainView', chain: { read: 'read.chain', path: 'nodes' } }))
    expect(at(pathed, 'blocks.0.chain.path').message).toContain('no path')
  })

  test('a stray brace and a wrong shape are problems at their path', () => {
    expect(at(checkView(spec({ block: 'Text', text: 'one } two' })), 'blocks.0.text').message).toContain('with no')
    expect(at(checkView(spec({ block: 'StatRow', stats: [] })), 'blocks.0.stats').message).toContain('>=1')
    expect(at(checkView(spec({ block: 'Text', text: 'x', colour: 'red' })), 'blocks.0.colour').message).toBe(
      'unknown key colour',
    )
    expect(at(checkView({ version: 2, title: 'x', blocks: [{ block: 'Text', text: 'x' }] }), 'version')).toBeDefined()
  })

  test('one block does not hide the problems of another', () => {
    const found = checkViewText(fixture('broken'))
    if (found.ok) throw new Error('the broken fixture passed')
    expect(found.problems.map((problem) => problem.path.join('.'))).toEqual([
      'blocks.0.text',
      'blocks.1.stats.0.value.read',
      'blocks.2.rows.args.days',
      'blocks.2.value',
      'blocks.3.stats.0.value.path',
      'blocks.4.block',
    ])
  })

  test('text that is not JSON, and a document that is not an object', () => {
    expect(checkViewText('{ nope').ok).toBe(false)
    expect(checkView([]).ok).toBe(false)
    expect(checkView(spec()).ok).toBe(false)
  })
})

describe('templateNames', () => {
  test('lists the figures in order and flags what opens or closes nothing', () => {
    expect(templateNames('{a} of {b}, {a} again')).toEqual({ names: ['a', 'b', 'a'], stray: [] })
    expect(templateNames('{} and {not a name} and {open').stray).toHaveLength(3)
  })
})
