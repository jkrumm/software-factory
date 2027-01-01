import { describe, expect, test } from 'bun:test'
import { pinOf, pinsOf, waiversOf } from '../../src/adapters/basalt/sources.ts'
import {
  basaltDriftLoop,
  basaltDriftPass,
  type BasaltDriftDeps,
  type BasaltDriftWiring,
  type DriftProject,
  driftDepsOf,
} from '../../src/app/loops/basalt-drift.ts'
import { teamWakes } from '../../src/app/team-wakes.ts'
import {
  dayOf,
  diffOf,
  type DriftRecord,
  driftDue,
  hashOf,
  type LibraryState,
  MAINTAINER,
  WAITING_MS,
} from '../../src/domains/basalt/drift.ts'
import type { ConsumerRead } from '../../src/domains/basalt/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import type { OpenBasaltIssue } from '../../src/read/basalt-issues.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

/** The state of 5 December 2026: basalt-ui 3.13.0 (the seventh release that day), basalt-server 1.7.0, consumers pinned at 1.5.0, 1.5.1 and 1.6.0, 73 untagged of 78 waivers. */
const AT = new Date('2026-12-06T08:00:00')

const projects: DriftProject[] = [
  { name: 'basalt-ui', repo: 'basalt-ui', work: false },
  { name: 'basalt-server', repo: 'basalt-server', work: false },
  { name: 'argo', repo: 'argo', work: false },
  { name: 'iris', repo: 'iris', work: false },
  { name: 'finances', repo: 'finances', work: false },
  { name: 'plain', repo: 'plain', work: false },
  { name: 'work-repo-1', repo: '/WorkRoot/work-repo-1', work: true },
]

const consumers: Record<string, ConsumerRead> = {
  argo: {
    pins: { 'basalt-ui': '3.12.0', 'basalt-server': '1.5.0' },
    basaltHead: 'a'.repeat(40),
    waivers: { total: 30, withUpstream: 2 },
  },
  iris: {
    pins: { 'basalt-ui': '3.13.0', 'basalt-server': '1.5.1' },
    basaltHead: 'b'.repeat(40),
    waivers: { total: 40, withUpstream: 3 },
  },
  finances: { pins: { 'basalt-server': '1.6.0' }, basaltHead: 'c'.repeat(40), waivers: { total: 8, withUpstream: 0 } },
  plain: { pins: {}, basaltHead: null, waivers: { total: 0, withUpstream: 0 } },
}

const libraries: Record<string, LibraryState> = {
  'basalt-ui': { tag: 'v3.13.0', commitsPast: 0, fragments: 0 },
  'basalt-server': { tag: 'v1.7.0', commitsPast: 2, fragments: 1 },
  'basalt-config': { tag: 'v1.1.1', commitsPast: 0, fragments: 0 },
}

interface Lab {
  deps: BasaltDriftDeps
  stored: DriftRecord[]
  opened: string[]
  npm: Record<string, string>
  consumers: Record<string, ConsumerRead>
  issues: OpenBasaltIssue[]
  handoffs: string[]
  failNpm: Set<string>
  clock: ReturnType<typeof fixedClock>
}

function lab(): Lab {
  const stored: DriftRecord[] = []
  const state: Lab = {
    stored,
    opened: [],
    npm: { 'basalt-ui': '3.13.0', 'basalt-server': '1.7.0', 'basalt-config': '1.1.1' },
    consumers: structuredClone(consumers),
    issues: [],
    handoffs: [],
    failNpm: new Set(),
    clock: fixedClock(AT),
    deps: undefined as unknown as BasaltDriftDeps,
  }
  state.deps = {
    clock: state.clock,
    projects: async () => projects,
    issues: async (names) => state.issues.filter((i) => names.includes(i.project)),
    rows: async () => [],
    handoffs: async () => state.handoffs,
    latest: async () => ok(stored.at(-1) ?? null),
    bumps: {
      clock: state.clock,
      sources: {
        release: async () => ok({ areas: [], notes: '' }),
        profiles: async () => ok([]),
      },
      filed: async () => ok([]),
      uiBumped: async () => ok({}),
      filers: async () => ok([]),
      file: async (input) => ok({ issue: `issue_${input.repo}`, filed: true, open: true }),
      amend: async () => ok(undefined),
      record: async () => ok(undefined),
    },
    fileRelease: async () => ok({ issue: 'issue_release', filed: true }),
    pageTrial: {
      config: async () => ({ from: '2027-01-05', everyDays: 7, seat: { tier: 'sonnet', effort: 'high' }, jobs: [] }),
      closed: async () => ok([]),
      file: async () => ok({ issue: 'issue_trial', filed: true }),
    },
    record: async (run) => {
      stored.push(run)
      return ok(undefined)
    },
    sources: {
      newest: async (library): Promise<Result<string>> =>
        state.failNpm.has(library) ? err(portError('gone', 'npm is down')) : ok(state.npm[library] ?? ''),
      consumer: async (repo) => {
        state.opened.push(repo)
        return ok(state.consumers[repo] ?? { pins: {}, basaltHead: null, waivers: { total: 0, withUpstream: 0 } })
      },
      library: async (repo, library) => {
        state.opened.push(repo)
        return ok(libraries[library] ?? { tag: null, commitsPast: 0, fragments: 0 })
      },
      asked: async () => ok({ tag: 'v3.13.0', fragments: [] }),
    },
  }
  return state
}

