import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RetroModel } from '@software-factory/contract'
import { bundleOf, retroPlain, retroPlainText, sampledIssues } from '../src/retro.ts'
import { run } from '../src/run.ts'

let dir: string
let model: RetroModel

const line = (type: 'user' | 'assistant', s: number, content: unknown) =>
  JSON.stringify({
    type,
    timestamp: new Date(Date.UTC(2026, 10, 10, 10, 0, s)).toISOString(),
    requestId: `r${s}`,
    message: { content },
  })

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'retro-cli-'))
  const path = join(dir, 'issue_7.jsonl')
  writeFileSync(
    path,
    [
      line('user', 0, 'brief'),
      line('assistant', 5, [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'make check' } }]),
      line('user', 65, [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }]),
    ].join('\n'),
  )
  const empty = { regressed: [], stalled: [], slowest: [], refused: [], dropped: [] }
  model = {
    at: '2026-11-10T12:00:00.000Z',
    days: 7,
    window: { from: '2026-11-03T12:00:00.000Z', to: '2026-11-10T12:00:00.000Z' },
    kpis: {
      at: '',
      days: 7,
      window: { from: '', to: '' },
      windows: [{ from: '', to: '' }],
      since: null,
      kpis: [],
    },
    friction: { at: '', days: 7, window: { from: '', to: '' }, since: null, issues: 0, closed: 0, counts: [] },
    sessions: [
      { issue: 'issue_7', attempt: 1, model: null, account: null, transcriptPath: path },
      { issue: 'issue_8', attempt: 1, model: null, account: null, transcriptPath: null },
    ],
    samples: {
      ...empty,
      regressed: [{ issue: 'issue_7', why: 'x', ms: null }],
      dropped: [{ issue: 'issue_7', why: 'y', ms: null }],
    },
    ledger: [],
    taste: { verdicts: [], decisions: [], annotations: [] },
    capacity: null,
    checkouts: [],
    toolErrors: null,
    build: { repos: [], unreadable: [], figures: [] },
    throughput: {
      hours: 168,
      epoch: null,
      answers: {
        host: {
          limit: false,
          level: 'unread',
          sentence: 'The host read no memory pressure in this window.',
          swapUsedPct: null,
          memoryUsedPct: null,
          pressuredMinutes: 0,
          readMinutes: 0,
          waitingFor: null,
        },
        queue: {
          sentence: 'No Issue waited for a cost of the factory in this window.',
          binding: null,
          perDay: [],
          byReason: [],
        },
        cost: {
          kind: 'none',
          sentence: 'Nothing open costs more than its target.',
          figure: null,
          unit: null,
          perDay: [],
          budgetMib: 6144,
          finding: null,
        },
      },
      host: {
        minutes: 0,
        signals: {
          pressureMinutes: { normal: 0, warning: 0, critical: 0, unread: 0 },
          load: { p50: null, max: null },
          cpuIdlePct: { p50: null, min: null },
          cpuUserPct: { p50: null, max: null },
          cpuSysPct: { p50: null, max: null },
          cpuBusyPct: { p50: null, max: null },
          memoryUsedBytes: { p50: null, max: null },
          swapUsedBytes: { p50: null, max: null },
          compressorMib: { p50: null, max: null },
          swapUsedPct: { p50: null, max: null },
          processes: { p50: null, max: null },
          busyCores: null,
          processStartsPerSecond: { p50: null, max: null },
          vmFreeGib: { min: null, last: null },
        },
        byCause: [],
      },
      lead: {
        closed: 0,
        wallSeconds: 0,
        split: {
          turnSeconds: 0,
          stepSeconds: 0,
          slotWaitSeconds: 0,
          ciSeconds: 0,
          mergeLockSeconds: 0,
          ownerSeconds: 0,
          idleSeconds: 0,
        },
      },
      project: [],
      runners: {
        runs: 0,
        peak: 0,
        p90: null,
        capJobs: 40,
        minutesAtCap: 0,
        macos: { peak: 0, capJobs: 5, minutesAtCap: 0 },
        waitP50Minutes: null,
        waitP90Minutes: null,
      },
      improvements: [],
    },
    settings: [],
    waste: [],
    drain: { hours: 0, repos: [] },
    workers: [],
    workersMinAnswers: 10,
    workersDays: 30,
  }
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('the bundle carries the usage side tool errors with or without the transcript pass', () => {
  const toolErrors = {
    calls: 4,
    errors: 1,
    kinds: [{ kind: 'timeout', count: 1 }],
    byLane: [{ lane: 'lead', calls: 4, errors: 1 }],
  }
  expect(bundleOf({ ...model, toolErrors }, { transcripts: false }).toolErrors).toEqual(toolErrors)
  expect(bundleOf({ ...model, toolErrors }, { transcripts: true }).toolErrors).toEqual(toolErrors)
})

test('the bundle adds the transcript pass to the database half, counts a session with no transcript, and writes a digest per sampled Issue', () => {
  expect(sampledIssues(model.samples)).toEqual(['issue_7'])
  const digests = join(dir, 'digests')
  const once = bundleOf(model, { transcripts: true, digestDir: digests })
  expect(once.transcripts).toMatchObject({ read: true, sessions: 1, unreadable: 0, withoutTranscript: 1 })
  expect(once.transcripts?.makeCheckRuns).toEqual({ total: 1, perIssue: 1 })
  expect(once.transcripts?.digests).toEqual([{ issue: 'issue_7', file: join(digests, 'issue_7.txt') }])
  const first = readFileSync(join(digests, 'issue_7.txt'), 'utf8')
  // a second run into the same directory replaces the digest, it does not double it
  bundleOf(model, { transcripts: true, digestDir: digests })
  expect(readFileSync(join(digests, 'issue_7.txt'), 'utf8')).toBe(first)
  expect(bundleOf(model, { transcripts: false })).toMatchObject({ transcripts: null, cli: null })
})

