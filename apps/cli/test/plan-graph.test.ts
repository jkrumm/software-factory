import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { PlanGraphModel } from '@software-factory/contract'
import { PlanFile, parseYamlText } from '@software-factory/contract/plan'
import { liveGraph, planGraph, planSvg } from '../src/plan-graph.ts'
import { run } from '../src/run.ts'

const FIXTURES = join(import.meta.dir, 'fixtures')
const ELYSIA = join(FIXTURES, 'elysia-plan.yaml')
const GOLDEN = join(FIXTURES, 'elysia-plan.svg')
const FOLDER = join(FIXTURES, 'plan-graph', 'docs', 'plan')
const HEX = /#[0-9a-f]{3,8}\b(?![^<]*<\/)/i

async function cli(argv: string[], stdin = '', env: Record<string, string> = {}) {
  let out = ''
  let err = ''
  const code = await run(argv, {
    env,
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
    expect(graph.edges.map((edge) => [edge.from, edge.to, edge.kind, edge.external])).toEqual([
      ['a', 'b', 'needs', false],
      ['other:schema', 'b', 'needs', true],
      ['a', 'c', 'after', false],
      ['b', 'c', 'after', false],
    ])
    const svg = planSvg(graph)
    expect(svg).toContain('class="edge needs crit"')
    expect(svg).toContain('class="edge ext needs"')
    expect(svg).toContain('>other:schema</text>')
    expect(svg).toContain('class="glyph clock"')
    expect(svg).toContain('class="glyph owner"')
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

/** An open node of the live read. */
const live = (key: string, extra: Partial<PlanGraphModel['nodes'][number]> = {}) => ({
  id: `row:app:${key}`,
  key,
  repo: 'app',
  title: key,
  short: key,
  issue: null,
  state: 'row',
  closed: false,
  outcome: null,
  closedAt: null,
  seat: null,
  root: null,
  gates: [],
  minutes: 30,
  ...extra,
})
const wait = (from: string, to: string, extra: Partial<PlanGraphModel['edges'][number]> = {}) => ({
  from: `row:app:${from}`,
  to: `row:app:${to}`,
  kind: 'needs' as const,
  days: null,
  held: false,
  satisfied: false,
  ...extra,
})

const MODEL = PlanGraphModel.parse({
  at: '2026-12-08T00:00:00.000Z',
  plan: 'app/tables',
  nodes: [
    live('dropped', { id: 'row:app:dropped', issue: 4, state: 'closed', closed: true, outcome: 'dropped' }),
    live('behind', {
      root: { class: 'held', why: 'broken edge: #4 closed dropped', ref: 'issue_4', since: null, gate: null },
      seat: { tier: 'opus', effort: null },
    }),
    live('later', { root: { class: 'work', why: 'row to be filed', ref: 'row:app:later', since: null, gate: null } }),
  ],
  edges: [wait('dropped', 'behind', { held: true }), wait('behind', 'later')],
  critical: ['row:app:behind', 'row:app:later'],
  chunks: {},
})

describe('factory plan graph on a folder and the live chain', () => {
  test('eight rows in three plans: each edge kind has its stroke class, each gate kind its glyph', async () => {
    const result = await cli(['plan', 'graph', FOLDER])
    expect(result.err).toBe('')
    expect(result.code).toBe(0)
    const svg = result.out
    expect(svg.match(/<g class="card /g)).toHaveLength(7)
    for (const kind of ['after', 'needs', 'follows', 'supersedes']) {
      expect(svg).toMatch(new RegExp(`class="edge ${kind}( crit)?"`))
      expect(svg).toContain(kind === 'after' ? '.edge{' : `.edge.${kind}{`)
    }
    for (const glyph of ['clock', 'owner', 'release', 'pr']) expect(svg).toContain(`class="glyph ${glyph}"`)
    expect(svg).not.toMatch(HEX)
  })

  test('one plan of a folder draws its rows, with a stub for a wait on another plan', async () => {
    const result = await cli(['plan', 'graph', join(FOLDER, 'tools'), '--format', 'json'])
    const graph = JSON.parse(result.out)
    expect(graph.nodes.map((node: { key: string }) => node.key)).toEqual(['adopt', 'package'])
    expect(graph.edges.map((edge: { from: string; external: boolean }) => [edge.from, edge.external])).toEqual([
      ['screen', true],
      ['package', false],
    ])
  })

  test('a broken needs edge is cracked, the held node names its root class, a closed one is filled', () => {
    const svg = planSvg(liveGraph(MODEL, { critical: false }))
    expect(svg).toContain('class="edge needs broken"')
    expect(svg).toContain('class="crack"')
    expect(svg).toContain('<tspan class="root">held</tspan>')
    expect(svg).not.toContain('>work</tspan>')
    expect(svg).toContain('class="card seat-lead closed"')
    expect(svg).toContain('>#4 lead</text>')
    expect(svg).not.toContain(' crit"')
    expect(svg).not.toMatch(HEX)
  })

  test('--live reads the plan from the server, and --critical marks the longest remaining chain', async () => {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) =>
        new URL(request.url).search === '?plan=app%2Ftables'
          ? Response.json(MODEL)
          : Response.json({ error: 'no plan', code: 'not_found' }, { status: 404 }),
    })
    const env = { FACTORY_URL: `http://127.0.0.1:${server.port}`, FACTORY_TOKEN: 'test-token-0123456789' }
    try {
      const result = await cli(['plan', 'graph', 'app/tables', '--live', '--critical'], '', env)
      expect(result.err).toBe('')
      expect(result.out).toContain('class="edge needs crit"')
      expect(result.out.match(/<g class="card [^"]*crit"/g)).toHaveLength(2)
      const missing = await cli(['plan', 'graph', 'app/none', '--live'], '', env)
      expect(missing.code).not.toBe(0)
      expect(missing.out).toBe('')
    } finally {
      await server.stop(true)
    }
  })

  test('125 nodes render in under two seconds', () => {
    const nodes = Array.from({ length: 125 }, (_, i) => live(`row-${i}`, { repo: `repo-${i % 7}` }))
    const edges = nodes.slice(1).map((_, i) => wait(`row-${i}`, `row-${i + 1}`))
    const started = performance.now()
    planSvg(liveGraph({ ...MODEL, nodes, edges, critical: nodes.map((node) => node.id) }, { critical: true }))
    expect(performance.now() - started).toBeLessThan(2000)
  })
})
