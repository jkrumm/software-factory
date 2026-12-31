import { describe, expect, test } from 'bun:test'
import { loadPageTrialConfig } from '../../src/adapters/basalt/trial-config.ts'
import { type BasaltDriftDeps, basaltDriftPass, type DriftPass } from '../../src/app/loops/basalt-drift.ts'
import { type ClosedTrial, newGapsOf, type TrialSheet } from '../../src/domains/basalt/trial.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { ok } from '../../src/kernel/result.ts'

const DAY = 86_400_000
const config = await loadPageTrialConfig()

/** The drift pass over one library, with the trial's filing path keeping its keys, as `fileNewIssue` does. */
function lab(at: string, paused = false) {
  const filed = new Map<string, TrialSheet>()
  const closed: ClosedTrial[] = []
  const clock = fixedClock(new Date(`${at}T08:00:00`))
  const deps = {
    clock,
    projects: async () => [{ name: 'basalt-ui', repo: 'basalt-ui', work: false, paused }],
    issues: async () => [],
    rows: async () => [],
    handoffs: async () => [],
    latest: async () => ok(null),
    record: async () => ok(undefined),
    bumps: { clock, filed: async () => ok([]), uiBumped: async () => ok({}), filers: async () => ok([]) },
    sources: {
      newest: async () => ok('1.0.0'),
      consumer: async () => ok({ pins: {}, basaltHead: null, waivers: { total: 0, withUpstream: 0 } }),
      library: async () => ok({ tag: null, commitsPast: 0, fragments: 0 }),
    },
    pageTrial: {
      config: async () => config,
      closed: async () => ok(closed),
      file: async (input: TrialSheet) => {
        const fresh = !filed.has(input.key)
        filed.set(input.key, input)
        return ok({ issue: `issue_${input.key}`, filed: fresh })
      },
    },
  } as unknown as BasaltDriftDeps
  const pass = async (): Promise<DriftPass> => {
    const out = await basaltDriftPass(deps)
    if (!out.ok) throw new Error(out.error.detail)
    return out.value
  }
  const days = (n: number) => clock.advance(n * DAY)
  return { pass, days, filed, closed }
}

describe('the weekly page trial', () => {
  test('nothing before `from`', async () => {
    const l = lab('2027-01-04')
    expect((await l.pass()).trial).toBeNull()
    expect(l.filed.size).toBe(0)
  })

  test('a paused basalt-ui gets none', async () => {
    const l = lab('2027-01-05', true)
    expect((await l.pass()).trial).toBeNull()
    expect(l.filed.size).toBe(0)
  })

  test('job 1 on 5 January, nothing again that week, job 2 seven days later', async () => {
    const l = lab('2027-01-05')
    expect((await l.pass()).trial).toBe('issue_page-trial:1')
    l.days(1)
    expect((await l.pass()).trial).toBeNull()
    l.days(6)
    expect((await l.pass()).trial).toBe('issue_page-trial:2')
    expect([...l.filed.values()].map((sheet) => sheet.title)).toEqual([
      'Page trial 1: overview',
      'Page trial 2: chart-answers',
    ])
  })

  test('week nine files job 1 again under its own key', async () => {
    const l = lab('2027-03-02')
    await l.pass()
    expect(l.filed.get('page-trial:9')?.title).toBe('Page trial 9: overview')
  })

  const emptyTrials = (n: number): ClosedTrial[] => Array.from({ length: n }, (_, i) => ({ week: i + 1, newGaps: 0 }))

  test('after eight trials with no new gap nothing is filed, after seven it is', async () => {
    const seven = lab('2027-03-02')
    seven.closed.push(...emptyTrials(7))
    expect((await seven.pass()).trial).toBe('issue_page-trial:9')

    const eight = lab('2027-03-02')
    eight.closed.push(...emptyTrials(8))
    expect((await eight.pass()).trial).toBeNull()
    expect(eight.filed.size).toBe(0)
  })

  test('a find, or a trial with no Report, among the newest eight keeps them going', async () => {
    for (const newGaps of [2, null]) {
      const l = lab('2027-04-06')
      l.closed.push(...emptyTrials(12).map((trial) => (trial.week === 6 ? { ...trial, newGaps } : trial)))
      expect((await l.pass()).trial).not.toBeNull()
    }
  })

  test('the count is read from the Report', () => {
    expect(newGapsOf('stand-ins: 2\nnew gaps: 0\n\n![page](a.png)')).toBe(0)
    expect(newGapsOf('New gaps: 3')).toBe(3)
    expect(newGapsOf('stand-ins: 2')).toBeNull()
  })
})
