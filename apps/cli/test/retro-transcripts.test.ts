import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { digestOf, transcriptPass, type TranscriptSession } from '../src/retro-transcripts.ts'

const at = (s: number): string => new Date(Date.UTC(2026, 10, 10, 10, 0, s)).toISOString()
const assistant = (s: number, content: unknown[], extra: object = {}): string =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at(s),
    requestId: `req${s}`,
    message: { content, usage: {} },
    ...extra,
  })
const user = (s: number, content: unknown, extra: object = {}): string =>
  JSON.stringify({ type: 'user', timestamp: at(s), message: { content }, ...extra })
const bash = (id: string, command: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command } })
const result = (id: string, content: string, isError = false) => ({
  type: 'tool_result',
  tool_use_id: id,
  content,
  ...(isError ? { is_error: true } : {}),
})

let dir: string
let session: TranscriptSession
let missing: TranscriptSession

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'retro-transcripts-'))
  const path = join(dir, 'a.jsonl')
  writeFileSync(
    path,
    [
      user(0, 'start the work'),
      assistant(10, [{ type: 'text', text: 'running the check' }, bash('t1', 'make -C apps/x check')]),
      user(70, [result('t1', 'all green')]),
      assistant(75, [bash('t2', 'sleep 60; cat log')]),
      user(76, [result('t2', 'Blocked: sleep 60 followed by: cat log', true)]),
      assistant(80, [
        { type: 'tool_use', id: 't3', name: 'Agent', input: { subagent_type: 'Explore', description: 'look' } },
      ]),
      user(100, [result('t3', 'found it')]),
      assistant(110, [{ type: 'text', text: 'done for now' }]),
      '{ not json',
      assistant(115, [bash('s1', 'make check')], { isSidechain: true }),
      user(500, 'Note: the owner changed the plan'),
      assistant(510, [{ type: 'text', text: 'ok' }]),
    ].join('\n'),
  )
  session = { issue: '1', attempt: 1, model: 'm', account: null, transcriptPath: path }
  missing = { issue: '2', attempt: 1, model: null, account: null, transcriptPath: join(dir, 'nope.jsonl') }
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('transcriptPass', () => {
  test('counts categories, idle, errors and make check runs; skips sidechain and malformed lines', () => {
    const report = transcriptPass([session, session, missing])
    expect(report.sessions).toBe(1)
    expect(report.unreadable).toBe(1)
    expect(report.wallSeconds).toBe(510)
    expect(report.byCategory['make check']).toEqual({ seconds: 60, calls: 1 })
    expect(report.byCategory['sleep/wait']?.calls).toBe(1)
    expect(report.byCategory['subagent:Explore']).toEqual({ seconds: 20, calls: 1 })
    expect(report.byCategory['~idle before prompt']).toEqual({ seconds: 390, calls: 1 })
    expect(report.byCategory['~model thinking']?.seconds).toBe(19)
    expect(report.idle).toHaveLength(1)
    expect(report.idle[0]).toMatchObject({ kind: 'factory note', seconds: 390, count: 1 })
    expect(report.toolErrors.total).toBe(1)
    expect(report.toolErrors.perSession).toBe(1)
    expect(report.toolErrors.kinds[0]).toMatchObject({ kind: 'blocked sleep', count: 1 })
    expect(report.makeCheckRuns).toEqual({ total: 1, perIssue: 1 })
    expect(report.perSession[0]).toMatchObject({ userTurns: 2, requests: 5 })
  })

  test('an empty list yields null averages', () => {
    const report = transcriptPass([])
    expect(report.toolErrors.perSession).toBeNull()
    expect(report.makeCheckRuns.perIssue).toBeNull()
  })

  test('writes digests only for requested issues and appends across attempts', () => {
    const digestDir = join(dir, 'digest')
    const other = { ...session, issue: '9' }
    const again = { ...session, attempt: 2, transcriptPath: `${session.transcriptPath}.copy` }
    writeFileSync(again.transcriptPath, readFileSync(session.transcriptPath))
    transcriptPass([session, other, again], { digestDir, digestIssues: ['1'] })
    expect(existsSync(join(digestDir, '9.txt'))).toBe(false)
    const text = readFileSync(join(digestDir, '1.txt'), 'utf8')
    expect(text.match(/^# 1 attempt/gm)).toHaveLength(2)
    expect(text).toContain('LEAD: running the check')
    expect(text).toContain('>>> PROMPT/NOTE: Note: the owner changed the plan')
  })
})

const T0 = Date.UTC(2026, 11, 2, 10, 0, 0)
const row = (type: string, seq: number, s: number, data: object): string =>
  JSON.stringify({ id: `m${seq}`, session_id: 'ses_lead-5-1', type, seq, time_created: T0 + s * 1000, data })
const tool = (id: string, name: string, input: object, s: number, seconds: number, state: object = {}) => ({
  type: 'tool',
  id,
  name,
  state: { status: 'completed', input, content: [{ type: 'text', text: 'ok' }], ...state },
  time: { created: T0 + s * 1000, ran: T0 + (s + 1) * 1000, completed: T0 + (s + 1 + seconds) * 1000 },
})

describe('an archived OpenCode lead transcript', () => {
  let archived: string
  let opencode: TranscriptSession
  beforeAll(() => {
    const rows = [
      row('user', 1, 0, { time: { created: T0 }, text: 'the brief' }),
      row('assistant', 2, 5, {
        time: { created: T0 + 5000, streamed: T0 + 9000, completed: T0 + 80_000 },
        content: [
          { type: 'reasoning', text: 'think' },
          { type: 'text', text: 'running the check' },
          tool('c1', 'shell', { command: 'make -C apps/x check' }, 9, 60),
          tool('c2', 'shell', { command: 'git status' }, 70, 2, {
            metadata: { exit: 1 },
            content: [{ type: 'text', text: 'fatal' }],
          }),
          tool('c3', 'edit', { path: 'a.ts' }, 75, 1, {
            status: 'error',
            error: { type: 'tool.execution', message: 'Could not find oldString in a.ts' },
          }),
        ],
      }),
      row('idle', 3, 81, { time: { created: T0 + 81_000 }, outcome: 'succeeded' }),
      row('synthetic', 4, 181, {
        time: { created: T0 + 181_000 },
        text: '<shell id="sh_1" state="completed" command="x">',
      }),
      row('assistant', 5, 182, {
        time: { created: T0 + 182_000, streamed: T0 + 184_000, completed: T0 + 185_000 },
        content: [{ type: 'text', text: 'done' }],
      }),
    ].join('\n')
    archived = join(dir, 'ses_lead-5-1.jsonl.zst')
    writeFileSync(archived, zstdCompressSync(Buffer.from(rows)))
    opencode = { issue: '5', attempt: 1, model: 'm', account: null, transcriptPath: archived }
  })

  test('yields wall time, tool categories, errors, idle and a digest', () => {
    const report = transcriptPass([opencode])
    expect(report.sessions).toBe(1)
    expect(report.unreadable).toBe(0)
    expect(report.wallSeconds).toBe(185)
    expect(report.byCategory['make check']).toEqual({ seconds: 60, calls: 1 })
    expect(report.byCategory.git?.calls).toBe(1)
    expect(report.byCategory.edit?.calls).toBe(1)
    expect(report.byCategory['~model thinking']?.seconds).toBe(6)
    expect(report.byCategory['~idle before prompt']).toEqual({ seconds: 100, calls: 1 })
    expect(report.idle[0]).toMatchObject({ kind: 'notify:background-bash/monitor', count: 1 })
    expect(report.toolErrors.total).toBe(2)
    expect(report.toolErrors.kinds.map((k) => k.kind).sort()).toEqual([
      'command exit non-zero',
      'edit string not found',
    ])
    expect(report.makeCheckRuns).toEqual({ total: 1, perIssue: 1 })
    expect(report.perSession[0]).toMatchObject({ userTurns: 2, requests: 2 })
  })

  test("the digest reads like a Claude lead's", () => {
    const { stats, text } = digestOf(opencode)
    expect(stats.wallSeconds).toBeGreaterThan(0)
    expect(text).toContain('>>> PROMPT/NOTE: the brief')
    expect(text).toContain('LEAD: running the check')
    expect(text).toContain('[make check 60s] make -C apps/x check')
    expect(text).toContain('ERR: Could not find oldString')
  })
})

describe('digestOf', () => {
  test('returns stats and a text with a header and tool lines', () => {
    const { stats, text } = digestOf(session)
    expect(stats.toolErrors).toBe(1)
    expect(text).toContain('[make check 60s] make -C apps/x check')
    expect(text).toContain('ERR: Blocked: sleep 60')
  })
  test('an archived (zstd) transcript reads like the plain one', () => {
    const archived = join(dir, 'a.jsonl.zst')
    writeFileSync(archived, zstdCompressSync(readFileSync(session.transcriptPath)))
    const plain = digestOf(session)
    const packed = digestOf({ ...session, transcriptPath: archived })
    expect(packed.stats).toEqual(plain.stats)
    expect(packed.text).toBe(plain.text)
  })
  test('an unreadable path yields an empty digest', () => {
    expect(digestOf(missing).text).toBe('')
  })
})