const pass = async (l: Lab) => {
  const out = await basaltDriftPass(l.deps)
  if (!out.ok) throw new Error(out.error.detail)
  return out.value
}

describe('the drift hash', () => {
  test('the first run stores the hash, the parts and the diff, and wakes nobody', async () => {
    const l = lab()
    const first = await pass(l)
    expect(first).toMatchObject({ changed: true, first: true, reasons: 0 })
    expect(l.stored).toHaveLength(1)
    const run = l.stored[0] as DriftRecord
    expect(run.hash).toBe(hashOf(run.parts))
    expect(run.parts.npm).toEqual(l.npm)
    expect(run.parts.pins.argo).toEqual({ 'basalt-ui': '3.12.0', 'basalt-server': '1.5.0' })
    expect(Object.keys(run.parts.pins).sort()).toEqual(['argo', 'finances', 'iris'])
    const total = Object.values(run.parts.waivers).reduce((n, w) => n + w.total, 0)
    const untagged = total - Object.values(run.parts.waivers).reduce((n, w) => n + w.withUpstream, 0)
    expect([total, untagged]).toEqual([78, 73])
    expect(run.diff.first).toBe(true)
    expect(run.diff.changes.length).toBeGreaterThan(0)
  })

  test('basalt-config is read from the basalt-server repo, which publishes it', async () => {
    const l = lab()
    await pass(l)
    expect(l.stored[0]?.parts.libraries).toEqual(libraries)
  })

  test('a second run with nothing changed writes nothing', async () => {
    const l = lab()
    await pass(l)
    const second = await pass(l)
    expect(second).toMatchObject({ changed: false, changes: 0, reasons: 0 })
    expect(l.stored).toHaveLength(1)
  })

  test('a new npm version changes the hash and wakes nobody', async () => {
    const l = lab()
    await pass(l)
    l.npm['basalt-ui'] = '3.14.0'
    const next = await pass(l)
    expect(next).toMatchObject({ changed: true, first: false })
    expect(l.stored).toHaveLength(2)
    expect(l.stored[1]?.diff.changes.map((c) => c.at)).toContain('npm/basalt-ui')
    expect(l.stored[1]?.diff.reasons).toEqual([])
  })

  test('a changed pin changes the hash and says which consumer moved to which version', async () => {
    const l = lab()
    await pass(l)
    l.consumers.argo = {
      ...(l.consumers.argo as ConsumerRead),
      pins: { 'basalt-ui': '3.13.0', 'basalt-server': '1.5.0' },
    }
    await pass(l)
    expect(l.stored[1]?.diff.reasons.map((r) => [r.kind, r.line])).toEqual([
      ['pin_changed', 'argo pins basalt-ui: 3.12.0 -> 3.13.0'],
    ])
  })

  test("a consumer's new basalt commit and a waiver count are part of the diff", async () => {
    const l = lab()
    await pass(l)
    l.consumers.iris = {
      ...(l.consumers.iris as ConsumerRead),
      basaltHead: 'd'.repeat(40),
      waivers: { total: 41, withUpstream: 3 },
    }
    await pass(l)
    const diff = l.stored[1]?.diff
    expect(diff?.reasons.map((r) => r.kind)).toEqual(['consumer_basalt_diff'])
    expect(diff?.changes.map((c) => c.at)).toContain('waivers/iris')
  })

  test('a library Issue waiting two hours wakes once; an adoption Issue of a consumer is a part, not a wake', async () => {
    const l = lab()
    const since = new Date(AT.getTime() - WAITING_MS - 60_000)
    l.issues = [
      { id: 'issue_10', project: 'basalt-ui', state: 'queued', title: 'A fix', since: new Date(AT.getTime() - 60_000) },
      { id: 'issue_11', project: 'argo', state: 'queued', title: 'Bump basalt-ui to 3.13.0', since },
      { id: 'issue_12', project: 'argo', state: 'queued', title: 'Unrelated change', since },
    ]
    await pass(l)
    expect(l.stored[0]?.parts.issues.map((i) => [i.id, i.waiting, i.adoption])).toEqual([
      ['issue_10', false, false],
      ['issue_11', true, true],
    ])
    l.clock.advance(WAITING_MS)
    await pass(l)
    expect(l.stored[1]?.diff.reasons.map((r) => [r.kind, r.subject])).toEqual([['library_issue_waiting', 'issue_10']])
  })

  test('an Issue whose state is waiting wakes once it has stood two hours, and not at the moment it enters that state', async () => {
    const l = lab()
    const issue = (state: string, since: Date): OpenBasaltIssue => ({
      id: 'issue_20',
      project: 'basalt-ui',
      state,
      title: 'A fix',
      since,
    })
    // working at the first run, waiting five minutes later: the state word alone is no wake
    l.issues = [issue('working', new Date(AT.getTime() - 60_000))]
    await pass(l)
    l.clock.advance(300_000)
    l.issues = [issue('waiting', l.clock.now())]
    await pass(l)
    expect(l.stored[1]?.diff.reasons).toEqual([])
    // two hours on, still waiting: now it wakes, though the state was waiting at the run before as well
    l.clock.advance(WAITING_MS)
    await pass(l)
    expect(l.stored[2]?.diff.reasons.map((r) => [r.kind, r.subject])).toEqual([['library_issue_waiting', 'issue_20']])
  })

  test('an open referral to the Maintainer is a hand-off wake', async () => {
    const l = lab()
    await pass(l)
    l.handoffs = ['referral-1']
    await pass(l)
    expect(l.stored[1]?.diff.reasons.map((r) => r.kind)).toEqual(['hand_off'])
  })

  test('a source that cannot be read keeps its last value: a failed day moves nothing, and nothing moves back the day after', async () => {
    const l = lab()
    await pass(l)
    l.failNpm.add('basalt-ui')
    const down = await pass(l)
    expect(down).toMatchObject({ changed: false })
    expect(down.problems).toHaveLength(1)
    expect(l.stored).toHaveLength(1)
    l.failNpm.clear()
    expect((await pass(l)).changed).toBe(false)
  })

  test('no work repo is opened', async () => {
    const l = lab()
    await pass(l)
    expect(l.opened).not.toContain('/WorkRoot/work-repo-1')
    // the libraries are read twice: as consumers of each other and for their own tag
    expect([...new Set(l.opened)].sort()).toEqual(
      ['argo', 'basalt-server', 'basalt-ui', 'finances', 'iris', 'plain'].sort(),
    )
  })

  test('the same parts in another key order are the same hash', () => {
    const a = {
      npm: { a: '1', b: '2' },
      pins: {},
      basaltHead: {},
      waivers: {},
      libraries: {},
      issues: [],
      handoffs: [],
    }
    const b = {
      npm: { b: '2', a: '1' },
      pins: {},
      basaltHead: {},
      waivers: {},
      libraries: {},
      issues: [],
      handoffs: [],
    }
    expect(hashOf(a)).toBe(hashOf(b))
    expect(diffOf(a, b).changes).toEqual([])
  })
})

