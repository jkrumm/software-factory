import { expect, test } from 'bun:test'
import type { HygieneDeps } from '../../src/app/loops/hygiene.ts'
import { hygienePass } from '../../src/app/loops/hygiene.ts'
import type { LoopReads, LoopStore } from '../../src/app/loops/stores.ts'
import type { FindingIssue, LifecycleStep } from '../../src/domains/hygiene/hygiene-lifecycle.ts'
import type { HygieneChecker, ProbeFinding, ProbeRun } from '../../src/domains/hygiene/hygiene-model.ts'
import type { HygienePassRecord } from '../../src/domains/hygiene/ports.ts'
import type { StoredProject } from '../../src/domains/planning/sync.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { fakeAgw } from '../support/agw.ts'

const HOUR = 3_600_000
const now = new Date('2026-11-20T12:00:00Z')

const project = (name: string, probes?: { name: string; target: string }[]) =>
  ({
    name,
    repo: `/src/${name}`,
    source: 'file',
    project: {
      hygiene: { check: false, reason: 'test', only: [], ...(probes ? { probes } : {}) },
      ship: [{ via: 'push' }],
      signals: {},
    },
  }) as unknown as StoredProject

const finding = (key: string, owner: string | undefined, count = 1): ProbeFinding => ({
  probe: 'probe',
  key: `probe:demo:${key}`,
  title: `Hygiene: probe demo: ${key}`,
  lines: [`evidence of ${key}`],
  count,
  ...(owner ? { owner, measure: { value: 812, unit: 'ms', op: '<=' as const, fixed: 200 } } : {}),
})

const probeRun = (over: Partial<ProbeRun> = {}): ProbeRun => ({
  probe: 'probe',
  outcome: 'found',
  detail: 'demo: make demo-check, 1s, exit 0',
  covers: 'probe:demo',
  ...over,
})

/** One probing project (`lab`, declaring `demo`) and two others; the checker reports what the test hands it. */
function world(input: {
  findings: ProbeFinding[]
  runs?: ProbeRun[]
  issues?: (FindingIssue & { repo: string })[]
  names?: string[]
}) {
  const projects = (input.names ?? ['lab', 'alpha', 'beta']).map((name) =>
    project(name, name === 'lab' ? [{ name: 'demo', target: 'demo-check' }] : undefined),
  )
  const filed: { from: string; repo: string | undefined; title: string; text: string }[] = []
  const recorded: { key: string; repo: string; issue: string }[] = []
  const rows: HygienePassRecord[] = []
  const steps: LifecycleStep[] = []
  const prefixes: (string | undefined)[] = []
  const loops = {
    hygienePasses: async () => rows,
    recordHygienePass: async (row: HygienePassRecord) => void rows.push(row),
    recordFinding: async (f: { key: string; repo: string; issue: string }) => void recorded.push(f),
    recordVerdicts: async () => {},
    leftOutSince: async () => new Map(),
  } as unknown as LoopStore
  const loopReads = {
    pausedRepos: async () => [],
    // the finder is established (one Issue closed done): a new finder files one Issue at a time
    classIssues: async () => ({
      probe: [
        {
          issue: 'issue_90',
          filedAt: new Date('2026-01-01T00:00:00Z'),
          closedAt: new Date('2026-01-02T00:00:00Z'),
          outcome: 'done' as const,
          verdict: 'moved' as const,
          repo: 'lab',
          keys: [],
        },
      ],
    }),
    findingIssues: async (_repo: string, also?: { keyPrefix: string }) => {
      prefixes.push(also?.keyPrefix)
      return also ? (input.issues ?? []) : []
    },
    closedFindings: async () => [],
  } as unknown as LoopReads
  const checker: HygieneChecker = {
    exportTree: async () => ok(undefined),
    withCheckout: async (_repo, _ref, use) =>
      ok(await use({ path: '/tmp/x', ref: 'abcdef1234abcdef', source: '/tmp/src' })),
    commitsSince: async () => null,
    sweep: async (co, options) => ({
      ref: co.ref,
      scope: options?.scope ?? 'full',
      runs: input.runs ?? [probeRun()],
      findings: input.findings,
      stale: [],
      slop: [],
    }),
  }
  const deps: HygieneDeps = {
    uow: {
      run: async (work) =>
        work({
          loops,
          loopReads,
          planning: {
            projects: async () => projects,
            filedRows: async () => new Map(),
            planRows: async () => [],
            plans: async () => [],
            planEvents: async () => [],
          } as never,
          capacity: { queueStates: async () => ({ projects: new Map() }) } as never,
          work: {} as never,
          reads: {
            statesOf: async (ids: readonly string[]) => new Map(ids.map((id) => [id, 'closed'])),
            issueStatesOf: async () => new Map(),
            outcomesOf: async () => new Map(),
            filedTextsOf: async () => new Map(),
          } as never,
        }),
      inTransaction: () => false,
    },
    clock: { now: () => now },
    ids: sequentialIds(),
    checker,
    agw: fakeAgw({ hygiene: async () => err(portError('gone', 'not asked')) }),
    file: async (body) => {
      filed.push({ from: body.from, repo: body.repo ?? undefined, title: body.title, text: body.text })
      return ok({
        outcome: 'filed',
        detail: 'new',
        issue: `issue_${filed.length}`,
        signal: null,
        reason: null,
      } as never)
    },
    everyMs: 7 * 24 * HOUR,
    dailyMs: 24 * HOUR,
    retryMs: 6 * HOUR,
    // only the probing project is swept
    repos: ['lab'],
    apply: async (step, at) => {
      steps.push(step)
      return { key: step.key, issue: step.issue, action: step.action, why: step.why, at }
    },
  }
  return { deps, filed, recorded, rows, steps, prefixes }
}

