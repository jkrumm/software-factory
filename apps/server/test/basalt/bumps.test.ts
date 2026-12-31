import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { composeUow } from '../../src/compose-store.ts'
import { basaltBumpPass, type BumpDeps } from '../../src/app/loops/basalt-bumps.ts'
import { bumpDepsOf } from '../../src/app/loops/basalt-drift.ts'
import { cancelIssue } from '../../src/app/issue-owner.ts'
import type { NewIssueDeps } from '../../src/app/issue-new.ts'
import {
  statedVersion,
  breakingEntries,
  type BumpSheet,
  migratingSections,
  migrationLines,
  planBumps,
  type ReleaseNotes,
} from '../../src/domains/basalt/bumps.ts'
import type { BumpSources } from '../../src/domains/basalt/ports.ts'
import type { FinderIssue } from '../../src/domains/improve/finders.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok } from '../../src/kernel/result.ts'
import { currentSheet } from '../../src/kernel/sheet.ts'
import type { OpenBasaltIssue } from '../../src/read/basalt-issues.ts'
import { startWorld, value, type World } from '../planning/support.ts'

const AT = new Date('2026-12-05T08:00:00')

const row = (id: string, since: string, profiles?: string[]) => ({
  id,
  since,
  kind: 'replace',
  from: `basalt-ui#${id}`,
  to: 'New',
  ...(profiles ? { profiles } : {}),
})

const AREAS: ReleaseNotes['areas'] = [
  {
    name: 'cards.json',
    text: JSON.stringify({
      schema: 1,
      rows: [
        row('old-one', '3.8.0'),
        row('nine', '3.9.0', ['app']),
        row('twelve', '3.12.0', ['app']),
        row('thirteen', '3.13.0', ['app']),
        row('site-only', '3.13.0', ['site']),
        row('future', '3.14.0', ['app']),
      ],
      tokens: { valueShifts: [{ since: '3.13.0', token: '--basalt-shadow-card', from: 'a', to: 'b' }] },
    }),
  },
  {
    name: 'legacy-1x.json',
    text: JSON.stringify({ schema: 1, from: '>=1.40 <2', rows: [row('legacy', '3.13.0')] }),
  },
]

const CHANGELOG = `# Changelog

## [3.14.0](x) (2026-12-06)

### Breaking

* Not yet released on the 5th.

## [3.13.0](x) (2026-12-05)

### Breaking

* Cards draw no ring.

### Added

* Something else.

## [3.9.0](x) (2026-12-05)

### Fixed

* A fix.
`

const sources: BumpSources = {
  release: async (_repo, library) =>
    ok(library === 'basalt-ui' ? { areas: AREAS, notes: CHANGELOG } : { areas: [], notes: '# Migrating\n' }),
  profiles: async () => ok(['app']),
}

const WITHIN = ['argo', 'iris']
const CURRENT = ['rb', 'home', 'rollhook']
const PORTS = ['weatherorb', 'shutterflow', 'linewatch', 'finances', 'paper', 'modelpick']

const pins = (project: string, version: string) => [project, { 'basalt-ui': version }] as const

/** 5 December: npm at 3.13.0, two consumers behind within 3.x, three current, six on 2.29.0. */
const parts = (newest = '3.13.0') => ({
  npm: { 'basalt-ui': newest },
  pins: Object.fromEntries([
    pins('argo', '3.12.0'),
    pins('iris', '3.8.0'),
    ...CURRENT.map((p) => pins(p, '3.13.0')),
    ...PORTS.map((p) => pins(p, '2.29.0')),
  ]),
})

const projects = ['basalt-ui', ...WITHIN, ...CURRENT, ...PORTS].map((name) => ({ name, repo: name }))

interface Lab {
  deps: BumpDeps
  issues: FinderIssue[]
  filed: (BumpSheet & { repo: string; key: string })[]
  amended: (BumpSheet & { issue: string })[]
  clock: ReturnType<typeof fixedClock>
}

