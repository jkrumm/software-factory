import { describe, expect, test } from 'bun:test'
import { type ChainModel, type ChainNode, ResolvedView } from '@software-factory/contract'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ViewDocument } from '../src/components/view/document.tsx'
import { lineRows, tableOf, xValues } from '../src/lib/view.ts'

const binding = (label: string, status: 'ok' | 'no_such_path' | 'read_failed' = 'ok', detail?: string) => ({
  label,
  read: 'read.roadmap',
  path: 'fleet.shipped7d',
  status,
  ...(detail ? { detail } : {}),
})

const node = (id: string, title: string): ChainNode => ({
  id,
  kind: 'issue',
  repo: 'software-factory',
  title,
  short: title,
  state: 'waiting',
  stands: null,
  planned: 'issue',
  issueKind: 'feature',
  since: null,
  waitReason: null,
  notBefore: null,
  seat: null,
})

const chain: ChainModel = {
  at: '2026-12-09T12:00:00.000Z',
  nodes: [node('issue:1', 'Blocker'), node('issue:2', 'Waiter')],
  edges: [{ from: 'issue:2', to: 'issue:1', closed: false }],
  blocking: {},
}

const resolved = (blocks: unknown[]) =>
  ResolvedView.parse({
    artifact: 'artifact_view',
    revision: 1,
    version: 1,
    title: 'Planned against upkeep',
    resolvedAt: '2026-12-09T12:00:00.000Z',
    blocks,
  })

const draw = (blocks: unknown[]) => renderToStaticMarkup(createElement(ViewDocument, { view: resolved(blocks) }))

describe('a view opened', () => {
  test('a Headline and a Text show the sentences the server filled', () => {
    const html = draw([
      {
        block: 'Headline',
        status: 'ok',
        bindings: [binding('shipped')],
        text: 'The factory shipped 437 Issues in 7 days.',
      },
      { block: 'Text', status: 'ok', bindings: [], text: 'First paragraph.\n\nSecond paragraph.' },
    ])
    expect(html).toContain('The factory shipped 437 Issues in 7 days.')
    expect(html).toContain('<p>First paragraph.</p>')
    expect(html).toContain('<p>Second paragraph.</p>')
  })

  test('a StatRow shows each label with its figure and unit', () => {
    const html = draw([
      {
        block: 'StatRow',
        status: 'ok',
        bindings: [binding('Shipped'), binding('Planned')],
        stats: [
          { label: 'Shipped', value: 437, unit: 'Issues' },
          { label: 'Planned share', value: 0.48 },
        ],
      },
    ])
    expect(html).toContain('Shipped')
    expect(html).toContain('437')
    expect(html).toContain('Planned share')
    expect(html).toContain('0.48')
  })

  test('a BarList shows its title and a row per element, ranked largest first', () => {
    const html = draw([
      {
        block: 'BarList',
        status: 'ok',
        title: 'Planned ships',
        bindings: [binding('rows')],
        rows: [
          { label: 'argo', value: 55 },
          { label: 'software-factory', value: 210 },
        ],
      },
    ])
    expect(html).toContain('Planned ships')
    // ranked largest first, though the read gave the smaller one first
    expect(html.indexOf('software-factory')).toBeLessThan(html.indexOf('argo'))
    expect(html).toContain('210')
  })

  test('Lines and a Heatmap draw in a chart card under their title', () => {
    const html = draw([
      {
        block: 'Lines',
        status: 'ok',
        title: 'Planned per day',
        bindings: [binding('planned')],
        series: [
          {
            label: 'software-factory',
            points: [
              { x: '2026-12-03', y: 8 },
              { x: '2026-12-04', y: 12 },
            ],
          },
        ],
      },
      {
        block: 'Heatmap',
        status: 'ok',
        title: 'Upkeep by day',
        bindings: [binding('cells')],
        cells: [
          { x: '2026-12-03', y: 'argo', value: 3 },
          { x: '2026-12-04', y: 'argo', value: 9 },
        ],
      },
    ])
    expect(html).toContain('Planned per day')
    expect(html).toContain('Upkeep by day')
    // the chart itself is drawn, named by its title, and the table of its data carries the series
    expect(html).toContain('aria-label="Planned per day"')
    expect(html).toContain('aria-label="Upkeep by day"')
    expect(html).toContain('software-factory')
  })

  test('a DataTable shows its columns and rows', () => {
    const html = draw([
      {
        block: 'DataTable',
        status: 'ok',
        title: 'Per product',
        bindings: [binding('rows')],
        columns: ['Product', 'Shipped'],
        rows: [
          ['argo', 106],
          ['basalt', 389],
        ],
      },
    ])
    expect(html).toContain('Per product')
    expect(html).toContain('Product')
    expect(html).toContain('Shipped')
    expect(html).toContain('argo')
    expect(html).toContain('389')
  })

  test('a ChainView draws the Work page graph over the answer', () => {
    const html = draw([{ block: 'ChainView', status: 'ok', title: 'What waits', bindings: [binding('chain')], chain }])
    expect(html).toContain('What waits')
    expect(html).toContain('1 links block')
  })

  test('a failed binding shows the plain table the server sent and says which read failed, with no block of its own', () => {
    const html = draw([
      {
        block: 'BarList',
        status: 'degraded',
        title: 'Dollars by origin',
        bindings: [binding('rows', 'read_failed', 'no such read: read.cost')],
        table: { columns: ['binding', 'status'], rows: [['rows', 'read_failed']] },
      },
      { block: 'Headline', status: 'ok', bindings: [], text: 'The next block is unaffected.' },
    ])
    expect(html).toContain('data-block-status="degraded"')
    expect(html).toContain('Dollars by origin')
    expect(html).toContain('read_failed')
    expect(html).toContain('the read failed')
    expect(html).toContain('no such read: read.cost')
    // no ranked list is drawn from what did not resolve
    expect(html).not.toContain('Ranking')
    expect(html).toContain('The next block is unaffected.')
  })

  test('an ok block that arrives without its own fields falls back to the table, never to an empty chart', () => {
    const html = draw([{ block: 'Lines', status: 'ok', title: 'Missing', bindings: [binding('s')] }])
    expect(html).toContain('data-block-status="degraded"')
  })
})

