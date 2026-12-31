import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  type PlanGraphModel,
  type PlanGraphNode,
  PlanListModel,
  PlanRoadmapServed,
  PlanRoadmapModel,
  PlanRoadmapShort,
} from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { letterPlansOf } from '../../src/app/loops/letter.ts'
import { planOver } from '../../src/kernel/plan-state.ts'
import { groupOf } from '../../src/read/plan-group.ts'
import {
  type GateFact,
  type PlanRoadmapFacts,
  planRoadmapOf,
  plannedOf,
  projectNameOf,
  shortNameOf,
} from '../../src/read/plan-roadmap.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-09T12:00:00Z')

const root = (
  cls: NonNullable<PlanGraphNode['root']>['class'],
  why: string,
  over: Partial<NonNullable<PlanGraphNode['root']>> = {},
): NonNullable<PlanGraphNode['root']> => ({ class: cls, why, ref: 'elsewhere', since: null, gate: null, ...over })
const node = (key: string, over: Partial<PlanGraphNode> = {}): PlanGraphNode => ({
  id: `row:app:${key}`,
  key,
  repo: 'app',
  title: `title of ${key}`,
  short: `title of ${key}`,
  issue: null,
  state: 'row',
  closed: false,
  outcome: null,
  closedAt: null,
  seat: null,
  root: null,
  gates: [],
  minutes: 60,
  ...over,
})
const issue = (n: number, key: string, over: Partial<PlanGraphNode> = {}): PlanGraphNode =>
  node(key, { id: `issue_${n}`, issue: n, state: 'queued', ...over })
const closedIssue = (n: number, key: string, outcome = 'done'): PlanGraphNode =>
  issue(n, key, { state: 'closed', closed: true, outcome })
const needs = (from: string, to: string, over: Partial<PlanGraphModel['edges'][number]> = {}) => ({
  from,
  to,
  kind: 'needs' as const,
  days: null,
  held: false,
  satisfied: false,
  ...over,
})

const facts = (plan: string, over: Partial<PlanRoadmapFacts> & { nodes: PlanGraphNode[] }): PlanRoadmapFacts => {
  const { nodes, graph, ...rest } = over
  return {
    plan: `app/${plan}`,
    product: 'app',
    title: `The ${plan} plan`,
    name: `The ${plan} plan`,
    about: ['app'],
    unknownAbout: [],
    outcome: null,
    drained: false,
    measures: new Map(),
    projectName: (repo) => repo,
    status: 'active',
    graph: graph ?? { at: NOW.toISOString(), plan: `app/${plan}`, nodes, edges: [], chunks: {}, critical: [] },
    closedAt: new Map(),
    gates: new Map(),
    ...rest,
  }
}
const withEdges = (f: PlanRoadmapFacts, edges: PlanGraphModel['edges'], chunks: PlanGraphModel['chunks'] = {}) => ({
  ...f,
  graph: { ...f.graph, edges, chunks },
})

const at = (iso: string) => new Date(iso)
const over = planOver({ now: NOW, at: NOW, built: 1 })
const ownerGate = (when: string): GateFact => ({ kind: 'owner', ref: 'Ship it?', at: at(when), default: 'yes' })