function lab(): Lab {
  const issues: FinderIssue[] = []
  const filed: Lab['filed'] = []
  const amended: Lab['amended'] = []
  const clock = fixedClock(AT)
  const keys = new Map<string, string>()
  const uiAt: Record<string, Date> = {}
  const deps: BumpDeps = {
    clock,
    sources,
    filed: async () => ok(issues.map((i) => ({ ...i }))),
    uiBumped: async () => ok({ ...uiAt }),
    filers: async () => ok([]),
    file: async (input) => {
      const before = keys.get(input.key)
      if (before) {
        const open = issues.find((i) => i.issue === before)?.outcome === null
        return ok({ issue: before, filed: false, open })
      }
      const issue = `issue_${filed.length + 1}`
      keys.set(input.key, issue)
      filed.push(input)
      return ok({ issue, filed: true, open: true })
    },
    amend: async (input) => {
      amended.push(input)
      return ok(undefined)
    },
    record: async ({ issue, project, keys: added }) => {
      const found = issues.find((i) => i.issue === issue)
      if (added.some((k) => k.includes(':basalt-ui@') && !found?.keys.includes(k))) uiAt[project] = clock.now()
      if (found) found.keys = [...new Set([...found.keys, ...added])]
      else {
        issues.push({
          issue,
          repo: project,
          keys: added,
          filedAt: clock.now(),
          closedAt: null,
          outcome: null,
          verdict: null,
        })
      }
      return ok(undefined)
    },
  }
  return { deps, issues, filed, amended, clock }
}

const run = (l: Lab, newest?: string, open: OpenBasaltIssue[] = [], rows: { project: string; text: string }[] = []) =>
  basaltBumpPass(l.deps, { projects, parts: parts(newest), open, rows })

const close = (l: Lab, project: string) => {
  for (const i of l.issues.filter((i) => i.repo === project)) {
    i.outcome = 'cancelled'
    i.closedAt = l.clock.now()
  }
}