describe('the day of the last finished read', () => {
  /** A loop as a fresh process makes it, over stores that outlive it. */
  const fresh = (l: Lab, days: string[], fails: { latest: boolean }) => {
    const uow = {
      run: async (work: (stores: never) => Promise<unknown>) =>
        work({
          planning: { projects: async () => [] },
          basaltIssues: async () => [],
          basaltRows: async () => [],
          team: memoryTeamStore(),
          loopReads: { classIssues: async () => ({}), pausedRepos: async () => [] },
          basalt: {
            latest: async () => {
              if (fails.latest) throw new Error('the database is down')
              return l.stored.at(-1) ?? null
            },
            record: async (run: DriftRecord) => void l.stored.push(run),
            checkedDay: async () => days.at(-1) ?? null,
            markDay: async (day: string) => void days.push(day),
          },
        } as never),
      inTransaction: () => false,
    }
    const npm: string[] = []
    const sources = {
      ...l.deps.sources,
      newest: async (library: string) => {
        npm.push(library)
        return ok('1.0.0')
      },
    }
    const loop = basaltDriftLoop({ intervalMs: 1, said: () => undefined }, {
      uow,
      clock: l.clock,
      wakesPerDay: 12,
      sources,
    } as unknown as BasaltDriftWiring)
    return { loop, reads: () => npm.length }
  }

  test('a new process on the same day starts no read, a pass somebody asked for does', async () => {
    const l = lab()
    const days: string[] = []
    const ok_ = { latest: false }
    await fresh(l, days, ok_).loop.run()
    expect(days).toEqual([dayOf(l.clock.now())])
    const again = fresh(l, days, ok_)
    await again.loop.run()
    expect(again.reads()).toBe(0)
    await again.loop.run(true)
    expect(again.reads()).toBeGreaterThan(0)
  })

  test('a failed read does not mark the day', async () => {
    const l = lab()
    const days: string[] = []
    await expect(fresh(l, days, { latest: true }).loop.run()).rejects.toThrow('the database is down')
    expect(days).toEqual([])
  })
})