test('a probe that prints lines for two repos files two signals, each in its owner, from the probing project', async () => {
  const w = world({ findings: [finding('slow-a', 'alpha'), finding('slow-b', 'beta')] })
  await hygienePass(w.deps)
  expect(w.filed.map((f) => [f.from, f.repo])).toEqual([
    ['agent:lab', 'alpha'],
    ['agent:lab', 'beta'],
  ])
  expect(w.filed[0]?.title).toBe('Hygiene: probe demo: slow-a')
  expect(w.filed[0]?.text).toContain('Swept: lab @ abcdef1')
  expect(w.filed[0]?.text).toContain('Measured: 812 ms; it counts as fixed when it is <= 200 ms.')
  expect(w.filed[0]?.text).toContain('Measured by the probe of lab')
  // the ledger row is the owner's, and the pass records both keys as filed
  expect(w.recorded.map((r) => [r.key, r.repo])).toEqual([
    ['probe:demo:slow-a', 'alpha'],
    ['probe:demo:slow-b', 'beta'],
  ])
  expect(w.rows[0]?.filed.map((f) => f.key)).toEqual(['probe:demo:slow-a', 'probe:demo:slow-b'])
  // two findings of one owner are one signal with a section each
  const same = world({ findings: [finding('slow-a', 'alpha'), finding('slow-b', 'alpha'), finding('mine', undefined)] })
  await hygienePass(same.deps)
  expect(same.filed.map((f) => f.repo)).toEqual(['lab', 'alpha'])
  expect(same.filed[1]?.text).toContain('2 findings, one section each')
})

test('an owner the factory does not know is a finding of the probing project saying so, not a dropped line', async () => {
  const w = world({
    findings: [finding('slow-a', 'Elsewhere'), finding('slow-b', 'elsewhere'), finding('slow-c', 'alpha')],
  })
  await hygienePass(w.deps)
  expect(w.filed.map((f) => f.repo)).toEqual(['lab', 'alpha'])
  expect(w.filed[0]?.title).toBe('Hygiene: probe demo names a repo the factory does not know')
  expect(w.filed[0]?.text).toContain('2 finding line(s) for "Elsewhere"')
  expect(w.recorded.map((r) => [r.key, r.repo])).toEqual([
    ['probe:demo:unknown-owner:elsewhere', 'lab'],
    ['probe:demo:slow-c', 'alpha'],
  ])
})

test('the cap holds across owners: three probe findings a pass, the rest are named and left for the next pass', async () => {
  const findings = ['a', 'b', 'c', 'd', 'e'].map((key, i) => finding(key, i % 2 ? 'alpha' : 'beta'))
  const w = world({ findings })
  await hygienePass(w.deps)
  expect(w.rows[0]?.filed).toHaveLength(3)
  expect(w.rows[0]?.overBudget.map((f) => f.key)).toEqual(['probe:demo:d', 'probe:demo:e'])
  expect(w.recorded).toHaveLength(3)
  // the keys filed are held by their Issues: the next pass takes the next three
  const next = world({
    findings,
    issues: ['a', 'b', 'c'].map((key, i) => ({
      key: `probe:demo:${key}`,
      issue: `issue_${key}`,
      state: 'queued' as const,
      outcome: null,
      filedAt: new Date(now.getTime() - 7 * 24 * HOUR),
      closedAt: null,
      reopens: 0,
      repo: i % 2 ? 'beta' : 'alpha',
    })),
  })
  await hygienePass(next.deps)
  expect(next.rows[0]?.filed.map((f) => f.key)).toEqual(['probe:demo:d', 'probe:demo:e'])
})

const issueIn = (key: string, repo: string, state: FindingIssue['state'] = 'queued') => ({
  key: `probe:demo:${key}`,
  issue: `issue_${key}`,
  state,
  outcome: null,
  filedAt: new Date(now.getTime() - 7 * 24 * HOUR),
  closedAt: null,
  reopens: 0,
  repo,
})

test("a finding filed in its owner's repo heals when a later clean run does not raise it; the pass reads the keys of its probes in every repo", async () => {
  const w = world({
    findings: [],
    runs: [probeRun({ outcome: 'clean' })],
    issues: [issueIn('slow-a', 'alpha'), issueIn('slow-b', 'beta', 'working')],
  })
  await hygienePass(w.deps)
  expect(w.prefixes).toEqual([undefined, 'probe:demo:'])
  expect(w.steps.map((s) => [s.issue, s.action])).toEqual([
    ['issue_slow-a', 'healed'],
    ['issue_slow-b', 'noted'],
  ])
})

test('a run that errored heals nothing: its keys are unjudged, the red one is the probe', async () => {
  const w = world({
    findings: [{ probe: 'probe', key: 'probe:demo', title: 't', lines: ['boom'], count: 1 }],
    runs: [probeRun({ unjudged: ['*'] })],
    issues: [issueIn('slow-a', 'alpha')],
  })
  await hygienePass(w.deps)
  expect(w.steps).toEqual([])
  expect(w.filed.map((f) => f.repo)).toEqual(['lab'])
  // a run that failed or did not run heals nothing either
  for (const outcome of ['failed', 'skipped'] as const) {
    const none = world({ findings: [], runs: [probeRun({ outcome })], issues: [issueIn('slow-a', 'alpha')] })
    await hygienePass(none.deps)
    expect(none.steps).toEqual([])
  }
})

test('a key still raised keeps its Issue open and files nothing again', async () => {
  const w = world({ findings: [finding('slow-a', 'alpha')], issues: [issueIn('slow-a', 'alpha', 'working')] })
  await hygienePass(w.deps)
  expect(w.steps).toEqual([])
  expect(w.filed).toEqual([])
})