describe('5 December', () => {
  test('a paused consumer gets no bump; the others get theirs', async () => {
    const l = lab()
    const pass = await basaltBumpPass(l.deps, {
      projects: projects.map((p) => (p.name === 'argo' ? { ...p, paused: true } : p)),
      parts: parts(),
      open: [],
    })
    expect(pass).toMatchObject({ filed: ['iris'], problems: [] })
  })

  test('an open plan row that bumps to the release files no Issue for that consumer', async () => {
    const l = lab()
    const rows = [{ project: 'argo', text: 'Bump basalt-ui to 3.13.0' }]
    expect((await run(l, '3.13.0', [], rows)).filed).toEqual(['iris'])
  })

  test('one bump each within the major with the rows from its pin, none when current, a line per major port', async () => {
    const l = lab()
    const pass = await run(l)
    expect(pass).toMatchObject({ filed: ['argo', 'iris'], amended: [], majors: 6, problems: [] })
    expect(l.filed.map((f) => [f.repo, f.title])).toEqual([
      ['argo', 'Bump basalt-ui'],
      ['iris', 'Bump basalt-ui'],
    ])
    const [argo, iris] = l.filed.map((f) => f.facts)
    expect(Object.keys(argo ?? {})).toEqual(['why', 'what', 'change', 'acceptance', 'decided', 'not'])
    expect(argo?.change).toContain('basalt-ui#thirteen')
    expect(argo?.change).toContain('token --basalt-shadow-card value a -> b')
    expect(argo?.change).toContain('3.13.0: * Cards draw no ring.')
    expect(argo?.change).toContain('migrate --from 3.12.0 --profile app --json')
    for (const absent of ['#twelve', '#nine', '#site-only', '#future', '#legacy', 'Not yet released']) {
      expect(argo?.change).not.toContain(absent)
    }
    for (const present of ['#nine', '#twelve', '#thirteen']) expect(iris?.change).toContain(present)
    expect(iris?.change).not.toContain('#old-one')
    expect(argo?.acceptance).toContain('upstream:<id>')
    expect(planBumps(parts()).majors.map((m) => m.line)).toHaveLength(6)
    expect(planBumps(parts()).majors[0]?.line).toBe('finances pins basalt-ui 2.29.0, npm has 3.13.0: a major port')
  })

  test('a second run files and amends nothing; a newer release amends the open ones and doubles none', async () => {
    const l = lab()
    await run(l)
    expect(await run(l)).toMatchObject({ filed: [], amended: [] })
    const next = await run(l, '3.14.0')
    // the three that were current are behind now; the two open ones take the new target
    expect(next.amended).toEqual(['argo', 'iris'])
    expect(next.filed).toEqual(['home', 'rb', 'rollhook'])
    expect(l.amended[0]?.facts.change).toContain('basalt-ui 3.12.0 -> 3.14.0')
    expect(await run(l, '3.14.0')).toMatchObject({ filed: [], amended: [] })
  })

  test('a target asked once is not asked again after its Issue closed; a newer basalt-ui one waits a week', async () => {
    const l = lab()
    await run(l)
    close(l, 'argo')
    expect(await run(l)).toMatchObject({ filed: [], amended: [] })
    expect((await run(l, '3.14.0')).filed).not.toContain('argo')
    l.clock.advance(7 * 24 * 3_600_000)
    expect((await run(l, '3.14.0')).filed).toEqual(['argo'])
  })

  test('basalt-ui is bumped at most once in 7 days; a basalt-server step stays daily', async () => {
    const l = lab()
    const at = (ui: string, server: string) =>
      basaltBumpPass(l.deps, {
        projects: [...projects, { name: 'basalt-server', repo: 'basalt-server' }],
        parts: {
          npm: { 'basalt-ui': ui, 'basalt-server': server },
          pins: { argo: { 'basalt-ui': '3.12.0', 'basalt-server': '1.5.0' } },
        },
        open: [],
      })
    const day = 24 * 3_600_000
    await at('3.13.0', '1.5.0')
    close(l, 'argo')
    l.clock.advance(3 * day)
    expect(await at('3.14.0', '1.5.0')).toMatchObject({ filed: [], amended: [] })
    expect(await at('3.14.0', '1.6.0')).toMatchObject({ filed: ['argo'] })
    expect(l.filed[1]?.title).toBe('Bump basalt-server')
    close(l, 'argo')
    // 7 days after the basalt-ui bump, the pass a minute earlier in the day than the filing was
    l.clock.advance(4 * day - 60_000)
    expect(await at('3.14.0', '1.6.0')).toMatchObject({ filed: ['argo'] })
    expect(l.filed[2]?.title).toBe('Bump basalt-ui')
  })

  test('the week counts from when basalt-ui was added to a bump, not from when the bump was filed', async () => {
    const l = lab()
    const at = (ui: string, server: string) =>
      basaltBumpPass(l.deps, {
        projects: [...projects, { name: 'basalt-server', repo: 'basalt-server' }],
        parts: {
          npm: { 'basalt-ui': ui, 'basalt-server': server },
          pins: { argo: { 'basalt-ui': '3.12.0', 'basalt-server': '1.5.0' } },
        },
        open: [],
      })
    const day = 24 * 3_600_000
    await at('3.12.0', '1.6.0')
    l.clock.advance(8 * day)
    expect(await at('3.13.0', '1.6.0')).toMatchObject({ amended: ['argo'] })
    close(l, 'argo')
    l.clock.advance(2 * day)
    expect(await at('3.14.0', '1.6.0')).toMatchObject({ filed: [], amended: [] })
  })

  test('a new Issue asks only for what no Issue carried before', async () => {
    const l = lab()
    const two = (server: string) =>
      basaltBumpPass(l.deps, {
        projects: [...projects, { name: 'basalt-server', repo: 'basalt-server' }],
        parts: {
          npm: { 'basalt-ui': '3.13.0', 'basalt-server': server },
          pins: { argo: { 'basalt-ui': '3.12.0', 'basalt-server': '1.5.0' } },
        },
        open: [],
      })
    await two('1.6.0')
    close(l, 'argo')
    l.clock.advance(24 * 3_600_000)
    expect(await two('1.7.0')).toMatchObject({ filed: ['argo'] })
    expect(l.filed[1]?.title).toBe('Bump basalt-server')
    // an amend of that Issue does not bring the cancelled target back either
    expect(await two('1.8.0')).toMatchObject({ amended: ['argo'] })
    expect(l.amended[0]?.title).toBe('Bump basalt-server')
  })

  test("the loop's own filing whose ledger row was lost is taken back, not held", async () => {
    const l = lab()
    const lost = { id: 'issue_90', project: 'argo', state: 'queued', title: 'Bump basalt-ui', since: AT }
    const filedKey = key('request', 'basalt-bump:argo:2026-12-04')
    expect(await run(l, '3.13.0', [{ ...lost, filedKey }])).toMatchObject({ amended: ['argo'], held: [] })
    expect(l.issues.map((i) => i.issue)).toContain('issue_90')
  })

  test("a plan row titled like a bump is not taken for the loop's own", async () => {
    const plan = { id: 'issue_91', project: 'argo', state: 'queued', title: 'Bump basalt-ui to 4', since: AT }
    const filedKey = key('plan', 'argo', 'port')
    expect(await run(lab(), '3.13.0', [{ ...plan, filedKey }])).toMatchObject({ held: ['argo'], amended: [] })
  })

  test('a bump that waits for the owner holds nothing: a week on, a fresh one carries the newest version', async () => {
    const l = lab()
    await run(l)
    const argo = l.filed.findIndex((f) => f.repo === 'argo')
    const waiting = { id: `issue_${argo + 1}`, project: 'argo', state: 'waiting', title: 'Bump basalt-ui', since: AT }
    const open = [{ ...waiting, waitingOnOwner: true }]
    // the same day the filing key answers the waiting Issue: nothing is recorded on it
    expect((await run(l, '3.14.0', open)).amended).not.toContain('argo')
    l.clock.advance(7 * 24 * 3_600_000)
    expect((await run(l, '3.14.0', open)).filed).toContain('argo')
    expect((await run(l, '3.15.0', open)).amended).toContain('argo')
    expect(l.amended.map((a) => a.issue)).not.toContain(waiting.id)
    const hand = { ...waiting, id: 'issue_90', title: 'Bump basalt-ui to 3.13.0', waitingOnOwner: true }
    expect((await run(lab(), '3.14.0', [hand])).filed).toContain('argo')
  })

  test('a bump filed by hand holds the consumer; a shipped one of the finder is not amended', async () => {
    const l = lab()
    const hand = { id: 'issue_90', project: 'argo', state: 'queued', title: 'Bump basalt-ui to 3.13.0', since: AT }
    expect(await run(l, '3.13.0', [hand])).toMatchObject({ filed: ['iris'], held: ['argo'] })
    const shipped = { ...hand, id: 'issue_1', project: 'iris', state: 'watching', title: 'Bump basalt-ui' }
    expect((await run(l, '3.14.0', [shipped])).amended).toEqual([])
  })
})

