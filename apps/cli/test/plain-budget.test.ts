import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { type ChainModel, NeedsModel } from '@software-factory/contract'
import { OPERATION_EXTENSIONS } from '../src/filing.ts'
import { OPERATIONS } from '../src/generated/operations.ts'
import { chainPlain } from '../src/plain-forms.ts'
import { capPlain, PLAIN_LIMIT, plain } from '../src/output.ts'
import { run } from '../src/run.ts'

/** What a plain read may print, in bytes, by command. 8,192 is the cap; a digest read holds 2,048. */
const BUDGETS: Readonly<Record<string, number>> = {
  'read chain': PLAIN_LIMIT,
  'read needs': 2048,
}

/** The line that ends a cut answer is not counted in the budget; it is one line. */
const NARROWING_LINE_MAX = 200

const needsFixture = (): unknown =>
  NeedsModel.parse(JSON.parse(readFileSync(new URL('./fixtures/needs-one-errand.json', import.meta.url), 'utf8')))

/** Several hundred nodes and edges: 110 KB or more once it is plain. */
function chainFixture(): ChainModel {
  const nodes = Array.from({ length: 400 }, (_, i) => ({
    id: `issue_${3000 + i}`,
    kind: 'issue' as const,
    repo: 'example-app',
    title: `Change number ${i}: a title of the length the real ones have, with a few more words`,
    short: `Change number ${i}`,
    state: 'queued',
    planned: null,
    issueKind: 'feature' as const,
    since: '2026-12-01T10:00:00.000Z',
    waitReason: null,
    notBefore: null,
    seat: null,
  }))
  const edges = nodes.slice(1).map((node, i) => ({ from: node.id, to: nodes[i]?.id ?? '', closed: false }))
  return { at: '2026-12-06T12:00:00.000Z', nodes, edges, blocking: {} }
}

const FIXTURES: Readonly<Record<string, () => unknown>> = {
  'read chain': chainFixture,
  'read needs': needsFixture,
}

const bytes = (text: string): number => new TextEncoder().encode(text).length

const writtenPlain = (command: string, data: unknown): string => {
  const op = OPERATIONS.find((one) => one.command.join(' ') === command)
  if (!op) throw new Error(`no command ${command}`)
  return OPERATION_EXTENSIONS[op.operationId]?.plain?.(data, {}) ?? plain(data)
}

describe('plain read budgets', () => {
  test('every budget names a read with a fixture', () => {
    expect(Object.keys(BUDGETS).sort()).toEqual(Object.keys(FIXTURES).sort())
    for (const command of Object.keys(BUDGETS)) {
      expect(OPERATIONS.some((op) => op.command.join(' ') === command)).toBe(true)
    }
  })

  test('every plain read stays inside its budget on its fixture', () => {
    for (const [command, budget] of Object.entries(BUDGETS)) {
      const op = OPERATIONS.find((one) => one.command.join(' ') === command)
      const narrow = op ? OPERATION_EXTENSIONS[op.operationId]?.narrow : undefined
      const out = capPlain(writtenPlain(command, FIXTURES[command]?.()), { narrow })
      expect(bytes(out)).toBeLessThanOrEqual(budget + NARROWING_LINE_MAX)
      if (budget < PLAIN_LIMIT) expect(bytes(out)).toBeLessThanOrEqual(budget)
    }
  })

  test('read needs prints a gate’s question whole, and each answer with what it does', () => {
    const needs = needsFixture() as NeedsModel
    const question = `Should reviews run on the cheap seat for a week, ${'and so on, '.repeat(6)}or not?`
    const gate = { question, default: 'run it', answers: [{ answer: 'run it', does: 'the trial runs' }] }
    const item = { ...needs.items[0], kind: 'gate', id: 'gate_5', gate, defaultAt: '2027-01-15T00:00:00.000Z' }
    const out = writtenPlain('read needs', { ...needs, items: [item] })
    expect(out).toContain(`asks\tgate_5\t${question}\n`)
    expect(out).toContain('answer\tgate_5\trun it\tdefault 2027-01-15\tthe trial runs\n')
  })

  test('read needs is a digest under 1,900 bytes on its fixture', () => {
    expect(bytes(writtenPlain('read needs', needsFixture()))).toBeLessThan(1900)
  })
})

