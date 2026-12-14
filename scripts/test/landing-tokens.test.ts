import { afterAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { landingTokens, renderReport, runsLand, sessionOf } from '../landing-tokens.ts'

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 10, 10, minute)).toISOString()

const call = (minute: number, id: string, tokens: number, content: unknown[] = [], model = 'claude-sonnet-x') =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at(minute),
    message: {
      id,
      model,
      content,
      usage: { input_tokens: 1, cache_read_input_tokens: tokens - 3, cache_creation_input_tokens: 1, output_tokens: 1 },
    },
  })

const bash = (id: string, command: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command } })

/** A command a REPL script ran, as Claude Code records it: a Bash call of no model call. */
const inner = (minute: number, command: string) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at(minute),
    message: { id: 'syn', model: '<synthetic>', content: [bash('repl_1', command)], usage: { output_tokens: 0 } },
  })

/** Three calls of 100, 200 and 700 tokens; the second runs `factory land`, and is written once per content block. */
const fixture = [
  call(0, 'a', 100, [bash('t1', 'git commit -m "then factory land"')]),
  call(1, 'b', 200),
  call(1, 'b', 200, [bash('t2', 'cd /w && factory land --log .land.log')]),
  call(2, 'c', 700),
].join('\n')

const dirs: string[] = []
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
})

const archiveOf = async (attempts: Record<string, string>): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'landing-tokens-'))
  dirs.push(root)
  for (const [path, raw] of Object.entries(attempts)) {
    await mkdir(join(root, path), { recursive: true })
    await writeFile(join(root, path, 'session.jsonl.zst'), Bun.zstdCompressSync(raw))
  }
  return root
}

const now = new Date(Date.UTC(2026, 11, 11))

describe('landing tokens', () => {
  test('the share over a session with one factory land call', async () => {
    const archiveDir = await archiveOf({ '1/1': fixture })
    const report = await landingTokens({ archiveDir, days: 7, now, closedDone: async () => true })
    expect(report.rows[1]).toEqual({ seat: 'lead row', sessions: 1, calls: 3, tokens: 1000, fromLand: 900 })
    expect(renderReport(report, 7)).toContain('| lead row | 1 | 1000 | 3 | 333 | 90 % |')
  })

  test('counts by the first seat of the Issue, and leaves out what never landed or did not close done', async () => {
    const archiveDir = await archiveOf({
      '1/1': call(0, 'h', 50, [], 'claude-haiku-x'),
      '1/2': fixture,
      '2/1': fixture,
    })
    const report = await landingTokens({ archiveDir, days: 7, now, closedDone: async (issue) => issue === 1 })
    expect(report.rows.map((r) => r.sessions)).toEqual([1, 0, 0])
    expect(report.left).toMatchObject({ neverLanded: 1, notDone: 1 })
  })

  test('a session before the window is not counted', async () => {
    const archiveDir = await archiveOf({ '1/1': fixture })
    const later = new Date(Date.UTC(2026, 11, 30))
    const report = await landingTokens({ archiveDir, days: 7, now: later, closedDone: async () => true })
    expect(report.rows.map((r) => r.sessions)).toEqual([0, 0, 0])
  })

  test('a land a REPL script ran belongs to the call that sent the script', () => {
    const script = { type: 'tool_use', id: 't', name: 'REPL', input: { code: 'await $`factory land`' } }
    const session = sessionOf([
      [call(0, 'a', 100), call(1, 'b', 200, [script]), call(2, 'c', 300), inner(3, 'factory land')].join('\n'),
    ])
    expect(session?.fromLand).toBe(500)
  })

  test('only a command that runs the verb is a land', () => {
    expect(runsLand('factory land')).toBe(true)
    expect(runsLand("cd '/a b' && factory land --log .land.log; echo rc=$?")).toBe(true)
    expect(runsLand('cd /w && bash -lc \'cd "/a b" && factory land; echo rc=$?\'')).toBe(true)
    expect(runsLand("bash -c 'cd '\\''/a b'\\'' && factory land'")).toBe(true)
    expect(runsLand('factory land --help')).toBe(false)
    expect(runsLand('rg "factory land" docs')).toBe(false)
    expect(runsLand('factory issue ship 1 --call c --met "factory land passed"')).toBe(false)
  })
})