describe("the release's own bump", () => {
  const released = (over: Partial<OpenBasaltIssue> = {}): OpenBasaltIssue => ({
    id: 'issue_90',
    project: 'argo',
    state: 'queued',
    title: 'basalt-ui 3.13.0',
    since: AT,
    source: 'agent:basalt-ui',
    ...over,
  })
  const argo = (l: Lab, open: OpenBasaltIssue, newest = '3.14.0') =>
    basaltBumpPass(l.deps, { projects, parts: parts(newest), open: [open] })

  test('an open one is amended to the newer target and no second Issue is filed', async () => {
    const l = lab()
    const pass = await argo(l, released())
    expect(pass).toMatchObject({ amended: ['argo'], held: [] })
    expect(pass.filed).not.toContain('argo')
    expect(l.amended[0]).toMatchObject({ issue: 'issue_90' })
    expect(l.amended[0]?.facts.change).toContain('basalt-ui 3.12.0 -> 3.14.0')
    expect(l.issues.find((i) => i.issue === 'issue_90')?.keys).toEqual(['basalt-bump:basalt-ui@3.14.0'])
  })

  test('one at work or watched holds the consumer', async () => {
    for (const state of ['working', 'watching']) {
      const pass = await argo(lab(), released({ state }))
      expect(pass).toMatchObject({ held: ['argo'], amended: [] })
      expect(pass.filed).not.toContain('argo')
    }
  })

  test('one without its package among the steps holds: an amend would take it out', async () => {
    const pass = await argo(lab(), released({ title: 'basalt-server 1.2.0', source: 'agent:basalt-server' }))
    expect(pass).toMatchObject({ held: ['argo'], amended: [] })
  })

  test('the 7 days never take its own package out, and another release bump keeps its package', async () => {
    const l = lab()
    const both = (open: OpenBasaltIssue[]) =>
      basaltBumpPass(
        { ...l.deps, uiBumped: async () => ok({ argo: new Date(AT.getTime() - 3 * 24 * 3_600_000) }) },
        {
          projects: [...projects, { name: 'basalt-server', repo: 'basalt-server' }],
          parts: {
            npm: { 'basalt-ui': '3.13.0', 'basalt-server': '1.6.0' },
            pins: { argo: { 'basalt-ui': '3.12.0', 'basalt-server': '1.5.0' } },
          },
          open,
        },
      )
    expect(await both([released()])).toMatchObject({ amended: ['argo'] })
    expect(l.amended[0]?.facts.change).toContain('basalt-ui 3.12.0 -> 3.13.0, basalt-server 1.5.0 -> 1.6.0')
    const server = released({ id: 'issue_91', title: 'basalt-server 1.6.0', source: 'agent:basalt-server' })
    l.issues.length = 0
    await both([released(), server])
    expect(l.amended.at(-1)).toMatchObject({ issue: 'issue_91', title: 'Bump basalt-server' })
  })

  test('shipped 3 days ago it holds basalt-ui and not basalt-server', async () => {
    const l = lab()
    const pass = await basaltBumpPass(
      { ...l.deps, uiBumped: async () => ok({ argo: new Date(AT.getTime() - 3 * 24 * 3_600_000) }) },
      {
        projects: [...projects, { name: 'basalt-server', repo: 'basalt-server' }],
        parts: {
          npm: { 'basalt-ui': '3.13.0', 'basalt-server': '1.6.0' },
          pins: { argo: { 'basalt-ui': '3.12.0', 'basalt-server': '1.5.0' } },
        },
        open: [],
      },
    )
    expect(pass.filed).toEqual(['argo'])
    expect(l.filed[0]?.title).toBe('Bump basalt-server')
  })

  test("a person's bump holds, under the other two titles too", async () => {
    for (const title of [
      'Bump basalt-ui, basalt-config',
      'Bump basalt-ui to the latest 3.x release',
      'basalt-ui 3.13.0',
    ]) {
      const pass = await argo(lab(), released({ title, source: null }))
      expect(pass).toMatchObject({ held: ['argo'], amended: [] })
    }
  })

  test("a person's bump holds beside a release's one, also once that one is in the ledger", async () => {
    const l = lab()
    const server = released({ title: 'basalt-server 1.6.0', source: 'agent:basalt-server' })
    const hand = released({ id: 'issue_91', title: 'Bump basalt-ui', source: null })
    const both = () => basaltBumpPass(l.deps, { projects, parts: parts('3.14.0'), open: [server, hand] })
    expect(await both()).toMatchObject({ held: ['argo'], amended: [] })
    await l.deps.record({ issue: server.id, project: 'argo', keys: ['basalt-bump:basalt-server@1.6.0'] })
    expect(await both()).toMatchObject({ held: ['argo'], amended: [] })
  })

  test('the newest release bump is the one amended, by number and not by the text of the id', async () => {
    const l = lab()
    await basaltBumpPass(l.deps, {
      projects,
      parts: parts('3.14.0'),
      // as the reader gives them: issue_13110 sorts before issue_2864
      open: [released({ id: 'issue_13110' }), released({ id: 'issue_2864' })],
    })
    expect(l.amended.map((a) => a.issue)).toEqual(['issue_13110'])
  })

  test("the sheet names the app's own asks of the range, and asks for doctor", async () => {
    const l = lab()
    const notes = `## 3.13.0\n\n* A. <!-- upstream: 12, 13 -->\n* B. <!-- upstream: 14 -->\n\n## 3.12.0\n\n* C. <!-- upstream: 15 -->\n`
    await run({
      ...l,
      deps: {
        ...l.deps,
        sources: { ...sources, release: async () => ok({ areas: [], notes }) },
        filers: async (numbers) =>
          ok(
            numbers.map((number) => ({
              number,
              source: number === 12 ? 'agent:argo' : number === 14 ? 'agent:iris' : null,
              plan: number === 13 ? 'argo:photos' : null,
            })),
          ),
      },
    })
    const change = l.filed.find((f) => f.repo === 'argo')?.facts.change
    expect(change).toContain('Use each of these, or say why not: 12, 13')
    expect(change).toContain('basalt-ui doctor')
  })
})