describe('planRoadmapOf: four plans of 9 December', () => {
  const building = withEdges(
    facts('build', {
      nodes: [
        closedIssue(1, 'b-v1-one'),
        closedIssue(2, 'b-v1-two'),
        closedIssue(3, 'b-v1-old'),
        issue(4, 'b-cutover-go', { state: 'working' }),
        node('b-docs-write', { minutes: 120, root: root('work', 'running') }),
        closedIssue(5, 'b-docs-dropped', 'dropped'),
      ],
      closedAt: new Map([
        ['issue_1', at('2026-12-09T08:00:00Z')],
        ['issue_2', at('2026-12-08T22:00:00Z')],
        ['issue_3', at('2026-11-20T10:00:00Z')],
      ]),
    }),
    [needs('issue_4', 'row:app:b-docs-write')],
    { Launch: ['v1', 'cutover'] },
  )
  const gated = withEdges(
    facts('gated', {
      nodes: [
        node('g-one-ask', { gates: ['owner'], root: root('gate', 'owner gate') }),
        node('g-one-after', { root: root('gate', 'waits for g-one-ask') }),
      ],
      gates: new Map([['row:app:g-one-ask', [ownerGate('2026-12-12T00:00:00Z')]]]),
    }),
    [needs('row:app:g-one-ask', 'row:app:g-one-after')],
  )
  const datedRows = withEdges(
    facts('dated', {
      nodes: [
        node('d-read-a', { gates: ['date'], root: root('gate', 'not before 2027-03-02') }),
        node('d-read-b', { root: root('gate', 'waits for d-read-a') }),
      ],
      gates: new Map([
        ['row:app:d-read-a', [{ kind: 'date', ref: '2027-03-02', at: at('2027-03-02T00:00:00Z'), default: null }]],
      ]),
    }),
    [needs('row:app:d-read-a', 'row:app:d-read-b')],
  )
  const dated = {
    ...datedRows,
    measures: new Map([
      ['d-read-a', 'lead time'],
      ['d-read-b', null],
    ]),
  }
  const held = facts('held', {
    status: 'paused',
    nodes: [node('s-one-x', { root: root('stranded', 'a paused plan') }), closedIssue(9, 's-one-done')],
  })

  const card = { verdict: 'not_measured' as const, figures: [], notReached: [], elsewhere: [], left: [], pictures: [] }
  const model = planRoadmapOf({
    now: NOW,
    plans: [building, gated, dated, held],
    recent: [
      {
        plan: 'app/a',
        product: 'app',
        name: 'A',
        outcome: null,
        shipped: 3,
        built: 3,
        total: 3,
        at: NOW.toISOString(),
        now: over,
        card,
        documents: [],
        documentCount: 0,
      },
      {
        plan: 'app/b',
        product: 'app',
        name: 'B',
        outcome: 'B works',
        shipped: 1,
        built: 1,
        total: 1,
        at: NOW.toISOString(),
        now: over,
        card,
        documents: [],
        documentCount: 0,
      },
    ],
  })
  const by = new Map(model.entries.map((entry) => [entry.plan, entry]))

  test('the number of plans done lately is the one given, none of them drawn as an entry', () => {
    expect(model.doneRecently).toBe(2)
    expect(model.entries).toHaveLength(4)
  })

  test('a plan that only waits on a date is an entry too, proving, with its proof date; no plan is folded', () => {
    expect(model.entries.map((entry) => entry.plan)).toEqual(['app/build', 'app/gated', 'app/dated', 'app/held'])
    expect(by.get('app/dated')).toMatchObject({
      state: 'waiting_for_date',
      phase: 'proving',
      built: 0,
      buildTotal: 0,
      proofDate: '2027-03-02T00:00:00.000Z',
      measures: [
        { row: 'd-read-a', figure: 'lead time', at: '2027-03-02T00:00:00.000Z' },
        { row: 'd-read-b', figure: 'title of d-read-b', at: null },
      ],
    })
    expect(model.folded).toEqual({ count: 0, items: [], next: null, plans: [] })
    expect(PlanRoadmapModel.parse(model)).toEqual(model)
  })

  test('a building plan: rows by class, chunks by plan.md name then segment, closes per day, the path', () => {
    const entry = by.get('app/build')
    expect(entry).toMatchObject({
      title: 'The build plan',
      state: 'building',
      rows: { done: 3, inWork: 1, waiting: 1, held: 0, total: 5 },
      chunks: [
        { name: 'Launch', done: 3, total: 4 },
        { name: 'docs', done: 0, total: 1 },
      ],
      // no filing times here, so no pace: the running row and the one behind it, (60 + 120) minutes
      end: { hoursLeft: 3, by: 'chain' },
      next: '1 at work, then the last one',
      marks: [],
    })
    expect(entry?.closed).toHaveLength(14)
    expect(entry?.closed[0]).toEqual({ day: '2026-11-26', rows: 0 })
    expect(entry?.closed.at(-1)).toEqual({ day: '2026-12-09', rows: 1 })
    expect(entry?.closed.at(-2)).toEqual({ day: '2026-12-08', rows: 1 })
    expect(entry?.closed.reduce((sum, day) => sum + day.rows, 0)).toBe(2)
  })

  test('a plan that waits on the owner names the gate with its default date; the path runs from that date', () => {
    expect(by.get('app/gated')).toMatchObject({
      state: 'waits_on_you',
      rows: { done: 0, inWork: 0, waiting: 2, held: 0, total: 2 },
      marks: [
        {
          kind: 'owner',
          row: 'g-one-ask',
          at: '2026-12-12T00:00:00.000Z',
          days: null,
          ref: 'Ship it?',
          default: 'yes',
        },
      ],
      // the default is taken 2.5 days from now, then the two rows of an hour each
      end: { by: 'date', why: null },
    })
  })

  test('a paused plan reads paused; its path is unknown', () => {
    expect(by.get('app/held')).toMatchObject({
      state: 'paused',
      rows: { done: 1, inWork: 0, waiting: 0, held: 1, total: 2 },
      end: { endsAt: null, hoursLeft: null, by: 'unknown', why: 'Paused' },
    })
  })
})

describe('planRoadmapOf: now, where a plan stands', () => {
  const nowOf = (f: PlanRoadmapFacts) => planRoadmapOf({ now: NOW, plans: [f], recent: [] }).entries[0]?.now
  const dated = (id: string, iso: string): [string, GateFact[]] => [
    id,
    [{ kind: 'date', ref: iso.slice(0, 10), at: at(iso), default: null }],
  ]
  const dateRoot = (ref: string) => root('gate', 'date', { ref, gate: { kind: 'date', ref: null, nextCheck: null } })

  test('rows behind a dated row wait for its date', () => {
    const f = withEdges(
      facts('p', {
        nodes: [
          closedIssue(1, 'a-b-done'),
          node('a-b-date', { gates: ['date'], root: dateRoot('row:app:a-b-date') }),
          node('a-b-after', { root: dateRoot('row:app:a-b-date') }),
        ],
        gates: new Map([dated('row:app:a-b-date', '2026-12-25T00:00:00Z')]),
      }),
      [needs('row:app:a-b-date', 'row:app:a-b-after')],
    )
    expect(nowOf(f)).toEqual({
      state: 'waiting',
      holder: 'date',
      since: null,
      until: '2026-12-25T00:00:00.000Z',
      sentence: '1 of 3 shipped. The rest starts on 25 December.',
    })
  })

  test('an owner gate waits for him; behind a date it does not yet', () => {
    const asks = node('a-b-ask', { gates: ['owner'], root: root('owner', 'owner gate', { ref: 'row:app:a-b-ask' }) })
    expect(nowOf(facts('p', { nodes: [asks] }))).toMatchObject({ state: 'waiting', holder: 'you' })
    const behind = withEdges(
      facts('p', {
        nodes: [node('a-b-date', { gates: ['date'], root: dateRoot('row:app:a-b-date') }), asks],
      }),
      [needs('row:app:a-b-date', 'row:app:a-b-ask')],
    )
    expect(nowOf(behind)).toMatchObject({ state: 'waiting', holder: 'date' })
  })

  test('paused reads later and waits for him', () => {
    const f = facts('p', { status: 'paused', nodes: [issue(1, 'a-b-c', { state: 'working' })] })
    expect(nowOf(f)).toMatchObject({ state: 'later', holder: 'you', sentence: 'Paused by you. 0 of 1 shipped.' })
  })

  test("a pause of a chat agent's own is not said to be his", () => {
    const f = facts('p', { status: 'paused', agentPause: true, nodes: [issue(1, 'a-b-c', { state: 'working' })] })
    expect(nowOf(f)).toMatchObject({ holder: null, sentence: "Paused by a chat's agent. 0 of 1 shipped." })
  })

  test('one open measurement proves, even while its lead reads it', () => {
    const f = facts('p', {
      nodes: [closedIssue(1, 'a-b-done'), issue(2, 'a-b-read', { state: 'working' })],
      measures: new Map([['a-b-read', 'lead time']]),
    })
    expect(nowOf(f)).toMatchObject({ state: 'proving', holder: null, sentence: '1 of 1 shipped. Measuring.' })
  })

  test('building: a row to be filed can start', () => {
    const f = facts('p', {
      nodes: [node('a-b-c', { root: root('work', 'row to be filed', { ref: 'row:app:a-b-c' }) })],
    })
    expect(nowOf(f)?.state).toBe('building')
  })

  test('the holder is the first that occurs: a stopped row before work outside the plan', () => {
    const f = facts('p', {
      nodes: [
        node('a-b-out', { root: root('work', 'running', { ref: 'issue_77' }) }),
        issue(1, 'a-b-held', { root: root('held', 'its lead is gone', { ref: 'issue_1' }) }),
      ],
    })
    expect(nowOf(f)).toMatchObject({
      holder: 'stopped',
      sentence: '0 of 2 shipped. The rest is stopped: its lead is gone.',
    })
  })
})

