import { describe, expect, test } from 'bun:test'
import { type BasaltDriftDeps, releaseDuePass } from '../../src/app/loops/basalt-drift.ts'
import { fragmentIssues, type PendingAsks, type ReleaseSheet } from '../../src/domains/basalt/release-due.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { ok } from '../../src/kernel/result.ts'
import type { OpenBasaltIssue } from '../../src/read/basalt-issues.ts'

const AT = new Date('2026-12-26T08:00:00')
const HOUR = 3_600_000

/** basalt-ui with one asked fragment committed `hours` before the first tick. */
function lab(hours: number) {
  const open: OpenBasaltIssue[] = []
  const filed: (ReleaseSheet & { repo: string })[] = []
  const clock = fixedClock(AT)
  const pending: PendingAsks = {
    tag: 'v3.13.0',
    asked: [
      { committedAt: new Date(AT.getTime() - hours * HOUR), issues: ['11580', '10853'] },
      { committedAt: AT, issues: ['11379'] },
    ],
  }
  const deps = {
    clock,
    projects: async () => [{ name: 'basalt-ui', repo: 'basalt-ui', work: false }],
    issues: async () => open,
    sources: { asked: async () => ok(pending) },
    fileRelease: async (input: ReleaseSheet & { repo: string }) => {
      filed.push(input)
      open.push({ id: 'issue_1', project: 'basalt-ui', state: 'queued', title: input.title, since: clock.now() })
      return ok({ issue: 'issue_1', filed: true })
    },
  } as unknown as BasaltDriftDeps
  return { deps, filed, open, clock }
}

describe('the release an asked change waits for', () => {
  test('9 hours old files one Issue that names the asked Issues; the next tick none', async () => {
    const l = lab(9)
    expect(await releaseDuePass(l.deps)).toEqual({ filed: 'issue_1', problems: [] })
    l.clock.advance(HOUR)
    expect(await releaseDuePass(l.deps)).toEqual({ filed: null, problems: [] })
    expect(l.filed).toHaveLength(1)
    expect(l.filed[0]).toMatchObject({
      repo: 'basalt-ui',
      key: 'release-due:basalt-ui:v3.13.0',
      title: 'Release basalt-ui: an asked change waits',
    })
    expect(l.filed[0]?.facts.what).toContain('issue_10853, issue_11379, issue_11580')
    expect(l.filed[0]?.facts.change).toContain('make release')
  })

  test('7 hours old files none', async () => {
    const l = lab(7)
    expect(await releaseDuePass(l.deps)).toEqual({ filed: null, problems: [] })
    expect(l.filed).toEqual([])
  })

  test('an open release Issue holds it, whoever filed it', async () => {
    const l = lab(9)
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