describe('what a bump quotes', () => {
  const MIGRATING = `# Migrating

## Doctor: the release after basalt-server 1.6.0

Run the doctor.

## basalt-config 1.1.1 and basalt-server 1.5.2: lint and doctor

Move the lint.

## No step: basalt-server 1.3.0, 1.5.1 and 1.6.0

Nothing.

## Adopting 1.0

Start here.
`

  test('the MIGRATING.md sections between pin and target, per library', () => {
    const heads = (library: 'basalt-server' | 'basalt-config', from: string, to: string) =>
      migratingSections(MIGRATING, { library, from, to }).map((s) => s.split('\n')[0])
    expect(heads('basalt-server', '1.5.1', '1.7.0')).toEqual([
      '### Doctor: the release after basalt-server 1.6.0',
      '### basalt-config 1.1.1 and basalt-server 1.5.2: lint and doctor',
      '### No step: basalt-server 1.3.0, 1.5.1 and 1.6.0',
    ])
    expect(heads('basalt-server', '1.5.2', '1.6.0')).toEqual(['### No step: basalt-server 1.3.0, 1.5.1 and 1.6.0'])
    expect(heads('basalt-config', '1.1.0', '1.1.1')).toHaveLength(1)
    expect(heads('basalt-config', '1.1.1', '1.1.2')).toEqual([])
  })

  test('rows by profile and range; Breaking entries only', () => {
    expect(migrationLines(AREAS, { from: '3.12.0', to: '3.13.0' }, ['site'])).toEqual([
      '- 3.13.0 site-only [replace] basalt-ui#site-only -> New',
      '- 3.13.0 token --basalt-shadow-card value a -> b',
    ])
    expect(breakingEntries(CHANGELOG, { from: '3.8.0', to: '3.13.0' })).toEqual(['3.13.0: * Cards draw no ring.'])
  })

  test('a row that takes a pin to the target or past it holds that step; an older target or no version does not', () => {
    const argo = (text: string) => planBumps(parts(), [{ project: 'argo', text }]).bumps.map((b) => b.project)
    for (const held of [
      'Bump basalt-ui to 3.13.0',
      'Pin exactly: basalt-ui 3.12.0 -> 3.14.0 in both package.json files.',
      'Pin `basalt-ui` 3.13.0 or newer and delete the copies.',
    ]) {
      expect(argo(held)).toEqual(['iris'])
    }
    for (const open of [
      'Bump basalt-ui to 3.12.5',
      'Bump basalt-ui to the release that holds the profile',
      'Pin basalt-ui-draw 3.13.0',
      'argo ships basalt-ui 3.13.0',
    ]) {
      expect(argo(open)).toEqual(['argo', 'iris'])
    }
  })

  test("a library's own workspace pins and a pin that is no version are no bump", () => {
    const plan = planBumps({
      npm: { 'basalt-server': '1.7.0', 'basalt-config': '1.1.1' },
      pins: { 'basalt-server': { 'basalt-config': '1.1.0' }, app: { 'basalt-server': 'workspace:*' } },
    })
    expect(plan).toEqual({ bumps: [], majors: [] })
  })
})