describe('planRoadmapOf: state words', () => {
  const only = (f: PlanRoadmapFacts) => planRoadmapOf({ now: NOW, plans: [f], recent: [] })
  const state = (f: PlanRoadmapFacts) => only(f).entries[0]?.state

  test('next: a ready row, or a row behind work that runs', () => {
    expect(state(facts('p', { nodes: [issue(1, 'a-b-c')] }))).toBe('next')
    expect(state(facts('p', { nodes: [node('a-b-c', { root: root('work', 'running') })] }))).toBe('next')
  })

  test('paused: a paused plan, whatever its rows do', () => {
    expect(state(facts('p', { status: 'paused', nodes: [issue(1, 'a-b-c', { state: 'working' })] }))).toBe('paused')
  })

  test('runs_dry: open rows and nothing moves them', () => {
    expect(state(facts('p', { nodes: [issue(1, 'a-b-c', { root: root('held', 'blocked') })] }))).toBe('runs_dry')
  })

  test('waiting_for_date: a dated row beside a row that waits on something else, no folding', () => {
    const f = facts('p', {
      nodes: [
        node('a-b-date', { gates: ['date'], root: root('gate', 'date') }),
        node('a-b-release', { gates: ['release'], root: root('gate', 'release') }),
      ],
      gates: new Map([
        [
          'row:app:a-b-date',
          [{ kind: 'date', ref: '2027-01-01', at: at('2027-01-01T00:00:00Z'), default: null } as GateFact],
        ],
        ['row:app:a-b-release', [{ kind: 'release', ref: 'ui 4', at: null, default: null } as GateFact]],
      ]),
    })
    const model = only(f)
    expect(model.entries[0]?.state).toBe('waiting_for_date')
    expect(model.entries[0]?.marks.map((mark) => [mark.kind, mark.at])).toEqual([
      ['date', '2027-01-01T00:00:00.000Z'],
      ['release', null],
    ])
  })

  test('an owner gate behind a date or a row of work asks nothing of him yet: free-planning-poker/v9, 17 December', () => {
    const behind = (blocker: PlanGraphNode) =>
      withEdges(
        facts('p', {
          nodes: [blocker, issue(2, 'a-b-ask', { gates: ['owner'], root: root('gate', 'waits for a-b-first') })],
          gates: new Map([
            [
              'issue_1',
              [{ kind: 'date', ref: '2027-03-01', at: at('2027-03-01T00:00:00Z'), default: null } as GateFact],
            ],
          ]),
        }),
        [needs('issue_1', 'issue_2')],
      )
    const dateFirst = only(behind(issue(1, 'a-b-first', { gates: ['date'], root: root('gate', 'date') })))
    expect(dateFirst.entries[0]?.state).toBe('waiting_for_date')
    // the owner gate stays a mark ahead: it is what comes after the date
    expect(dateFirst.entries[0]?.marks.map((mark) => mark.kind)).toEqual(['date', 'owner'])
    // a gate that stands open with nothing ahead of it is his; so is a row that waits behind one
    const open = withEdges(
      facts('p', {
        nodes: [
          issue(1, 'a-b-ask', { gates: ['owner'], root: root('owner', 'owner gate') }),
          issue(2, 'a-b-after', { root: root('gate', 'waits for a-b-ask') }),
        ],
      }),
      [needs('issue_1', 'issue_2')],
    )
    expect(only(open).entries[0]?.state).toBe('waits_on_you')
  })

  test('a days wait: dated when its blocker closed, the days only while it is open', () => {
    const closedBlocker = withEdges(
      facts('p', {
        nodes: [closedIssue(1, 'a-b-first'), node('a-b-read', { gates: ['date'], root: root('gate', 'days') })],
        closedAt: new Map([['issue_1', at('2026-12-07T12:00:00Z')]]),
      }),
      [needs('issue_1', 'row:app:a-b-read', { kind: 'after', days: 14 })],
    )
    // only a dated row is left: it waits for the date
    expect(only(closedBlocker).entries[0]).toMatchObject({ state: 'waiting_for_date', pending: 'date' })
    const openBlocker = withEdges(
      facts('p', {
        nodes: [
          issue(1, 'a-b-first', { state: 'working' }),
          node('a-b-read', { gates: ['date'], root: root('work', 'running') }),
        ],
      }),
      [needs('issue_1', 'row:app:a-b-read', { kind: 'after', days: 14 })],
    )
    const entry = only(openBlocker).entries[0]
    expect(entry?.marks).toEqual([
      {
        kind: 'date',
        row: 'a-b-read',
        title: 'title of a-b-read',
        short: 'title of a-b-read',
        at: null,
        days: 14,
        ref: null,
        default: null,
      },
    ])
    // an hour of work, then the fourteen days after it
    expect(entry?.end).toMatchObject({ hoursLeft: 338, by: 'date' })
  })

  test("a lead's timer is a date the plan waits for: it never ends before it", () => {
    const f = facts('p', {
      nodes: [closedIssue(1, 'a-b-done'), issue(2, 'a-b-later', { state: 'waiting' })],
      timers: new Map([['issue_2', at('2026-12-20T00:00:00Z')]]),
    })
    const end = only(f).entries[0]?.end
    expect(end?.by).toBe('date')
    expect(Date.parse(end?.endsAt ?? '')).toBeGreaterThan(Date.parse('2026-12-20T00:00:00Z'))
  })

  test('pending: what a plan waits on while nothing of it is built', () => {
    // every row in work is in its Watch: it waits on the check
    const watching = only(facts('p', { nodes: [issue(1, 'a-b-c', { state: 'watching' }), closedIssue(2, 'a-b-d')] }))
    expect(watching.entries[0]).toMatchObject({ state: 'building', pending: 'watch' })
    // a row in work beside the Watch is still being built
    const both = only(
      facts('p', { nodes: [issue(1, 'a-b-c', { state: 'watching' }), issue(2, 'a-b-d', { state: 'working' })] }),
    )
    expect(both.entries[0]?.pending).toBeNull()
    // a row in its Watch beside a row ready to start is still being built
    const ready = only(facts('p', { nodes: [issue(1, 'a-b-c', { state: 'watching' }), issue(2, 'a-b-d')] }))
    expect(ready.entries[0]?.pending).toBeNull()
    // a row ready to start, or a plan that waits on the owner, is not pending
    expect(only(facts('p', { nodes: [issue(1, 'a-b-c')] })).entries[0]?.pending).toBeNull()
    // a row behind another plan's row
    const behind = withEdges(facts('p', { nodes: [node('a-b-c', { root: root('gate', 'waits for another plan') })] }), [
      needs('issue_77', 'row:app:a-b-c'),
    ])
    expect(only(behind).entries[0]).toMatchObject({ state: 'runs_dry', pending: 'programme' })
    // a plan that runs dry for no reason named is none either
    expect(
      only(facts('p', { nodes: [issue(1, 'a-b-c', { root: root('held', 'blocked') })] })).entries[0]?.pending,
    ).toBeNull()
  })

  test('a plan with no open row is no entry', () => {
    const model = only(facts('p', { nodes: [closedIssue(1, 'a-b-c'), closedIssue(2, 'a-b-d', 'cancelled')] }))
    expect(model.entries).toEqual([])
  })

  test('progress counts build rows: a read row beside them is measured, not built', () => {
    const f = facts('p', {
      nodes: [closedIssue(1, 'a-b-c'), issue(2, 'a-b-d'), issue(3, 'a-b-e'), node('a-b-read')],
      measures: new Map([['a-b-read', 'lead time']]),
    })
    expect(only(f).entries[0]).toMatchObject({
      built: 1,
      buildTotal: 3,
      rows: { done: 1, total: 4 },
      phase: 'building',
      proofDate: null,
      measures: [{ row: 'a-b-read', figure: 'lead time', at: null }],
    })
  })

  test('phase: paused over proving over building', () => {
    const phase = (over: Partial<PlanRoadmapFacts> & { nodes: PlanGraphNode[] }) =>
      only(facts('p', over)).entries[0]?.phase
    const nodes = [closedIssue(1, 'a-b-c'), node('a-b-read')]
    const measures = new Map([['a-b-read', null]])
    expect(phase({ nodes: [issue(1, 'a-b-c')] })).toBe('building')
    expect(phase({ nodes, measures })).toBe('proving')
    expect(phase({ nodes, measures, drained: true })).toBe('paused')
    expect(phase({ nodes, measures, status: 'paused' })).toBe('paused')
  })

  test('a legacy plan counts its Issues and has no chunks', () => {
    const legacy = facts('plan.yaml', {
      nodes: [
        { ...closedIssue(1, 'x'), key: null },
        { ...issue(2, 'y', { state: 'working' }), key: null },
      ],
      title: 'app',
    })
    expect(only(legacy).entries[0]).toMatchObject({
      plan: 'app/plan.yaml',
      title: 'app',
      state: 'building',
      built: 1,
      buildTotal: 2,
      rows: { done: 1, inWork: 1, waiting: 0, held: 0, total: 2 },
      chunks: [],
    })
  })
})