describe('the shapes a block is drawn from', () => {
  test('a day text is a date, a number a number, anything else the text', () => {
    expect(xValues(['2026-12-03', '2026-12-04'])[0]).toBeInstanceOf(Date)
    expect(xValues([1, 2])).toEqual([1, 2])
    expect(xValues(['2026-12-03', 'mon'])).toEqual(['2026-12-03', 'mon'])
  })

  test('series are one row per x, a missing point left out of its series', () => {
    const rows = lineRows([
      {
        points: [
          { x: '2026-12-04', y: 2 },
          { x: '2026-12-03', y: 1 },
        ],
      },
      { points: [{ x: '2026-12-04', y: 7 }] },
    ])
    expect(rows.map((r) => r.s0)).toEqual([1, 2])
    expect(rows.map((r) => r.s1)).toEqual([undefined, 7])
  })

  test('numbers on x stay numbers and sort across series; a point with no x is left out', () => {
    const rows = lineRows([
      {
        points: [
          { x: 1, y: 1 },
          { x: 3, y: 3 },
          { x: null, y: 9 },
        ],
      },
      { points: [{ x: 2, y: 2 }] },
    ])
    expect(rows.map((r) => r.x)).toEqual([1, 2, 3])
    expect(rows.map((r) => r.s0)).toEqual([1, undefined, 3])
  })

  test('a column of figures is a number column; a gap makes it text, never a zero', () => {
    const { columns, rows } = tableOf(
      ['a', 'b'],
      [
        [1, 1],
        [2, null],
      ],
    )
    expect(columns.map((c) => c.numeric)).toEqual([true, false])
    expect(rows[1]?.t1).toBe('–')
  })
})