describe('the filing path on Postgres', () => {
  let world: World
  beforeAll(async () => {
    world = await startWorld()
  })
  afterAll(() => world.stop())

  test('open plan rows count for the repo they target; done rows and unfiled rows of a closed plan do not', async () => {
    const facts = { why: 'behind basalt-ui 3.13.0', change: 'Bump basalt-ui to 3.13.0' }
    for (const [owner, name, plan, open, repo] of [
      ['lab', 'open-row', 'p', true, null],
      ['lab', 'done-row', 'p', false, null],
      ['lab', 'later-row', 'later', true, null],
      ['basalt-ui', 'cross-row', 'p', true, 'lab'],
      ['lab', 'other-row', 'p', true, 'iris'],
    ] as const) {
      await world.db.sql`
        INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
        VALUES (${owner}, ${name}, ${plan}, ${`docs/plan/${plan}/${name}.yaml`}, ${open}, 'b', 'c',
          ${{ title: name, ...(repo ? { repo } : {}) }}, ${facts}, ${AT})`
    }
    await world.db.sql`
      INSERT INTO factory.plan_events (plan_id, at, kind, actor) VALUES ('lab/later', ${AT}, 'closed', 'owner')`
    // a row of the closed plan that was filed before still has its Issue: it counts
    await world.db.sql`
      INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
      VALUES ('lab', 'filed-row', 'later', 'docs/plan/later/filed-row.yaml', true, 'b', 'c', ${{ title: 'filed-row' }}, ${facts}, ${AT})`
    const filedAs = await world.file({ repo: 'lab' })
    await world.db.sql`
      INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('lab', 'filed-row', ${filedAs}, ${AT})`
    const rows = value(await composeUow(world.db.sql).run(async ({ basaltRows }) => ok(await basaltRows(['lab']))))
    expect(rows).toEqual(
      ['cross-row', 'filed-row', 'open-row'].map((name) => ({
        project: 'lab',
        text: `${name}\nBump basalt-ui to 3.13.0`,
      })),
    )
    await world.db.sql`DELETE FROM factory.plan_rows`
    await world.db.sql`DELETE FROM factory.planning_filed_rows`
  })

  test("a release's shipped bump counts for the 7 days, and filers are read from the filing", async () => {
    const uow = composeUow(world.db.sql)
    const release = await world.file({ repo: 'iris', title: 'basalt-ui 3.13.0' })
    await world.db.sql`
      UPDATE factory.issue_events SET payload = payload || ${{ filer: { source: 'agent:basalt-ui', plan: 'iris:row' } }}
      WHERE issue_id = ${release} AND kind = 'filed'`
    await world.db.sql`
      INSERT INTO factory.issue_events (id, issue_id, version, at, kind, actor, result, to_state, payload, key)
      SELECT 'shipped_' || issue_id, issue_id, version + 100, ${AT}, 'shipped', 'lead', 'applied', 'watching', '{}', 'shipped_' || issue_id
      FROM factory.issue_events WHERE issue_id = ${release} AND kind = 'filed'`
    const deps = bumpDepsOf({ uow, clock: world.clock, sources: sources as never, filing: {} as NewIssueDeps })
    expect(value(await deps.uiBumped()).iris).toEqual(AT)
    expect(value(await deps.filers([Number(release.slice('issue_'.length))]))).toMatchObject([
      { source: 'agent:basalt-ui', plan: 'iris:row' },
    ])
    await world.db.sql`DELETE FROM factory.issue_events WHERE issue_id = ${release} AND kind = 'shipped'`
  })

  test('files a Haiku chore of the factory under the finder, amends it to a newer release, and files no second one', async () => {
    const uow = composeUow(world.db.sql)
    const filing = {
      ...world.deps,
      uow,
      locate: async (repo: string) => ok(`/src/${repo}`),
      roles: { role: async () => ok({ tier: 'sonnet', effort: 'high' }) },
    } as unknown as NewIssueDeps
    const deps = bumpDepsOf({
      uow,
      clock: world.clock,
      sources: sources as never,
      filing,
    })
    const pass = (newest: string) =>
      basaltBumpPass(deps, {
        projects,
        parts: { npm: { 'basalt-ui': newest }, pins: { argo: { 'basalt-ui': '3.12.0' } } },
        open: [],
      })
    expect(await pass('3.13.0')).toMatchObject({ filed: ['argo'], problems: [] })
    expect(await pass('3.14.0')).toMatchObject({ filed: [], amended: ['argo'], problems: [] })
    expect(await pass('3.14.0')).toMatchObject({ filed: [], amended: [] })

    const issues = value(await deps.filed())
    expect(issues.map((i) => [i.repo, i.outcome, i.keys.toSorted()])).toEqual([
      ['argo', null, ['basalt-bump:basalt-ui@3.13.0', 'basalt-bump:basalt-ui@3.14.0']],
    ])
    expect(Object.keys(value(await deps.uiBumped()))).toEqual(['argo'])
    expect(value(await deps.filers([999_999]))).toEqual([])
    const id = issues[0]?.issue as IssueId
    const history = value(await uow.run(async ({ work }) => ok(await work.history(id)))) ?? []
    expect(history[0]).toMatchObject({
      kind: 'filed',
      actor: 'factory',
      payload: { kind: 'chore', origin: 'factory', seat: { tier: 'haiku', effort: 'high' } },
    })
    expect(currentSheet(history).sheet.facts.find((f) => f.name === 'change')?.value).toContain('3.12.0 -> 3.14.0')

    // the reader's filing key is what tells the loop's own Issue from any other
    const open = value(await uow.run(async ({ basaltIssues }) => ok(await basaltIssues(['argo']))))
    expect(open[0]?.filedKey?.startsWith(key('request', 'basalt-bump:argo:'))).toBe(true)
    expect(open[0]?.waitingOnOwner).toBe(false)
    await world.db.sql`UPDATE factory.issues SET state = 'waiting', wait_reason = 'errand' WHERE id = ${id}`
    const waits = value(await uow.run(async ({ basaltIssues }) => ok(await basaltIssues(['argo']))))
    expect(waits[0]?.waitingOnOwner).toBe(true)
    await world.db
      .sql`UPDATE factory.issues SET state = ${open[0]?.state ?? 'settling'}, wait_reason = NULL WHERE id = ${id}`

    // an open Errand asks him too, whatever the Issue's state
    await world.db.sql`
      INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at)
      VALUES ('errand_9', 'k9', ${id}, 1, 'Probe errand', ${AT})`
    const asks = value(await uow.run(async ({ basaltIssues }) => ok(await basaltIssues(['argo']))))
    expect(asks[0]?.waitingOnOwner).toBe(true)
    await world.db.sql`DELETE FROM factory.errands WHERE id = 'errand_9'`

    value(await cancelIssue(filing, { issueId: id, reason: 'no', actor: 'owner' }))
    expect(await pass('3.14.0')).toMatchObject({ filed: [], amended: [] })
    // closed between the ledger read and the amend: the refusal is an error, so no target is recorded on it
    const late = await deps.amend({
      issue: id,
      title: 'Bump basalt-ui',
      name: 'Bump basalt-ui',
      facts: { why: 'late', what: '', change: '', acceptance: '', decided: '', not: '' },
      call: 'late',
      reason: 'late',
    })
    expect(late.ok).toBe(false)
  })
})

describe("the version a bump's ship states", () => {
  test('the newest one given to that package, never a sibling package’s', () => {
    expect(statedVersion('The Console runs on basalt-ui 3.71.0.', 'basalt-ui')).toBe('3.71.0')
    expect(statedVersion('Moved basalt-ui from 3.67.0 to `3.71.0`.', 'basalt-ui')).toBe('3.71.0')
    expect(statedVersion('basalt-ui@3.71.0 and basalt-server 4.0.0 are in use.', 'basalt-ui')).toBe('3.71.0')
    expect(statedVersion('The page has a new table.', 'basalt-ui')).toBeNull()
  })
})