describe('a run while the Maintainer is parked', () => {
  test('its reasons reach the first shift after the park, though the picture has not moved since', async () => {
    const l = lab()
    const team = memoryTeamStore()
    const wiring = {
      clock: l.clock,
      wakesPerDay: 12,
      uow: {
        run: async (work) =>
          work({
            team,
            basalt: {
              latest: async () => l.stored.at(-1) ?? null,
              record: async (run: DriftRecord) => void l.stored.push(run),
            },
          } as never),
        inTransaction: () => false,
      },
    } as Partial<BasaltDriftWiring> as BasaltDriftWiring
    const real = driftDepsOf(wiring)
    l.deps = { ...l.deps, latest: () => real.latest(), record: (run) => real.record(run) }
    await pass(l)
    const until = new Date('2026-12-07T00:00:00')
    await team.append({
      key: key('day-parked', MAINTAINER),
      member: MAINTAINER,
      at: l.clock.now(),
      kind: 'day_parked',
      payload: { day: dayOf(AT), spent: 6, allowance: 5, until: until.toISOString() },
    })
    l.consumers.argo = { ...(l.consumers.argo as ConsumerRead), basaltHead: 'd'.repeat(40) }
    await pass(l)
    const wakes = teamWakes({ uow: wiring.uow, clock: l.clock, wakesPerDay: 12 })
    expect(await wakes.next(MAINTAINER)).toEqual(ok(null))

    l.clock.advance(until.getTime() - l.clock.now().getTime())
    expect((await pass(l)).changed).toBe(false)
    const next = await wakes.open(MAINTAINER)
    expect(next.ok && next.value?.wakes.map((wake) => wake.reason)).toEqual([
      'argo changed its basalt paths (aaaaaaa -> ddddddd)',
    ])
  })
})

describe('the daily window', () => {
  test('acts from 07:00 host time, once a day', () => {
    const at = (h: number, day = 6) => new Date(2026, 11, day, h, 0, 0)
    expect(driftDue(at(6), null)).toBe(false)
    expect(driftDue(at(7), null)).toBe(true)
    expect(driftDue(at(9), dayOf(at(7)))).toBe(false)
    expect(driftDue(at(7, 7), dayOf(at(7)))).toBe(true)
  })
})

describe('the reads of a consumer', () => {
  test('pins are the versions the package.json files name, ranges stripped, several joined', () => {
    expect(pinOf('^1.5.0')).toBe('1.5.0')
    expect(pinOf('1.6.0')).toBe('1.6.0')
    expect(
      pinsOf([
        { dependencies: { 'basalt-ui': '3.13.0' }, devDependencies: { 'basalt-server': '1.5.0', other: '1.0.0' } },
        { dependencies: { 'basalt-ui': '3.12.0' } },
        'not a basaltFile',
        null,
      ]),
    ).toEqual({ 'basalt-ui': '3.12.0,3.13.0', 'basalt-server': '1.5.0' })
    expect(pinsOf([{ dependencies: { react: '19.0.0' } }])).toEqual({})
  })

  test('waivers count directives and ejected reasons, and the upstream mark', () => {
    const lines = [
      'ref:a.tsx:3:// oxlint-disable-next-line basalt/x -- upstream:4586',
      'ref:b.tsx:9:// oxlint-disable-next-line basalt/y -- no basalt-ui gap',
      'ref:c.css:1:/* stylelint-disable-next-line a -- stale reason */',
      '',
    ]
    expect(waiversOf(lines, ['Console palette', 'upstream:4700'])).toEqual({ total: 5, withUpstream: 2, noGap: 1 })
  })

  test('a reason ending "no basalt-ui gap" counts apart from untagged, and an upstream mark wins over it', () => {
    expect(waiversOf(['ref:d.css:2:/* stylelint-disable-next-line a -- no basalt-ui gap */'], [])).toEqual({
      total: 1,
      withUpstream: 0,
      noGap: 1,
    })
    expect(waiversOf(['ref:e.tsx:4:// oxlint-disable-next-line b -- upstream:12 no basalt-ui gap'], [])).toEqual({
      total: 1,
      withUpstream: 1,
      noGap: 0,
    })
    expect(
      waiversOf(
        ['ref:g.tsx:7:{/* oxlint-disable-next-line basalt/primitive-bypass -- plain room; no basalt-ui gap */}'],
        [],
      ),
    ).toEqual({
      total: 1,
      withUpstream: 0,
      noGap: 1,
    })
    expect(waiversOf(['ref:f.tsx:1:// oxlint-disable-next-line c -- own storage key'], [])).toEqual({
      total: 1,
      withUpstream: 0,
      noGap: 0,
    })
  })
})