describe('groupOf', () => {
  const card = (verdict: 'met' | 'missed') => ({
    verdict,
    figures: [],
    notReached: [],
    elsewhere: [],
    left: [],
    pictures: [],
  })

  test('one missed among 79 makes the card missed, lists that one and counts the rest', () => {
    const plans = Array.from({ length: 79 }, (_, index) => ({
      plan: `app/s${index}`,
      name: `S${index}`,
      phase: 'done' as const,
    }))
    const members = new Map(
      plans.map((plan, index) => [
        plan.plan,
        {
          counts: { built: 1, total: 1, steps: [], at: NOW, open: false },
          closed: false,
          card: card(index === 40 ? 'missed' : 'met'),
        },
      ]),
    )
    const group = groupOf(
      { id: 'app/sweep', name: 'Sweep', outcome: 'It is clean', window: null },
      { plans, entries: new Map(), members },
    )
    expect(group).toMatchObject({ over: 79, built: 79, total: 79, now: { state: 'over' } })
    expect(group.card).toMatchObject({ verdict: 'missed', rest: 78, plans: [{ plan: 'app/s40' }] })
  })
})

describe('the steps of a plan', () => {
  const rows = withEdges(
    facts('steps', {
      notLookedAt: 'The import path.',
      nodes: [
        closedIssue(1, 's-a-shipped'),
        issue(2, 's-b-led', { state: 'working' }),
        node('s-c-ready', { root: root('work', 'to be filed', { ref: 'row:app:s-c-ready' }) }),
        node('s-d-behind', { root: root('work', 'running', { ref: 'issue_2' }) }),
        issue(5, 's-e-stuck', { state: 'waiting', root: root('held', 'blocked', { ref: 'issue_5' }) }),
        issue(6, 's-f-drained', { root: root('work', 'running', { ref: 'issue_6' }) }),
        issue(7, 's-g-load', { root: root('work', 'running', { ref: 'issue_7' }) }),
      ],
      queue: new Map([
        ['issue_6', { kind: 'claim' as const, message: 'the repo is full', opensAt: null }],
        ['issue_7', { kind: 'load' as const, message: 'the host is full', opensAt: null }],
      ]),
    }),
    [needs('issue_2', 'row:app:s-d-behind')],
  )
  const entry = (f: PlanRoadmapFacts) => planRoadmapOf({ now: NOW, plans: [f], recent: [] }).entries[0]

  test('one a step by kind, in the order a bar draws them, the shipped ones as many as built', () => {
    const found = entry(rows)
    expect(found?.steps.map((step) => [step.key, step.kind])).toEqual([
      ['s-a-shipped', 'shipped'],
      ['s-e-stuck', 'stuck'],
      ['s-b-led', 'at_work'],
      ['s-c-ready', 'can_start'],
      ['s-g-load', 'can_start'],
      ['s-d-behind', 'cannot_yet'],
      ['s-f-drained', 'cannot_yet'],
    ])
    expect(found?.steps).toHaveLength(found?.buildTotal ?? -1)
    expect(found?.steps.filter((step) => step.kind === 'shipped')).toHaveLength(found?.built ?? -1)
    expect(found?.notLookedAt).toBe('The import path.')
  })

  test('agents at once: the widest depth of the open steps, at most the places of the repo', () => {
    // five stand at the start, one behind the step in work
    expect(entry(rows)?.atOnce).toBe(5)
    expect(entry({ ...rows, places: new Map([['app', 2]]) })?.atOnce).toBe(2)
    // a step stored under a path counts against its project's places
    const graph = { ...rows.graph, nodes: rows.graph.nodes.map((one) => ({ ...one, repo: '/src/app' })) }
    const named = {
      ...rows,
      graph,
      places: new Map([['app', 2]]),
      projectName: projectNameOf([{ name: 'app', repo: '/src/app' }]),
    }
    expect(entry(named)?.atOnce).toBe(2)
  })

  test('a step the test slots, the hour’s aim or the memory hold can start, as Work says', () => {
    for (const kind of ['tests', 'aim', 'memory'] as const) {
      const queue = new Map([['issue_7', { kind, message: 'held', opensAt: null }]])
      const found = entry({ ...rows, queue })?.steps.find((step) => step.key === 's-g-load')
      expect([kind, found?.kind]).toEqual([kind, 'can_start'])
    }
  })

  test('with the queue unread no queued step reads can start', () => {
    const kinds = entry({ ...rows, queue: null })?.steps.filter((step) => step.kind === 'can_start')
    expect(kinds?.map((step) => step.key)).toEqual(['s-c-ready'])
  })

  test('a plan that says nothing was not looked at leaves the field out', () => {
    const { notLookedAt: _none, ...said } = rows
    expect(entry(said)).not.toHaveProperty('notLookedAt')
  })
})

