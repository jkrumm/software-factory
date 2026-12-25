import { SignalRequest } from '@software-factory/contract'
import { expect, test } from 'bun:test'
import { retroFiling } from '../../src/app/retro-findings.ts'
import type { FinderIssue } from '../../src/domains/improve/finders.ts'
import type { LoopFinding, Triaged } from '../../src/domains/intake/model.ts'
import { err, ok } from '../../src/kernel/result.ts'
import type { LoopReads, LoopStore } from '../../src/app/loops/stores.ts'

const NOW = new Date('2026-12-02T10:00:00Z')
const DAY = 86_400_000

const closedDone = (n: number, key: string): FinderIssue => ({
  issue: `issue_${n}`,
  filedAt: new Date(NOW.getTime() - (20 - n) * DAY),
  closedAt: new Date(NOW.getTime() - (19 - n) * DAY),
  outcome: 'done',
  verdict: 'moved',
  repo: 'software-factory',
  keys: [key],
})

const request = (over: Partial<SignalRequest> = {}): SignalRequest => ({
  from: 'agent:software-factory',
  kind: 'request',
  title: 'Shorter cycle',
  text: 'why',
  repo: 'alpha',
  probe: false,
  filer: 'issue_900',
  subject: 'cycle_p50',
  figure: 12,
  direction: 'down',
  ...over,
})

function world(classes: Record<string, FinderIssue[]> = {}, retroIssue = 'issue_900') {
  const recorded: Record<string, unknown>[] = []
  const filed: { body: SignalRequest; finding: LoopFinding | undefined }[] = []
  const loops = {
    recordFinding: async (row: Record<string, unknown>) => void recorded.push(row),
  } as unknown as LoopStore
  const loopReads = { classIssues: async () => classes, pausedRepos: async () => [] } as unknown as LoopReads
  const answer: Triaged = {
    outcome: 'filed',
    detail: 'new',
    issue: 'issue_901' as never,
    signal: 'signal_1',
    reason: null,
  }
  const deps = {
    uow: {
      run: async (work: never) => (work as (s: unknown) => unknown)({ loops, loopReads }),
      inTransaction: () => false,
    },
    clock: { now: () => NOW },
    projects: { find: async () => ok(null) },
    isRetroIssue: async (issue: string) => issue === retroIssue,
    file: async (body: SignalRequest, _caller: string, finding?: LoopFinding) => {
      filed.push({ body, finding })
      return ok(answer)
    },
  }
  return { file: retroFiling(deps as never), recorded, filed, answer }
}

test('a signal with no subject goes straight to intake', async () => {
  const w = world()
  const out = await w.file(request({ subject: undefined, figure: undefined, direction: undefined }), 'agent')
  expect(out.ok).toBe(true)
  expect(w.filed).toHaveLength(1)
  expect(w.filed[0]?.finding).toBeUndefined()
  expect(w.recorded).toEqual([])
})

test('only the retro lead files a finding', async () => {
  const w = world()
  expect(await w.file(request({ filer: undefined }), 'agent')).toMatchObject({
    ok: false,
    error: { kind: 'trust_refused' },
  })
  expect(await w.file(request({ filer: 'issue_7' }), 'agent')).toMatchObject({
    ok: false,
    error: { kind: 'trust_refused' },
  })
  expect(await w.file(request(), 'owner')).toMatchObject({ ok: false, error: { kind: 'trust_refused' } })
  expect(w.filed).toEqual([])
})

test('a finding is filed by key, as a finder named for its subject, and recorded with its figure and direction', async () => {
  const w = world({ cycle_p50: [closedDone(1, 'cycle_p50'), closedDone(2, 'cycle_p50'), closedDone(3, 'cycle_p50')] })
  const out = await w.file(request({ direction: 'up' }), 'agent')
  expect(out).toMatchObject({ ok: true, value: { outcome: 'filed', issue: 'issue_901' } })
  expect(w.filed[0]?.finding).toEqual({ loop: 'retro', class: 'cycle_p50', subject: 'cycle_p50' })
  expect(w.recorded).toMatchObject([
    {
      issue: 'issue_901',
      loop: 'retro',
      repo: 'alpha',
      class: 'cycle_p50',
      key: 'cycle_p50',
      figure: 12,
      direction: 'up',
    },
  ])
})

test('a subject label with a colon is the finder of its first segment', async () => {
  const w = world()
  await w.file(request({ subject: 'regression:stalls', figure: undefined, direction: undefined }), 'agent')
  expect(w.filed[0]?.finding).toEqual({ loop: 'retro', class: 'regression', subject: 'regression:stalls' })
  expect(w.recorded).toMatchObject([{ class: 'regression', key: 'regression:stalls', figure: null }])
})

test('a refusal count key with its status is a subject, of the finder api_refused', async () => {
  const w = world()
  const body = SignalRequest.parse(request({ subject: 'api_refused:issue.new:403' }))
  await w.file(body, 'agent')
  expect(w.filed[0]?.finding).toEqual({ loop: 'retro', class: 'api_refused', subject: 'api_refused:issue.new:403' })
  expect(SignalRequest.safeParse(request({ subject: 'cycle_p50:a:403' })).success).toBe(false)
})

test('a finder on probation files one Issue and waits for it: the next is dropped as finder_held', async () => {
  const open: FinderIssue = { ...closedDone(1, 'cycle_p50'), closedAt: null, outcome: null, verdict: null }
  const w = world({ cycle_p50: [open] })
  const out = await w.file(request(), 'agent')
  expect(out).toMatchObject({ ok: true, value: { outcome: 'dropped', detail: 'finder_held' } })
  expect(w.filed).toEqual([])
  expect(w.recorded).toEqual([])
})

test('a muted finder files nothing', async () => {
  const noise = (n: number): FinderIssue => ({
    ...closedDone(n, 'cycle_p50'),
    filedAt: new Date(NOW.getTime() - (6 - n) * DAY),
    closedAt: new Date(NOW.getTime() - (5 - n) * DAY),
    outcome: 'dropped',
    verdict: null,
  })
  const w = world({ cycle_p50: [noise(1), noise(2), noise(3), noise(4)] })
  expect(await w.file(request(), 'agent')).toMatchObject({ ok: true, value: { detail: 'finder_held' } })
  expect(w.filed).toEqual([])
})

test('an intake refusal is returned and nothing is recorded', async () => {
  const w = world()
  const failing = retroFiling({
    uow: {
      run: async (work: never) =>
        (work as (s: unknown) => unknown)({
          loops: {},
          loopReads: { classIssues: async () => ({}), pausedRepos: async () => [] },
        }),
      inTransaction: () => false,
    },
    clock: { now: () => NOW },
    projects: { find: async () => ok(null) },
    isRetroIssue: async () => true,
    file: async () => err({ kind: 'invalid', detail: 'no' }),
  } as never)
  expect(await failing(request(), 'agent')).toMatchObject({ ok: false, error: { kind: 'invalid' } })
  expect(w.recorded).toEqual([])
})
