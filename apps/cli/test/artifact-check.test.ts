import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { VIEW_READS } from '@software-factory/contract'
import { OPERATIONS } from '../src/generated/operations.ts'
import { run } from '../src/run.ts'

const FIXTURES = join(import.meta.dir, '..', '..', '..', 'packages', 'contract', 'test', 'fixtures', 'view')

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

describe('factory artifact check', () => {
  test('a valid spec exits 0', async () => {
    const result = await cli(['artifact', 'check', join(FIXTURES, 'valid.json')])
    expect(result.code).toBe(0)
    expect(result.out).toContain('ok: ')
    expect(result.out).toContain('7 blocks')
  })

  test('a broken spec exits 2 and prints every problem with its path and the nearest read', async () => {
    const path = join(FIXTURES, 'broken.json')
    const result = await cli(['artifact', 'check', path])
    expect(result.code).toBe(2)
    expect(result.out).toContain(`${path}: blocks.0.text: {share} names no binding`)
    expect(result.out).toContain('blocks.1.stats.0.value.read: unknown read "read.kpi"')
    expect(result.out).toContain('nearest: read.kpis')
    expect(result.out).toContain('blocks.3.stats.0.value.path')
    expect(result.out.split('\n').filter((line) => line.startsWith(path)).length).toBe(6)
  })

  test('--format json carries the paths as data', async () => {
    const result = await cli(['artifact', 'check', join(FIXTURES, 'broken.json'), '--format', 'json'])
    expect(result.code).toBe(2)
    const body = JSON.parse(result.out) as { ok: boolean; errors: { path: string; hint?: string }[] }
    expect(body.ok).toBe(false)
    expect(body.errors.map((error) => error.path)).toContain('blocks.2.rows.args.days')
  })

  test('a spec on stdin, a missing file and a missing argument', async () => {
    expect(
      (await cli(['artifact', 'check', '-'], '{"version":1,"title":"t","blocks":[{"block":"Text","text":"x"}]}')).code,
    ).toBe(0)
    expect((await cli(['artifact', 'check', '-'], 'nope')).out).toContain('<stdin>: (spec): not JSON')
    expect((await cli(['artifact', 'check', join(FIXTURES, 'absent.json')])).code).toBe(2)
    expect((await cli(['artifact', 'check'])).code).toBe(2)
  })
})

describe('the ship split of a chosen window', () => {
  const lines = (args: Record<string, unknown>, path = 'projects.0.days') =>
    JSON.stringify({
      version: 1,
      title: 'planned against upkeep',
      blocks: [
        {
          block: 'Lines',
          title: 'Planned ships per day',
          series: [{ label: 'Planned', points: { read: 'read.ship-split', args, path }, x: 'day', y: 'planned' }],
        },
      ],
    })

  test('a Lines block binds read.ship-split with days 14 and passes', async () => {
    const result = await cli(['artifact', 'check', '-'], lines({ days: 14 }))
    expect(result.out).toContain('ok: ')
    expect(result.code).toBe(0)
  })

  test('a window past 31 days is refused with its path', async () => {
    const result = await cli(['artifact', 'check', '-'], lines({ days: 32 }))
    expect(result.code).toBe(2)
    expect(result.out).toContain('read.ship-split args: days')
  })
})

describe('the list of reads a view may bind to', () => {
  test('every read is a GET of the generated CLI, with its answer and the arguments it takes', () => {
    for (const [id, read] of Object.entries(VIEW_READS)) {
      const op = OPERATIONS.find((candidate) => candidate.operationId === id)
      if (!op) throw new Error(`${id} is not an operation of the server`)
      expect(op.method).toBe('GET')
      expect(op.responses[200]).toBe(read.answer)
      expect([...op.pathParams].sort()).toEqual([...read.params].sort())
      expect([...op.queryParams].sort()).toEqual(Object.keys(read.query.shape).sort())
    }
  })
})