describe('capPlain', () => {
  test('text at or under the limit is returned as it is', () => {
    expect(capPlain('a\nb', { limit: 3 })).toBe('a\nb')
  })

  test('over the limit it is cut at a line boundary and ends with the narrowing line', () => {
    const text = ['aaaa', 'bbbb', 'cccc'].join('\n')
    expect(capPlain(text, { limit: 10, narrow: '--repo' })).toBe(
      'aaaa\nbbbb\n0 KB in all: narrow with --repo, or --all',
    )
  })

  test('without a hint it says how to print it in full; a first line over the limit is cut', () => {
    expect(capPlain('x'.repeat(5000), { limit: 100 }).split('\n')).toEqual([
      'x'.repeat(100),
      '5 KB in all: --all prints it in full',
    ])
  })

  test('a later line that alone passes the limit fills what is left with its head', () => {
    const out = capPlain(['at', 'y'.repeat(50)].join('\n'), { limit: 10 })
    expect(out.split('\n').slice(0, -1)).toEqual(['at', 'y'.repeat(7)])
  })

  test('lines that fill the limit exactly leave no room for a long line', () => {
    const out = capPlain(['abcdefghij', 'y'.repeat(50)].join('\n'), { limit: 10 })
    expect(out.split('\n').slice(0, -1)).toEqual(['abcdefghij'])
  })

  test('the cut counts bytes, not characters', () => {
    const out = capPlain(['é'.repeat(3), 'é'.repeat(3)].join('\n'), { limit: 8 })
    expect(out.split('\n')[0]).toBe('ééé')
    expect(out.split('\n')).toHaveLength(2)
  })
})

describe('a 110 KB chain over the CLI', () => {
  let server: ReturnType<typeof Bun.serve>
  const chain = chainFixture()

  beforeAll(() => {
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json(chain) })
  })
  afterAll(async () => {
    await server.stop(true)
  })

  async function cli(argv: string[]) {
    let out = ''
    const code = await run(argv, {
      env: { FACTORY_URL: server.url.href, FACTORY_TOKEN: 'test-token' },
      out: (text) => {
        out += text
      },
      err: () => {},
      stdin: () => Promise.resolve(''),
      readFile: (path: string) => Bun.file(path).text(),
    })
    return { code, out }
  }

  test('the fixture is a model of 110 KB or more', () => {
    expect(bytes(JSON.stringify(chain))).toBeGreaterThanOrEqual(110_000)
  })

  test('plain prints at most the limit plus the narrowing line, naming the flags', async () => {
    const { code, out } = await cli(['read', 'chain', '--format', 'plain'])
    const lines = out.trimEnd().split('\n')
    expect(code).toBe(0)
    expect(bytes(lines.slice(0, -1).join('\n'))).toBeLessThanOrEqual(PLAIN_LIMIT)
    expect(bytes(lines.slice(0, -1).join('\n'))).toBeGreaterThan(PLAIN_LIMIT - 200)
    expect(out).toContain('issue_3000')
    expect(lines.at(-1)).toMatch(/^\d+ KB in all: narrow with --issue or --repo, or --all$/)
  })

  test('--all prints it in full', async () => {
    const { code, out } = await cli(['read', 'chain', '--format', 'plain', '--all'])
    expect(code).toBe(0)
    expect(out).toBe(`${chainPlain(chain)}\n`)
  })

  test('json is never cut', async () => {
    const { out } = await cli(['read', 'chain'])
    expect(out).toBe(`${JSON.stringify(chain)}\n`)
  })
})

describe('--all on a list that has --state all', () => {
  test('is told it lifts the cap only', async () => {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => Response.json({ issues: [], total: 0, omitted: 0 }),
    })
    let err = ''
    let code: number
    try {
      code = await run(['issue', 'list', '--format', 'plain', '--all'], {
        env: { FACTORY_URL: server.url.href, FACTORY_TOKEN: 'test-token' },
        out: () => {},
        err: (text) => {
          err += text
        },
        stdin: () => Promise.resolve(''),
        readFile: (path: string) => Bun.file(path).text(),
      })
    } finally {
      await server.stop(true)
    }
    expect(code).toBe(0)
    expect(err).toContain('"kind":"correction"')
    expect(err).toContain('--state all')
  })
})
