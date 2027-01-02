import { describe, expect, test } from 'bun:test'
import { type BasaltDriftDeps, releaseDuePass } from '../../src/app/loops/basalt-drift.ts'
import {
  fragmentIssues,
  type PendingFragment,
  type PendingAsks,
  type ReleaseSheet,
} from '../../src/domains/basalt/release-due.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import type { PlanInRepo } from '../../src/kernel/plan-together.ts'
import { ok } from '../../src/kernel/result.ts'
import type { OpenBasaltIssue } from '../../src/read/basalt-issues.ts'

const AT = new Date('2026-12-26T08:00:00')
const HOUR = 3_600_000

/** basalt-ui with the given pending fragments, each committed `hours` before the first tick. */
function lab(fragments: PendingFragment[], plans: PlanInRepo[] = []) {
  const open: OpenBasaltIssue[] = []
  const filed: (ReleaseSheet & { repo: string })[] = []
  const clock = fixedClock(AT)
  const pending: PendingAsks = { tag: 'v3.13.0', fragments }
  const deps = {
    clock,
    projects: async () => [{ name: 'basalt-ui', repo: 'basalt-ui', work: false }],
    issues: async () => open,
    together: async () => ok(plans),
    sources: { asked: async () => ok(pending) },
    fileRelease: async (input: ReleaseSheet & { repo: string }) => {
      filed.push(input)
      open.push({ id: 'issue_1', project: 'basalt-ui', state: 'queued', title: input.title, since: clock.now() })
      return ok({ issue: 'issue_1', filed: true })
    },
  } as unknown as BasaltDriftDeps
  return { deps, filed, open, clock }
}

const ago = (hours: number) => new Date(AT.getTime() - hours * HOUR)

describe('the release a pending change waits for', () => {
  test('an asked change 6 hours old files one Issue that names the asked Issues; the next tick none', async () => {
    const l = lab([
      { committedAt: ago(6), issues: ['11580', '10853'] },
      { committedAt: AT, issues: ['11379'] },
    ])
    expect(await releaseDuePass(l.deps)).toEqual({ filed: 'issue_1', problems: [] })
    l.clock.advance(HOUR)
    expect(await releaseDuePass(l.deps)).toEqual({ filed: null, problems: [] })
    expect(l.filed).toHaveLength(1)
    expect(l.filed[0]).toMatchObject({
      repo: 'basalt-ui',
      key: 'release-due:basalt-ui:v3.13.0',
      title: 'Release basalt-ui: a change waits',
    })
    expect(l.filed[0]?.facts.what).toContain('issue_10853, issue_11379, issue_11580')
    expect(l.filed[0]?.facts.change).toContain('make release')
  })

  test('an asked change 4 hours old files none', async () => {
    const l = lab([{ committedAt: ago(4), issues: ['11580'] }])
    expect(await releaseDuePass(l.deps)).toEqual({ filed: null, problems: [] })
    expect(l.filed).toEqual([])
  })

  test('a change that names no Issue files none at 23 hours and one at 25 hours', async () => {
    const early = lab([{ committedAt: ago(23), issues: [] }])
    expect(await releaseDuePass(early.deps)).toEqual({ filed: null, problems: [] })
    expect(early.filed).toEqual([])

    const late = lab([{ committedAt: ago(25), issues: [] }])
    expect(await releaseDuePass(late.deps)).toEqual({ filed: 'issue_1', problems: [] })
    expect(late.filed[0]?.facts.what).toContain('1 basalt-ui change on master')
    expect(late.filed[0]?.facts.what).toContain('Asked: none.')
  })

  test('an open release Issue holds it, whoever filed it', async () => {
    const l = lab([{ committedAt: ago(6), issues: ['11580'] }])
    l.open.push({ id: 'issue_2', project: 'basalt-ui', state: 'working', title: 'Release basalt-ui 3.14.0', since: AT })
    await releaseDuePass(l.deps)
    expect(l.filed).toEqual([])
  })

  test('a fragment names its Issues in any quoting; one without the field names none', () => {
    expect(fragmentIssues('kind: Fixed\ncustom:\n    Issues: "11580"\n')).toEqual(['11580'])
    expect(fragmentIssues("custom:\n  Issues: '10853 10854'\n")).toEqual(['10853', '10854'])
    expect(fragmentIssues('kind: Fixed\nbody: fixes 12 things\n')).toEqual([])
  })
})

describe('a plan released together in basalt-ui', () => {
  const plan = (left: number, untested = 0): PlanInRepo => {
    const landed = new Map(Array.from({ length: 3 - left }, (_, i) => [`issue_${i + 1}` as IssueId, AT] as const))
    return {
      plan: 'basalt-ui/big',
      repo: 'basalt-ui',
      covered: true,
      rows: 3,
      left,
      issues: new Set(landed.keys()),
      landed,
      untested,
      ahead: new Set(),
    }
  }
  const asked = (hours: number): PendingFragment => ({ issues: ['12'], committedAt: ago(hours) })
  const filedFor = async (fragments: PendingFragment[], plans: PlanInRepo[]) => {
    const l = lab(fragments, plans)
    await releaseDuePass(l.deps)
    return l.filed.map((sheet) => sheet.facts.why)
  }

  test('an asked change waits while rows are still to land or their full run is open, and leaves once it is green', async () => {
    expect(await filedFor([asked(6)], [plan(1)])).toEqual([])
    expect(await filedFor([asked(6)], [plan(0, 3)])).toEqual([])
    expect(await filedFor([asked(1)], [plan(0)])).toEqual([
      'Every change of its plan has landed, and they leave in one release past v3.13.0.',
    ])
  })

  test('a change that came after the finished plan waits as any other', async () => {
    expect(await filedFor([asked(-1)], [plan(0)])).toEqual([])
  })

  test('the wait ends after 24 hours, and a plan that has landed nothing holds nothing', async () => {
    expect(await filedFor([asked(25)], [plan(1)])).toHaveLength(1)
    expect(await filedFor([asked(6)], [plan(3)])).toHaveLength(1)
  })
})
