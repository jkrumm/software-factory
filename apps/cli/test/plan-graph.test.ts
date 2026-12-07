import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { PlanFile, parseYamlText } from '@software-factory/contract/plan'
import { planGraph, planSvg } from '../src/plan-graph.ts'
import { run } from '../src/run.ts'

const FIXTURES = join(import.meta.dir, 'fixtures')
const ELYSIA = join(FIXTURES, 'elysia-plan.yaml')
const GOLDEN = join(FIXTURES, 'elysia-plan.svg')

async function cli(argv: string[], stdin = '') {
  let out = ''
  let err = ''
  const code = await run(argv, {
    env: {},
    out: (text) => {
      out += text
    },
    err: (text) => {
      err += text
    },
    stdin: () => Promise.resolve(stdin),
    readFile: (path) => Bun.file(path).text(),
  })
  return { code, out, err }
}

const planOf = (rows: unknown[]) => PlanFile.parse({ version: 1, rows })
const row = (key: string, extra: Record<string, unknown> = {}) => ({ key, title: key, facts: {}, ...extra })

async function elysia() {
  const yaml = parseYamlText(await Bun.file(ELYSIA).text())
  if (!yaml.ok) throw new Error(yaml.message)
  return planGraph(PlanFile.parse(yaml.value), 'software-factory')
}

describe('factory plan graph', () => {
  test('the Elysia fixture draws its golden SVG, with no hex colour and no external reference', async () => {
    const result = await cli(['plan', 'graph', ELYSIA])
    expect(result.code).toBe(0)
    expect(result.err).toBe('')
    expect(result.out).toBe(await Bun.file(GOLDEN).text())
    expect(result.out).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(result.out).not.toMatch(/href|url\(|@import/)
    // Inlined in a page, every style selector stays inside the graph.
    const style = /<style>(.*)<\/style>/.exec(result.out)?.[1] ?? ''
    const selectors = [...style.matchAll(/([^{}]+)\{/g)].flatMap((rule) => rule[1]?.split(/,(?![^(]*\))/) ?? [])
    expect(selectors.filter((selector) => !selector.startsWith('.plan-graph'))).toEqual([])
    expect(result.out.match(/class="lane"/g)).toHaveLength(10)
    expect(result.out.match(/class="glyph free"/g)).toHaveLength(3)
  })

  test('ten lanes, three free rows and the four-row chain', async () => {
    const graph = await elysia()
    expect(new Set(graph.nodes.map((node) => node.lane)).size).toBe(10)
    expect(graph.free).toEqual(['es2-guide', 'es2-home', 'es2-fpp'])
    expect(graph.crit).toEqual(['es2-guide', 'es2-pilot', 'es2-argo-bump', 'es2-argo-adopt'])
    expect(graph.depth).toBe(3)
    expect(graph.edges.filter((edge) => edge.crit)).toHaveLength(3)
  })

  test('json carries the nodes, the edges, the depth, the chain and the free rows', async () => {
    const result = await cli(['plan', 'graph', ELYSIA, '--format', 'json'])
    expect(JSON.parse(result.out)).toEqual(await elysia())
  })

  test('seats follow plan check, and a filed seat is marked as set', () => {
    const light = { what: 'src/a.ts', acceptance: '`make check` passes', not: 'nothing' }
    const svg = planSvg(
      planGraph(
        planOf([
          row('by-list', { facts: light }),
          row('short'),
          row('big', { seat: { tier: 'opus', effort: 'high', why: 'hard' } }),
        ]),
        'p',
      ),
    )
    expect(svg).toContain('class="card seat-light"')
    expect(svg).toContain('class="card seat-lead"')
    expect(svg).toContain('class="card seat-opus seat-set"')
  })

  test('shipped edges, foreign rows, dates, gates and text that needs escaping', () => {
    const graph = planGraph(
      planOf([
        row('a'),
        row('b', { after: ['p:a', 'other:schema'], after_needs: 'shipped', after_days: 2, checkpoint: 'gate' }),
        row('c', { repo: 'x', after: ['a', 'b'] }),
        { key: 'a-very-long-key-that-goes-on-and-on', issue: 7 },
      ]),
      'p',
    )
    expect(graph.edges.map((edge) => [edge.from, edge.to, edge.needs, edge.external])).toEqual([
      ['a', 'b', 'shipped', false],
      ['other:schema', 'b', 'shipped', true],
      ['a', 'c', 'closed', false],
      ['b', 'c', 'closed', false],
    ])
    const svg = planSvg(graph)
    expect(svg).toContain('class="edge shipped crit"')
    expect(svg).toContain('class="edge ext shipped"')
    expect(svg).toContain('>other:schema</text>')
    expect(svg).toContain('class="glyph clock"')
    expect(svg).toContain('class="glyph gate"')
    expect(svg).toContain('>a-very-long-key-that-goes-o…</text>')
    expect(planSvg(planGraph(planOf([row('a')]), '<plan>'))).toContain('>&lt;plan&gt;</text>')
  })

  test('a cycle through an own-project ref still draws', () => {
    const graph = planGraph(planOf([row('a', { after: ['p:b'] }), row('b', { after: ['a'] })]), 'p')
    expect(graph.nodes).toHaveLength(2)
  })

  test('a 60-row plan renders in under a second', () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      row(`row-${i}`, { repo: `repo-${i % 7}`, ...(i > 0 ? { after: [`row-${i - 1}`] } : {}) }),
    )
    const started = performance.now()
    planSvg(planGraph(planOf(rows), 'p'))
    expect(performance.now() - started).toBeLessThan(1000)
  })

  test('a broken file exits 2 with its line; an empty plan draws', async () => {
    const broken = await cli(['plan', 'graph', '-'], 'version: 1\nrows:\n  - key: a\n')
    expect(broken.code).toBe(2)
    expect(broken.out).toBe('')
    expect(broken.err).toContain('<stdin>:3:')
    const empty = await cli(['plan', 'graph', '-'], 'version: 1\nrows: []\n')
    expect(empty.code).toBe(0)
    expect(empty.out).toStartWith('<svg ')
    expect((await cli(['plan', 'graph', ELYSIA, '--format', 'plain'])).code).toBe(2)
  })
})