describe('GET /v1/plan-roadmap', () => {
  let db: TestCluster
  let app: ReturnType<typeof createApp>
  const TOKENS = { owner: 'owner-token-0123456789', read: 'read-token-0123456789' }

  beforeAll(async () => {
    db = await startMigratedCluster()
    const { sql } = db
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`
    await sql`INSERT INTO factory.plans (id, project, plan, product, title, chunks, blob, commit, synced_at) VALUES
      ('app/tables', 'app', 'tables', 'app', 'The tables', '{"Core": ["one"]}'::jsonb, 'b', 'c', ${NOW}),
      ('secret/hidden', 'secret', 'hidden', 'secret', 'Hidden', NULL, 'b', 'c', ${NOW})`
    for (const [project, plan, key] of [
      ['app', 'tables', 'tb-one-first'],
      ['app', 'tables', 'tb-two-second'],
      ['secret', 'hidden', 'hd-one-x'],
    ] as const)
      await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at) VALUES
        (${project}, ${key}, ${plan}, ${`docs/plan/${plan}/${key}.yaml`}, true, 'b', 'c',
          ${JSON.stringify({ title: key, ...(key === 'tb-two-second' ? { needs: ['tb-one-first'] } : {}) })}::text::jsonb, '{}'::jsonb, ${NOW})`
    app = createApp({
      tokens: TOKENS,
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: { sql, now: () => NOW },
    })
  }, 120_000)

  afterAll(async () => {
    await db?.stop()
  })

  const get = (token: string) =>
    app.handle(new Request('http://localhost/v1/plan-roadmap', { headers: { authorization: `Bearer ${token}` } }))

  test('a plan with open rows is an entry with its title, chunks and rows; a work repo’s plan is on none', async () => {
    for (const token of [TOKENS.owner, TOKENS.read]) {
      const response = await get(token)
      expect(response.status).toBe(200)
      const model = PlanRoadmapModel.parse(await response.json())
      expect(model.entries.map((entry) => entry.plan)).toEqual(['app/tables'])
      expect(model.entries[0]).toMatchObject({
        title: 'The tables',
        product: 'app',
        state: 'next',
        rows: { done: 0, inWork: 0, waiting: 2, held: 0, total: 2 },
        chunks: [
          { name: 'Core', done: 0, total: 1 },
          { name: 'two', done: 0, total: 1 },
        ],
      })
      expect(JSON.stringify(model)).not.toMatch(/secret|hidden/)
    }
  })

  test('view=short has each plan without its steps; without the query the answer keeps them', async () => {
    const full = PlanRoadmapModel.parse(await (await get(TOKENS.owner)).json())
    const [entry] = full.entries
    expect(entry?.steps).toHaveLength(2)
    const response = await app.handle(
      new Request('http://localhost/v1/plan-roadmap?view=short', {
        headers: { authorization: `Bearer ${TOKENS.owner}` },
      }),
    )
    const short = PlanRoadmapShort.parse(await response.json())
    expect(short.entries.map((one) => one.plan)).toEqual(['app/tables'])
    expect(Object.keys(short.entries[0] ?? {})).not.toContain('steps')
    expect(Object.keys(short.folded)).not.toContain('items')
    // what the Hermes skill reads of the answer
    expect(short.entries[0]).toMatchObject({
      name: entry?.name,
      outcome: null,
      built: 0,
      buildTotal: 2,
      now: entry?.now,
    })
    expect(short.recent).toEqual(full.recent)
    // the answer's own schema, as the CLI parses it, keeps a full answer's steps
    expect(PlanRoadmapServed.parse(full)).toEqual(full)
    expect(PlanRoadmapServed.parse(short)).toEqual(short)
  })

  test('a plan is grouped by the first project it builds and paused when that one is drained', async () => {
    const { sql } = db
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('x', '/src/x', 'file', '{}'::jsonb)`
    await sql`UPDATE factory.plans SET name = 'Tables', about = ${'["x", "nowhere", "secret"]'}::text::jsonb,
      outcome = 'One table' WHERE id = 'app/tables'`
    const entry = async () => PlanRoadmapModel.parse(await (await get(TOKENS.owner)).json()).entries[0]
    expect(await entry()).toMatchObject({
      name: 'Tables',
      title: 'The tables',
      outcome: 'One table',
      about: ['x'],
      unknownAbout: ['nowhere'],
      product: 'x',
      phase: 'building',
    })
    await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at) VALUES
      ('app', 'tb-two-read', 'tables', 'docs/plan/tables/tb-two-read.yaml', true, 'b', 'c',
        '{"title": "Read it", "measures": "lead time"}'::jsonb, '{}'::jsonb, ${NOW})`
    expect(await entry()).toMatchObject({
      buildTotal: 2,
      rows: { total: 3 },
      measures: [{ row: 'tb-two-read', figure: 'lead time', at: null }],
    })
    await sql`INSERT INTO factory.capacity_queue_states (project, state, set_at, set_by)
      VALUES ('x', 'drain', ${NOW}, 'owner')`
    expect((await entry())?.phase).toBe('paused')
    // a later plan is not being built and nobody paused it: no entry
    await sql`UPDATE factory.plans SET later = '{"when": "the gate passes"}'::jsonb WHERE id = 'app/tables'`
    expect(await entry()).toBeUndefined()
    await sql`UPDATE factory.plans SET later = NULL WHERE id = 'app/tables'`
  })

  test('a later plan is in `later` with its drafted rows, in no other list, and an initiative names its plans’ phases', async () => {
    const { sql } = db
    const block = { window: { from: '2027-07', to: '2027-12' }, when: 'the gate passes', after: ['app/tables'] }
    await sql`INSERT INTO factory.plans (id, project, plan, product, title, later, blob, commit, synced_at)
      VALUES ('app/next-year', 'app', 'next-year', 'app', 'Next year', ${JSON.stringify(block)}::text::jsonb, 'b', 'c', ${NOW})`
    for (const key of ['ny-one-a', 'ny-one-b'])
      await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at) VALUES
        ('app', ${key}, 'next-year', ${`docs/plan/next-year/${key}.yaml`}, true, 'b', 'c',
          ${JSON.stringify({ title: key })}::text::jsonb, '{}'::jsonb, ${NOW})`
    await sql`INSERT INTO factory.initiatives (id, project, slug, name, outcome, "window", plans, blob, commit, synced_at) VALUES
      ('app/growth', 'app', 'growth', 'Growth', 'It grows', NULL,
        ARRAY['app/tables', 'app/next-year', 'app/unwritten', 'secret/hidden'], 'b', 'c', ${NOW})`
    const model = PlanRoadmapModel.parse(await (await get(TOKENS.owner)).json())
    expect(model.later).toEqual([
      {
        plan: 'app/next-year',
        product: 'app',
        name: 'Next year',
        about: ['app'],
        outcome: null,
        window: { from: '2027-07', to: '2027-12' },
        when: 'the gate passes',
        after: ['app/tables'],
        releasedBy: 'after',
        now: {
          state: 'later',
          holder: 'plan',
          since: null,
          until: null,
          sentence: 'Later. Starts after app/tables.',
        },
        rows: 2,
        initiative: 'app/growth',
      },
    ])
    expect(model.entries.map((entry) => [entry.plan, entry.initiative])).toEqual([['app/tables', 'app/growth']])
    expect(model.recent.map((plan) => plan.plan)).not.toContain('app/next-year')
    // the drafted rows of the later plan are planned nowhere: only the two rows of app/tables are
    expect(model.planned.reduce((sum, one) => sum + one.rows, 0)).toBeLessThanOrEqual(3)
    expect(model.initiatives).toMatchObject([
      {
        id: 'app/growth',
        name: 'Growth',
        outcome: 'It grows',
        window: null,
        card: null,
        overAt: null,
        plans: [
          { plan: 'app/tables', name: 'Tables', phase: model.entries[0]?.phase ?? 'done' },
          { plan: 'app/next-year', name: 'Next year', phase: 'later', state: 'later', total: 2 },
          { plan: 'app/unwritten', name: 'unwritten', phase: 'later', state: 'later', total: 0 },
        ],
      },
    ])
    expect(letterPlansOf(model, NOW).map((plan) => plan.name)).not.toContain('Next year')
    // one plan asked for by itself: no other later plan, and no group that would read the plans left out as done
    const one = await app.handle(
      new Request('http://localhost/v1/plan-roadmap?plan=app/tables', {
        headers: { authorization: `Bearer ${TOKENS.owner}` },
      }),
    )
    const alone = PlanRoadmapModel.parse(await one.json())
    expect([alone.entries.map((entry) => entry.plan), alone.later, alone.initiatives]).toEqual([['app/tables'], [], []])
    await sql`DELETE FROM factory.initiatives`
    await sql`DELETE FROM factory.plan_rows WHERE plan = 'next-year'`
    await sql`DELETE FROM factory.plans WHERE id = 'app/next-year'`
  })

  test('a plan of a running group that finished long ago still counts its rows, and a work project’s group stays off', async () => {
    const { sql } = db
    const finished = new Date(NOW.getTime() - 20 * 86_400_000)
    await sql`INSERT INTO factory.plans (id, project, plan, product, title, blob, commit, synced_at)
      VALUES ('app/early', 'app', 'early', 'app', 'Early', 'b', 'c', ${NOW})`
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, plan, version)
      VALUES ('issue_8001', 'app', 'closed', 'done', 'app/early', 2)`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES ('ev_8001', 'issue_8001', 'k_8001', 'closed', '{}'::jsonb, 'factory', ${finished}, 'applied', 2, 'working', 'closed')`
    await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at) VALUES
      ('app', 'ea-one-build', 'early', 'docs/plan/early/done/ea-one-build.yaml', false, 'b', 'c',
        '{"title": "Build", "issue": 8001}'::jsonb, '{}'::jsonb, ${NOW})`
    await sql`INSERT INTO factory.initiatives (id, project, slug, name, outcome, "window", plans, blob, commit, synced_at) VALUES
      ('app/sweep', 'app', 'sweep', 'Sweep', 'It is clean', NULL, ARRAY['app/early', 'app/tables'], 'b', 'c', ${NOW}),
      ('secret/work', 'secret', 'work', 'Work', 'Hidden', NULL, ARRAY['secret/hidden', 'secret/other'], 'b', 'c', ${NOW})`
    const model = PlanRoadmapModel.parse(await (await get(TOKENS.owner)).json())
    expect(model.recent.map((plan) => plan.plan)).not.toContain('app/early')
    expect(model.initiatives.map((one) => one.id)).toEqual(['app/sweep'])
    const [group] = model.initiatives
    expect(group?.plans[0]).toMatchObject({ plan: 'app/early', state: 'over', built: 1, total: 1 })
    expect(group?.built).toBe((group?.plans[0]?.built ?? 0) + (group?.plans[1]?.built ?? 0))
    expect(group?.total).toBe((group?.plans[0]?.total ?? 0) + (group?.plans[1]?.total ?? 0))
    expect(group?.over).toBe(1)
    expect(model.entries.map((entry) => entry.initiative)).toEqual(['app/sweep'])
    // closed by the owner with nothing of it open, the plan is on no slate: its own read still answers it
    await sql`INSERT INTO factory.plan_events (plan_id, kind, actor, at) VALUES ('app/early', 'closed', 'owner', ${NOW})`
    const asked = await app.handle(
      new Request('http://localhost/v1/plan-roadmap?plan=app/early', {
        headers: { authorization: `Bearer ${TOKENS.owner}` },
      }),
    )
    expect(PlanRoadmapModel.parse(await asked.json()).recent.map((plan) => plan.plan)).toEqual(['app/early'])
    await sql`DELETE FROM factory.plan_events WHERE plan_id = 'app/early'`
    await sql`DELETE FROM factory.initiatives`
    await sql`DELETE FROM factory.plan_rows WHERE plan = 'early'`
    await sql`DELETE FROM factory.plans WHERE id = 'app/early'`
    await sql`DELETE FROM factory.issue_events WHERE issue_id = 'issue_8001'`
    await sql`DELETE FROM factory.issues WHERE id = 'issue_8001'`
  })

  test('recent lists the active plans with no open row whose last Issue closed within 14 days', async () => {
    const { sql } = db
    const days = (n: number): Date => new Date(NOW.getTime() - n * 86_400_000)
    const done = async (plan: string, issue: string, at: Date, status?: 'paused') => {
      await sql`INSERT INTO factory.plans (id, project, plan, product, title, chunks, blob, commit, synced_at)
        VALUES (${plan}, 'app', ${plan.slice(4)}, 'app', ${plan}, NULL, 'b', 'c', ${NOW})`
      if (status)
        await sql`INSERT INTO factory.plan_events (plan_id, kind, actor, at) VALUES (${plan}, ${status}, 'owner', ${NOW})`
      await sql`INSERT INTO factory.issues (id, repo, state, outcome, plan, version) VALUES (${issue}, 'app', 'closed', 'done', ${plan}, 2)`
      await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
        VALUES (${`ev_${issue}`}, ${issue}, ${`k_${issue}`}, 'closed', '{}'::jsonb, 'factory', ${at}, 'applied', 2, 'working', 'closed')`
    }
    const read = async () => {
      const r = await get(TOKENS.owner)
      const body = await r.json()
      if (r.status !== 200) console.log(r.status, JSON.stringify(body))
      return PlanRoadmapModel.parse(body)
    }
    const count = async () => (await read()).doneRecently
    expect(await count()).toBe(0)
    await done('app/fresh', 'issue_9001', days(3))
    await done('app/stale', 'issue_9002', days(20))
    expect(await count()).toBe(1)
    expect((await read()).recent).toEqual([
      {
        plan: 'app/fresh',
        product: 'app',
        name: 'app/fresh',
        outcome: null,
        now: planOver({ now: NOW, at: days(3), built: 1 }),
        card: { verdict: 'not_measured', figures: [], notReached: [], elsewhere: [], left: [], pictures: [] },
        shipped: 1,
        built: 1,
        total: 1,
        at: days(3).toISOString(),
        documents: [],
        documentCount: 0,
        initiative: null,
      },
    ])
    await done('app/parked', 'issue_9003', days(2), 'paused')
    expect(await count()).toBe(1)
    await done('app/some-day', 'issue_9005', days(2))
    await sql`UPDATE factory.plans SET later = '{}'::jsonb WHERE id = 'app/some-day'`
    expect(await count()).toBe(1)
    // the plan list says over by the same rule, however long ago it ended; a plan with an open row says nothing
    const listed = async () => {
      const response = await app.handle(
        new Request('http://localhost/v1/plans', { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
      )
      const { plans } = PlanListModel.parse(await response.json())
      return new Map(plans.map((plan) => [plan.plan, plan.state]))
    }
    expect((await listed()).get('app/stale')).toBe('over')
    expect((await listed()).get('app/some-day')).toBe('later')
    expect((await listed()).get('app/tables')).toBeNull()
    // rows hold a plan open, not an Issue that joined it; a row is closed with its Issue, wherever its file lies
    await done('app/rowed', 'issue_9006', days(1))
    await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at) VALUES
      ('app', 'rw-one-done', 'rowed', 'docs/plan/rowed/rw-one-done.yaml', true, 'b', 'c',
        '{"title": "done", "issue": 9006}'::jsonb, '{}'::jsonb, ${NOW})`
    await sql`INSERT INTO factory.issues (id, repo, state, plan, version) VALUES ('issue_9007', 'app', 'queued', 'app/rowed', 1)`
    // a joined Issue that shipped still counts, and dates nothing
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, plan, version) VALUES ('issue_9008', 'app', 'closed', 'done', 'app/rowed', 2)`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES ('ev_9008', 'issue_9008', 'k_9008', 'closed', '{}'::jsonb, 'factory', ${NOW}, 'applied', 2, 'working', 'closed')`
    // the count a chat's row gives is of the rows, the joined Issue beside them
    expect((await read()).recent.map((plan) => [plan.plan, plan.built, plan.total, plan.shipped, plan.at])).toEqual([
      ['app/rowed', 1, 1, 2, days(1).toISOString()],
      ['app/fresh', 1, 1, 1, days(3).toISOString()],
    ])
    await sql`DELETE FROM factory.plan_rows WHERE plan = 'rowed'`
    await sql`DELETE FROM factory.issues WHERE id = 'issue_9007'`
    await sql`UPDATE factory.plans SET later = '{}'::jsonb WHERE id = 'app/rowed'`
    // a plan with an open row is an entry, not a finished plan, whatever closed lately
    await done('app/busy', 'issue_9004', days(1))
    await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at) VALUES
      ('app', 'bs-one-open', 'busy', 'docs/plan/busy/bs-one-open.yaml', true, 'b', 'c', '{"title": "open"}'::jsonb, '{}'::jsonb, ${NOW})`
    expect(await count()).toBe(1)
  })
})

describe('plannedOf: the rows not filed yet, by the project each builds', () => {
  test('an active plan counts its unfiled rows per repo; filed, closed, paused and drained ones add none', () => {
    const active = facts('active', {
      nodes: [
        node('a-one'),
        node('a-two', { repo: 'lab' }),
        node('a-three', { repo: 'lab' }),
        issue(7, 'a-filed'),
        closedIssue(8, 'a-done'),
      ],
    })
    const held = facts('held', { status: 'paused', nodes: [node('s-one')] })
    const drained = facts('drained', { drained: true, nodes: [node('r-one', { repo: 'lab' })] })
    expect(plannedOf([active, held, drained])).toEqual([
      { project: 'app', rows: 1 },
      { project: 'lab', rows: 2 },
    ])
  })
})

test('a plan with no name shows its short title, else the title up to its first clause, else its folder', () => {
  expect(shortNameOf('Cloudflare move and jkrumm.com retirement', 'cf')).toBe(
    'Cloudflare move and jkrumm.com retirement',
  )
  expect(
    shortNameOf(
      "Analytics like v1's on v1's real data: the beta host holds v1's history, refreshed by a replace import",
      'analytics',
    ),
  ).toBe("Analytics like v1's on v1's real data")
  expect(shortNameOf("The site's legal pages, SEO and content, planned on the night of 2026-12-09", 'site-night')).toBe(
    "The site's legal pages",
  )
  expect(shortNameOf('A'.repeat(60), 'site-night')).toBe('Site night')
})

describe('GET /v1/plan-roadmap: a stored gate of a kind the contract does not list', () => {
  let db: TestCluster
  let app: ReturnType<typeof createApp>
  const TOKENS = { owner: 'owner-token-0123456789', read: 'read-token-0123456789' }

  beforeAll(async () => {
    db = await startMigratedCluster()
    const { sql } = db
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
    await sql`INSERT INTO factory.plans (id, project, plan, product, title, chunks, blob, commit, synced_at) VALUES
      ('app/tables', 'app', 'tables', 'app', 'The tables', NULL, 'b', 'c', ${NOW})`
    await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at) VALUES
      ('app', 'tb-one-gated', 'tables', 'docs/plan/tables/tb-one-gated.yaml', true, 'b', 'c',
        '{"title": "gated"}'::jsonb, '{}'::jsonb, ${NOW})`
    await sql`INSERT INTO factory.issues (id, repo, state, version, plan) VALUES ('issue_7001', 'app', 'queued', 1, 'app/tables')`
    await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan)
      VALUES ('app', 'tb-one-gated', 'issue_7001', ${NOW}, 'app/tables')`
    await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at) VALUES
      ('issue_7001', 'owner', 'Ship it?', 'row', ${NOW})`
    app = createApp({
      tokens: TOKENS,
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: { sql, now: () => NOW },
    })
  }, 120_000)

  afterAll(async () => {
    await db?.stop()
  })

  const read = async () => {
    const response = await app.handle(
      new Request('http://localhost/v1/plan-roadmap', { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
    )
    expect(response.status).toBe(200)
    return JSON.stringify(PlanRoadmapModel.parse(await response.json()))
  }

  test('an unpassed gate of an unlisted kind is left out; the plan roadmap reads as it does without it', async () => {
    const { sql } = db
    const withoutTimer = await read()
    await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
      VALUES ('issue_7001', 'timer', 'a kind no contract lists', 'row', ${NOW})`
    expect(await read()).toBe(withoutTimer)
    await sql`DELETE FROM factory.planning_gates WHERE kind = 'timer'`
  })
})