test('the bundle carries the CLI table at its top, and the plain form leads with it', () => {
  const bundle = bundleOf(model, { transcripts: true })
  expect(bundle.cli).toMatchObject({ sessions: 1, invocations: 0 })
  expect(bundle.transcripts).not.toHaveProperty('cli')
  const lines = retroPlain(bundle).split('\n')
  expect(lines[0]).toBe('cli.invocations\t0 in 1 sessions')
  expect(lines).toContain('cli.refusals_per_1000\t-\t(0 refusals)')
  expect(retroPlain(bundleOf(model, { transcripts: false })).startsWith('cli.')).toBe(false)
})

test('retro is a verb of its own: help names it, a bad --days is a usage error before any call', async () => {
  const out: string[] = []
  const err: string[] = []
  const io = {
    env: {},
    out: (t: string) => void out.push(t),
    err: (t: string) => void err.push(t),
    stdin: async () => '',
    readFile: async () => '',
  }
  expect(await run(['retro', '--help'], io)).toBe(0)
  expect(out.join('')).toContain('retro [--days <n>]')
  expect(await run(['retro', '--days', '0'], io)).not.toBe(0)
  expect(err.join('')).toContain('--days must be a whole number from 1 to 90')
})

test('the plain retro is cut at the plain cap unless --all lifts it', () => {
  const big = {
    ...model,
    samples: {
      ...model.samples,
      refused: Array.from({ length: 600 }, (_, i) => ({ issue: `issue_${i}`, why: 'x'.repeat(40), ms: null })),
    },
  }
  const bundle = bundleOf(big, { transcripts: false })
  expect(retroPlain(bundle).length).toBeGreaterThan(8192)
  const cut = retroPlainText(bundle, false)
  expect(new TextEncoder().encode(cut).length).toBeLessThan(8192)
  expect(cut).toContain('KB in all: narrow with --days <n>, or --all')
  expect(retroPlainText(bundle, true)).toBe(retroPlain(bundle))
  const small = bundleOf(model, { transcripts: false })
  expect(retroPlainText(small, false)).toBe(retroPlain(small))
})

test('the sittings files hold what he typed in a checkout, and nothing a machine, a lead or a work project wrote', () => {
  const home = join(dir, 'home')
  const folder = join(home, '.claude', 'projects', 'p')
  mkdirSync(folder, { recursive: true })
  // a second account whose folder is a link to the first: each message counts once
  mkdirSync(join(home, '.claude-me'))
  symlinkSync(join(home, '.claude', 'projects'), join(home, '.claude-me', 'projects'))
  const typed = (uuid: string, content: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: 'user',
      uuid,
      sessionId: 's1',
      timestamp: '2026-11-09T10:00:00.000Z',
      cwd: '/src/app',
      origin: { kind: 'human' },
      message: { content },
      ...extra,
    })
  const session = [
    JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: `${'x'.repeat(300)} I added a footer.` }] },
    }),
    typed('u1', [{ type: 'text', text: `no footer ${'y'.repeat(900)}` }]),
    typed('u2', 'in a folder of the checkout', { cwd: '/src/app/apps/web' }),
    typed('u3', 'meta record', { isMeta: true }),
    typed('u4', 'task notification', { origin: { kind: 'task-notification' } }),
    typed('u5', 'sidechain', { isSidechain: true }),
    typed('u6', 'worktree', { cwd: '/src/app/.claude/worktrees/factory-1-1' }),
    typed('u7', 'work project', { cwd: '/src/work-repo-1' }),
    typed('u8', 'too old', { timestamp: '2026-10-01T10:00:00.000Z' }),
    typed('u9', 'in a checkout under a worktrees folder', { cwd: '/src/worktrees/lib' }),
  ].join('\n')
  writeFileSync(join(folder, 's1.jsonl'), session)
  // a forked session copies the history it came from
  writeFileSync(join(folder, 's2.jsonl'), session)

  const digestDir = join(dir, 'sitting-digests')
  const withCheckout = {
    ...model,
    window: { from: '2026-11-03T12:00:00.000Z', to: '2026-11-10T12:00:00.000Z' },
    checkouts: [
      { name: 'app', repo: '/src/app' },
      { name: 'lib', repo: '/src/worktrees/lib' },
    ],
  }
  const bundle = bundleOf(withCheckout, { transcripts: true, digestDir, home })
  expect(bundle.sittings).toEqual([
    { project: 'app', file: join(digestDir, 'sittings-app.txt') },
    { project: 'lib', file: join(digestDir, 'sittings-lib.txt') },
  ])
  const text = readFileSync(join(digestDir, 'sittings-app.txt'), 'utf8')
  const typedLines = text.split('\n').filter((l) => l.startsWith('  typed: '))
  expect(typedLines).toEqual([
    `  typed: ${`no footer ${'y'.repeat(900)}`.slice(0, 800)}`,
    '  typed: in a folder of the checkout',
  ])
  expect(text).toContain('2026-11-09T10:00:00.000Z session s1')
  expect(text).toContain(`  before: ${`${'x'.repeat(300)} I added a footer.`.slice(-200)}\n`)
  expect(bundleOf(withCheckout, { transcripts: false, digestDir, home }).sittings).toEqual([])
})
