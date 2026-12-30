import { whenWords } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import {
  type Closure,
  cycleThrough,
  type Edge,
  judgeEdges,
  newlySatisfied,
  openBlockers,
  releaseAtOf,
} from '../../src/domains/planning/chain.ts'
import { type RowsOfPlans, stepsBehind } from '../../src/domains/planning/plan.ts'
import { type OpenIssue, orderQueue, stoppedProjects } from '../../src/domains/planning/queue.ts'
import { type IssueId, issueId } from '../../src/kernel/ids.ts'

const id = (n: number): IssueId => issueId(n)
const issue = (n: number, extra: Partial<OpenIssue> = {}): OpenIssue => ({
  id: id(n),
  project: 'app',
  kind: 'feature',
  state: 'queued',
  waitReason: null,
  finalizing: false,
  ...extra,
})
const edge = (from: number, to: number, satisfied = false): Edge => ({ issue: id(from), after: id(to), satisfied })
const order = (open: OpenIssue[], edges: Edge[] = [], prio: [number, number][] = []) =>
  orderQueue({ open, edges, prio: new Map(prio.map(([n, v]) => [id(n), v])) }).map((row) => [
    issueNumber(row.issue.id),
    row.reason?.kind ?? null,
  ])
const issueNumber = (value: IssueId) => Number(value.slice('issue_'.length))

test('a handed-over landing is built already: it is looked at before every Issue that is still to build', () => {
  expect(order([issue(1), issue(2, { landing: true })]).map(([n]) => n)).toEqual([2, 1])
})

describe('the chain', () => {
  test('an edge is open until its blocker closed; a satisfied edge holds nobody back', () => {
    const edges = [edge(3, 1), edge(3, 2, true)]
    expect(openBlockers(edges, id(3))).toEqual([id(1)])
    expect(newlySatisfied(edges, new Set([id(1), id(2)])).map((e) => e.after)).toEqual([id(1)])
  })

  test('an edge that closes a cycle is found with its path, through open edges only', () => {
    const edges = [edge(2, 1), edge(3, 2)]
    expect(cycleThrough(edges, id(1), id(3))).toEqual([id(3), id(2), id(1)])
    expect(cycleThrough(edges, id(4), id(3))).toBeUndefined()
    expect(cycleThrough(edges, id(1), id(1))).toBeDefined()
    expect(cycleThrough([edge(2, 1, true), edge(3, 2)], id(1), id(3))).toBeUndefined()
  })
})

describe('what the close of a blocker does to an edge, by kind', () => {
  const NOW = new Date('2026-12-06T12:00:00Z')
  const closed = (outcome: string, reason: string | null = null, at = NOW): Closure => ({ outcome, reason, at })
  const kinded = (from: number, to: number, kind: Edge['kind'], extra: Partial<Edge> = {}): Edge => ({
    ...edge(from, to),
    kind,
    ...extra,
  })
  const judged = (edges: Edge[], closures: [number, Closure][], now = NOW) =>
    judgeEdges(edges, new Map(closures.map(([n, closure]) => [id(n), closure])), now)

  test('an after edge is released by any close; a needs edge by a close that shipped, and otherwise breaks', () => {
    const edges = [kinded(2, 1, 'after'), kinded(3, 1, 'needs')]
    const dropped = judged(edges, [[1, closed('dropped', 'not needed')]])
    expect(dropped.release.map((e) => e.issue)).toEqual([id(2)])
    expect(dropped.broken.map((b) => [b.edge.issue, b.reason])).toEqual([[id(3), 'closed dropped: not needed']])
    for (const outcome of ['done', 'healed', 'shipped_elsewhere']) {
      expect(judged([kinded(3, 1, 'needs')], [[1, closed(outcome)]]).release).toHaveLength(1)
    }
    const cancelled = judged([kinded(3, 1, 'needs')], [[1, closed('cancelled', 'owner stop')]])
    expect(cancelled.release).toEqual([])
    expect(cancelled.broken.map((b) => b.reason)).toEqual(['closed cancelled: owner stop'])
  })

  test('a broken edge is broken once, and a later close that shipped releases it', () => {
    const held = kinded(3, 1, 'needs', { heldAt: NOW, brokenBy: 'closed dropped' })
    expect(judged([held], [[1, closed('dropped')]])).toEqual({ release: [], broken: [] })
    expect(judged([held], [[1, closed('done')]]).release).toEqual([held])
  })

  test('a blocker that is still open changes nothing, and follows or supersedes never hold anything', () => {
    expect(judged([kinded(3, 1, 'needs')], [])).toEqual({ release: [], broken: [] })
    const never = [kinded(3, 1, 'follows'), kinded(4, 1, 'supersedes')]
    expect(judged(never, [[1, closed('dropped')]])).toEqual({ release: [], broken: [] })
    expect(openBlockers(never, id(3))).toEqual([])
    expect(order([issue(3), issue(4)], never)).toEqual([
      [3, null],
      [4, null],
    ])
  })

  test('days holds a released edge until that many days after the close, and not a day before', () => {
    const week = kinded(2, 1, 'after', { days: 7 })
    const closes: [number, Closure][] = [[1, closed('done')]]
    expect(judged([week], closes, new Date(NOW.getTime() + 6.9 * 86_400_000)).release).toEqual([])
    expect(judged([week], closes, new Date(NOW.getTime() + 7 * 86_400_000)).release).toEqual([week])
    expect(releaseAtOf(week, closed('done'))?.toISOString()).toBe('2026-12-13T12:00:00.000Z')
    expect(releaseAtOf(kinded(2, 1, 'after'), closed('done'))).toBeNull()
  })

  test('the queue keeps the Issue of a broken edge queued, naming the Issue, the outcome and the ways to mend it', () => {
    const broken = kinded(3, 1, 'needs', { heldAt: NOW, brokenBy: 'closed dropped: not needed' })
    const rows = orderQueue({ open: [issue(3), issue(4)], edges: [broken], prio: new Map() })
    expect(rows.map((row) => issueNumber(row.issue.id))).toEqual([4, 3])
    const held = rows.find((row) => issueNumber(row.issue.id) === 3)?.reason
    expect(held?.kind).toBe('chain')
    expect(held?.message).toStartWith('broken: Issue 1 closed dropped: not needed;')
    expect(held?.message).toContain('factory issue supersede, link --relax, refile or cancel --cascade')
  })

  test('the queue names the date a days hold ends', () => {
    const timed = kinded(3, 1, 'after', {
      days: 7,
      releaseAt: new Date('2026-12-13T12:00:00Z'),
      blocker: { title: 'A cheaper test run', short: 'A cheaper test run', repo: 'a', live: true },
    })
    const [row] = orderQueue({ open: [issue(3)], edges: [timed], prio: new Map() })
    // the sentence names the blocker by number; its title is a field, which a read can withhold
    expect(row?.reason?.message).toBe(`Starts ${whenWords('2026-12-13T12:00:00Z')}, seven days after Issue 1 is live`)
    expect(row?.reason).toMatchObject({ cause: { kind: 'hold', title: 'A cheaper test run', live: true, days: 7 } })
    // beside an open blocker the hold's end is no start time, and no client gets the fields to say it is one
    const both = orderQueue({ open: [issue(3)], edges: [timed, edge(3, 99)], prio: new Map() })[0]?.reason
    expect(both?.message).toBe(
      `waits for Issue 99 to close; its hold after Issue 1 ends ${whenWords('2026-12-13T12:00:00Z')}`,
    )
    expect(both).not.toHaveProperty('cause')
    // nor beside a later date or an open gate, and a date beside a gate is no start either
    const notBefore = new Date('2027-01-15T12:00:00Z')
    const gates = [{ kind: 'pr' as const, ref: '#91', checkedAt: null, passedAt: null }]
    for (const extra of [{ notBefore }, { gates }, { notBefore, gates }]) {
      const held = orderQueue({ open: [issue(3, extra)], edges: [timed], prio: new Map() })[0]?.reason
      expect(held?.message).toStartWith('its hold after Issue 1 ends ')
      expect(held).not.toHaveProperty('cause')
    }
    const dated = orderQueue({ open: [issue(3, { notBefore, gates })], edges: [], prio: new Map() })[0]?.reason
    expect(dated?.message).toStartWith(`the date set for it is ${whenWords(notBefore)}; waits for its pr gate #91`)
    expect(dated).not.toHaveProperty('cause')
  })
})

describe('the queue order within a priority and a project, for throughput', () => {
  const NOW = new Date('2026-11-17T12:00:00Z')
  const aged = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)
  const sorted = (open: OpenIssue[], extra: Partial<Parameters<typeof orderQueue>[0]> = {}) =>
    orderQueue({ open, edges: [], prio: new Map(), now: NOW, ...extra }).map((row) => issueNumber(row.issue.id))

  test('what finishes sooner starts first: small, then medium or unsized, then large', () => {
    expect(
      sorted([
        issue(1, { size: 'large', since: NOW }),
        issue(2, { size: 'small', since: NOW }),
        issue(3, { size: null, since: NOW }),
        issue(4, { size: 'medium', since: NOW }),
      ]),
    ).toEqual([2, 3, 4, 1])
  })

  test('ageing: every 6 hours waited moves an Issue up one size, so a large one is not starved', () => {
    const large = (hours: number) => issue(1, { size: 'large', since: aged(hours) })
    const small = issue(2, { size: 'small', since: NOW })
    expect(sorted([large(5), small])).toEqual([2, 1])
    expect(sorted([large(12), small])).toEqual([1, 2])
    expect(sorted([issue(3, { size: 'medium', since: aged(6) }), small])).toEqual([2, 3])
    expect(sorted([issue(3, { size: 'medium', since: aged(6) }), issue(2, { size: 'small', since: aged(1) })])).toEqual(
      [2, 3],
    )
  })

  test('a dated Issue ages from its date, not from when it was queued', () => {
    const dated = issue(1, { size: 'large', since: aged(48), notBefore: aged(1) })
    expect(sorted([dated, issue(2, { size: 'small', since: NOW })])).toEqual([2, 1])
  })

  test("a loop's Issue stands behind another of its project, though older and smaller", () => {
    expect(
      sorted([issue(1, { loop: 'hygiene', size: 'small', since: aged(23) }), issue(2, { size: 'large', since: NOW })]),
    ).toEqual([2, 1])
  })

  test("the owner's prio puts a loop's Issue first", () => {
    expect(sorted([issue(1, { loop: 'hygiene' }), issue(2)], { prio: new Map([[id(1), 1]]) })).toEqual([1, 2])
  })

  test('an incident or a bug a loop filed is never put behind', () => {
    expect(sorted([issue(2), issue(3, { loop: 'selfwatch', kind: 'incident' })])).toEqual([3, 2])
    expect(sorted([issue(1, { loop: 'selfwatch', kind: 'bug' }), issue(2)])).toEqual([1, 2])
  })

  test("after 24 hours a loop's Issue sorts by size again", () => {
    const loop = (hours: number) => issue(1, { loop: 'friction', size: 'small', since: aged(hours) })
    const other = issue(2, { size: 'large', since: NOW })
    expect(sorted([loop(23), other])).toEqual([2, 1])
    expect(sorted([loop(24), other])).toEqual([1, 2])
  })

  test("a loop's Issue gives way inside its project only: another project's Issues keep their places", () => {
    const open = (loop: string | null) => [
      issue(1, { loop }),
      issue(2, { project: 'lib' }),
      issue(3),
      issue(4, { project: 'lib' }),
    ]
    expect(sorted(open(null))).toEqual([1, 2, 3, 4])
    expect(sorted(open('hygiene'))).toEqual([3, 2, 1, 4])
  })

  test("the owner's prio stays absolute: a larger Issue of a higher prio still goes first", () => {
    expect(sorted([issue(1, { size: 'large' }), issue(2, { size: 'small' })], { prio: new Map([[id(1), 3]]) })).toEqual(
      [1, 2],
    )
  })

  test('only the places inside one project and prio are exchanged: other projects keep their places, a blocked Issue stays behind', () => {
    const open = [
      issue(1, { project: 'a', size: 'large' }),
      issue(2, { project: 'b', size: 'large' }),
      issue(3, { project: 'a', size: 'small' }),
      issue(4, { project: 'b', size: 'small' }),
      issue(5, { project: 'a', size: 'small' }),
    ]
    // by number the places are a b a b a; each project's own Issues sort among themselves inside those places
    expect(sorted(open)).toEqual([3, 4, 5, 2, 1])
    expect(
      orderQueue({ open, edges: [edge(5, 99)], prio: new Map(), now: NOW }).map((r) => issueNumber(r.issue.id)),
    ).toEqual([3, 4, 1, 2, 5])
  })
})

describe('the queue order', () => {
  test('age within equal priority: the lower Issue number first', () => {
    expect(order([issue(5), issue(2), issue(9)])).toEqual([
      [2, null],
      [5, null],
      [9, null],
    ])
  })

  test("the owner's prio orders before age, higher first, negative last", () => {
    expect(
      order(
        [issue(1), issue(2), issue(3)],
        [],
        [
          [3, 10],
          [1, -5],
        ],
      ),
    ).toEqual([
      [3, null],
      [2, null],
      [1, null],
    ])
  })

  test('an incident goes before prio and age', () => {
    expect(order([issue(1, { project: 'a' }), issue(2, { kind: 'incident', project: 'b' })], [], [[1, 1000]])).toEqual([
      [2, null],
      [1, null],
    ])
  })

  test('an Issue with an open blocker is no candidate: it follows the others and names what it waits for', () => {
    const rows = orderQueue({ open: [issue(1), issue(2)], edges: [edge(1, 9)], prio: new Map() })
    expect(rows.map((r) => r.issue.id)).toEqual([id(2), id(1)])
    expect(rows[1]?.reason).toMatchObject({ kind: 'chain', message: 'waits for Issue 9 to close', waitsFor: [id(9)] })
  })

  test('an inferred edge says by whom and why in the wait reason; a stated one stays plain', () => {
    const inferred: Edge = { ...edge(1, 9), inferredBy: 'triage: builds on its registry' }
    const rows = orderQueue({ open: [issue(1)], edges: [inferred, edge(1, 8)], prio: new Map() })
    expect(rows[0]?.reason).toMatchObject({
      kind: 'chain',
      message: 'waits for Issue 9 (inferred by triage: builds on its registry), Issue 8 to close',
    })
  })

  test('stop the line: while an incident is queued or working in a project, only fixes are candidates there', () => {
    const open = [
      issue(1),
      issue(2, { kind: 'incident' }),
      issue(3, { project: 'other' }),
      issue(4, { kind: 'incident', state: 'working' }),
    ]
    const rows = orderQueue({ open, edges: [], prio: new Map() })
    expect(rows.map((r) => [issueNumber(r.issue.id), r.reason?.kind ?? null])).toEqual([
      [2, null],
      [3, null],
      [1, 'line'],
    ])
    expect(rows.find((r) => r.issue.id === id(1))?.reason?.message).toContain('production of app is red')
  })

  test('a recovered incident holds no other Issue of its project and still sorts first', () => {
    const open = [issue(1), issue(2, { kind: 'incident', state: 'working' }), issue(3, { kind: 'incident' })]
    expect(stoppedProjects(open, []).get('app')).toBe(id(2))
    const recovered = open.map((i) => (i.kind === 'incident' ? { ...i, recovered: true } : i))
    expect(stoppedProjects(recovered, []).size).toBe(0)
    expect(order(recovered)).toEqual([
      [3, null],
      [1, null],
    ])
  })

  test('a waiting incident stops nothing, and neither does one a blocker holds', () => {
    const waiting = [issue(1), issue(2, { kind: 'incident', state: 'waiting', waitReason: 'decision' })]
    expect(stoppedProjects(waiting, []).size).toBe(0)
    const blocked = [issue(1), issue(2, { kind: 'incident' })]
    expect(stoppedProjects(blocked, [edge(2, 7)]).size).toBe(0)
  })

  test('a project nobody knows and an attempt still finalizing stay queued with those reasons', () => {
    const rows = orderQueue({
      open: [issue(1, { project: null }), issue(2, { finalizing: true })],
      edges: [],
      prio: new Map(),
    })
    expect(rows.map((r) => r.reason?.kind)).toEqual(['unknown_project', 'finalizing'])
  })

  test('an open gate keeps its Issue out with the gate, its reference and the next check; a passed one holds nothing', () => {
    const T = new Date('2026-12-10T12:00:00Z')
    const rows = orderQueue({
      open: [
        issue(1, { gates: [{ kind: 'pr', ref: '#91', checkedAt: T, passedAt: null }] }),
        issue(2, { gates: [{ kind: 'date', ref: '2026-12-11', checkedAt: null, passedAt: null }] }),
        issue(3, { gates: [{ kind: 'pr', ref: '#92', checkedAt: T, passedAt: T }] }),
        issue(4),
      ],
      edges: [],
      prio: new Map(),
      now: T,
    })
    expect(rows.map((r) => [issueNumber(r.issue.id), r.reason?.kind ?? null])).toEqual([
      [3, null],
      [4, null],
      [1, 'gate'],
      [2, 'gate'],
    ])
    expect(rows.find((r) => r.issue.id === id(1))?.reason).toEqual({
      kind: 'gate',
      message: `waits for its pr gate #91 (next check ${whenWords('2026-12-10T12:15:00Z', { now: T })})`,
      gate: 'pr',
      ref: '#91',
      opensAt: new Date('2026-12-10T12:15:00Z'),
      cause: { kind: 'gates', gates: [{ name: 'pr gate #91', at: '2026-12-10T12:15:00.000Z', ends: 'check' }] },
    })
    expect(rows.find((r) => r.issue.id === id(2))?.reason).toMatchObject({
      message: `waits for its date gate (next check ${whenWords('2026-12-11T00:00:00Z', { now: T })})`,
      opensAt: new Date('2026-12-11T00:00:00Z'),
    })
  })

  test('an incident held by an open gate stops no line', () => {
    const gate = { kind: 'pr' as const, ref: '#91', checkedAt: null, passedAt: null }
    const open = [issue(1), issue(2, { kind: 'incident', gates: [gate] })]
    expect(stoppedProjects(open, []).size).toBe(0)
    expect(stoppedProjects([issue(1), issue(2, { kind: 'incident' })], []).size).toBe(1)
  })
})

describe('the effective plan rank', () => {
  const needs = (from: number, to: number): Edge => ({ ...edge(from, to), kind: 'needs' })
  const planRank = new Map([
    ['app/first', 1],
    ['app/second', 2],
    ['app/third', 3],
  ])
  const sorted = (open: OpenIssue[], extra: Partial<Parameters<typeof orderQueue>[0]> = {}) =>
    orderQueue({ open, edges: [], prio: new Map(), planRank, ...extra }).map((row) => issueNumber(row.issue.id))

  test('an Issue of plan rank 1 runs before rank 2 at equal prio', () => {
    expect(sorted([issue(1, { plan: 'app/second' }), issue(2, { plan: 'app/first' })])).toEqual([2, 1])
  })

  test('upkeep, in no plan or an unranked one, sorts below the second plan and above the third', () => {
    expect(
      sorted([
        issue(1, { plan: 'app/third' }),
        issue(2),
        issue(3, { plan: 'app/unranked' }),
        issue(4, { plan: 'app/second' }),
      ]),
    ).toEqual([4, 2, 3, 1])
  })

  test('a plan behind upkeep gives way for 3 hours, then age decides; the top two plans stay ahead', () => {
    const now = new Date('2026-12-22T00:00:00Z')
    const aged = (hours: number) => new Date(now.getTime() - hours * 3_600_000)
    const late = (hours: number) => [
      issue(1, { project: 'lab', plan: 'app/third', since: aged(hours) }),
      issue(2, { since: aged(1) }),
      issue(3, { plan: 'app/first', since: aged(0) }),
    ]
    expect(sorted(late(2.9), { now })).toEqual([3, 2, 1])
    expect(sorted(late(3), { now })).toEqual([3, 1, 2])
  })

  test('a library Issue in no plan that a rank-1 Issue needs sorts as rank 1, through two hops', () => {
    const open = [
      issue(1, { plan: 'app/second' }),
      issue(2, { project: 'lib' }),
      issue(3, { project: 'lib' }),
      issue(4, { plan: 'app/first' }),
    ]
    expect(sorted(open, { edges: [needs(4, 3), edge(3, 2)] })).toEqual([2, 1, 3, 4])
  })

  test('a satisfied or follows edge hands no rank on, and a cycle ends', () => {
    const open = [issue(1, { plan: 'app/second' }), issue(2), issue(3, { plan: 'app/first', state: 'working' })]
    const none: Edge[] = [edge(3, 2, true), { ...edge(3, 2), kind: 'follows' }]
    expect(sorted(open, { edges: none })).toEqual([1, 2])
    expect(sorted(open, { edges: [needs(3, 2), needs(2, 3)] })).toEqual([1, 2])
    expect(sorted(open, { edges: [needs(3, 2)] })).toEqual([2, 1])
  })

  test('an Issue of a held plan hands on only what waits on it, never its own rank', () => {
    const planHold = { plan: 'app/first', status: 'paused' as const, by: 'owner', since: new Date(0) }
    const held = issue(1, { plan: 'app/first', planHold })
    const open = [held, issue(2), issue(3, { plan: 'app/third' })]
    expect(sorted(open, { edges: [needs(1, 3)] })).toEqual([2, 3, 1])
    const top = issue(4, { plan: 'app/second', state: 'working' })
    expect(sorted([...open, top], { edges: [needs(4, 1), needs(1, 3)] })).toEqual([3, 2, 1])
  })

  test('the rank stands before prio; prio orders inside a rank; a fix of a stopped line stands before both', () => {
    const open = [
      issue(1),
      issue(2, { plan: 'app/first' }),
      issue(3, { plan: 'app/first' }),
      issue(4, { kind: 'incident', project: 'other' }),
    ]
    const prio = new Map([
      [id(1), 100],
      [id(3), 1],
    ])
    expect(sorted(open, { prio })).toEqual([4, 3, 2, 1])
  })

  test('ageing lifts a large old Issue inside its rank, never across ranks', () => {
    const NOW = new Date('2026-11-17T12:00:00Z')
    const large = issue(1, { size: 'large', since: new Date(NOW.getTime() - 12 * 3_600_000) })
    const small = issue(2, { size: 'small', since: NOW })
    expect(sorted([large, small], { now: NOW })).toEqual([1, 2])
    expect(sorted([large, { ...small, plan: 'app/first' }], { now: NOW })).toEqual([2, 1])
  })
})

describe('inside a plan the step most others wait for starts first', () => {
  const NOW = new Date('2026-12-30T12:00:00Z')
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)
  const step = (n: number, extra: Partial<OpenIssue> = {}) => issue(n, { plan: 'app/one', since: NOW, ...extra })
  const ordered = (open: OpenIssue[], behind: [number, number][], prio: [number, number][] = []) =>
    orderQueue({
      open,
      edges: [],
      now: NOW,
      prio: new Map(prio.map(([n, v]) => [id(n), v])),
      behind: new Map(behind.map(([n, v]) => [id(n), v])),
    }).map((row) => issueNumber(row.issue.id))

  type Spec = { key: string; after?: string[]; issue?: number; plan?: string | null }
  const served = (specs: Spec[]): RowsOfPlans[] => [
    {
      project: 'app',
      stored: { name: 'app', project: { name: 'app' } },
      written: specs.map(({ plan, ...row }) => ({ row, plan: plan === undefined ? 'one' : plan })),
    },
  ]
  const behindOf = (specs: Spec[], openIssues: number[]) =>
    stepsBehind(served(specs), new Map(), new Set(openIssues.map(id)))

  test('of two ready steps of one size the one with three behind it goes first', () => {
    expect(ordered([step(1), step(2)], [[2, 3]])).toEqual([2, 1])
    expect(ordered([step(1), step(2)], [])).toEqual([1, 2])
  })

  test('a chain counts every row behind it, filed or not; a done row and another plan count nothing', () => {
    const chain = [
      { key: 'a', issue: 1 },
      { key: 'b', after: ['a'] },
      { key: 'c', after: ['app:b'] },
    ]
    expect([...behindOf(chain, [1])]).toEqual([[id(1), 2]])
    const done = [...chain, { key: 'd', after: ['a'], issue: 9 }, { key: 'e', after: ['a'], plan: 'two' }]
    expect(behindOf(done, [1]).get(id(1))).toBe(2)
    // a closed row's own Issue gets no count
    expect(behindOf(done, []).size).toBe(0)
  })

  test('a cycle ends', () => {
    const ring = [
      { key: 'a', issue: 1, after: ['b'] },
      { key: 'b', after: ['a'] },
    ]
    expect(behindOf(ring, [1]).get(id(1))).toBe(1)
  })

  test('a leaf that waited a day goes before a new step with three behind it', () => {
    expect(ordered([step(1), step(2, { since: hoursAgo(24) })], [[1, 3]])).toEqual([2, 1])
  })

  test('an Issue of no plan or of another plan keeps its place', () => {
    for (const plan of [undefined, 'app/two']) {
      expect(
        ordered(
          [step(1), step(2, { plan }), step(3)],
          [
            [2, 8],
            [3, 4],
          ],
        ),
      ).toEqual([3, 2, 1])
    }
  })

  test('a landing keeps its place, and the owner prio still wins', () => {
    expect(ordered([step(1, { landing: true }), step(2, { landing: true })], [[2, 3]])).toEqual([1, 2])
    expect(ordered([step(1), step(2)], [[2, 3]], [[1, 1]])).toEqual([1, 2])
  })

  test('a graph of 71 steps gives the same order at every call', () => {
    const specs = Array.from({ length: 71 }, (_, i): Spec => ({
      key: `s${i}`,
      plan: i % 3 === 0 ? 'two' : 'one',
      ...(i > 0 ? { after: [`s${Math.floor((i - 1) / 3)}`, `s${(i * 7) % i}`] } : {}),
      ...(i % 2 === 0 ? { issue: i + 1 } : {}),
    }))
    const open = specs.flatMap((s) =>
      s.issue === undefined ? [] : [step(s.issue, { plan: `app/${s.plan}`, since: hoursAgo(s.issue % 13) })],
    )
    const behind = [
      ...behindOf(
        specs,
        open.map((o) => issueNumber(o.id)),
      ),
    ].map(([issueId, count]): [number, number] => [issueNumber(issueId), count])
    const first = ordered(open, behind)
    expect(first).toHaveLength(36)
    for (let i = 0; i < 5; i++) expect(ordered(open.toReversed(), behind)).toEqual(first)
  })
})

describe('between equal Issues the repo whose merge line is free goes first', () => {
  const two = [issue(1, { project: 'a' }), issue(2, { project: 'b' })]
  const rows = (lineWaiting: [string, number][] | undefined, extra: Partial<Parameters<typeof orderQueue>[0]> = {}) =>
    orderQueue({ open: two, edges: [], prio: new Map(), lineWaiting: lineWaiting && new Map(lineWaiting), ...extra })
  const sorted = (...args: Parameters<typeof rows>) => rows(...args).map((row) => issueNumber(row.issue.id))

  test('two landings waiting put the repo behind, and its row says how many', () => {
    expect(sorted([['a', 2]])).toEqual([2, 1])
    expect(rows([['a', 3]]).map((row) => row.lineWaiting)).toEqual([undefined, 3])
  })

  test('one waiting, an unread line or two crowded repos leave the number to decide', () => {
    expect(sorted([['a', 1]])).toEqual([1, 2])
    expect(sorted(undefined)).toEqual([1, 2])
    expect(
      sorted([
        ['a', 5],
        ['b', 2],
      ]),
    ).toEqual([1, 2])
    expect(
      rows([
        ['a', 5],
        ['b', 2],
      ]).map((row) => row.lineWaiting),
    ).toEqual([undefined, undefined])
  })

  test('plan rank, prio and project prio stand before the line', () => {
    const line: [string, number][] = [['a', 4]]
    expect(sorted(line, { prio: new Map([[id(1), 1]]) })).toEqual([1, 2])
    expect(sorted(line, { projectPrio: new Map([['a', 1]]) })).toEqual([1, 2])
    const plans = [issue(1, { project: 'a', plan: 'a/one' }), two[1] as OpenIssue]
    expect(sorted(line, { open: plans, planRank: new Map([['a/one', 1]]) })).toEqual([1, 2])
  })

  test('a fix, a landing and queue next keep their places', () => {
    const line: [string, number][] = [['a', 4]]
    // two rows of one rank, so only the line could tell them apart
    for (const kept of [{ kind: 'incident' }, { landing: true }]) {
      const open = [issue(1, { project: 'a', ...kept }), issue(2, { project: 'b', ...kept })]
      expect(sorted(line, { open })).toEqual([1, 2])
    }
    expect(sorted(line, { next: [id(1)] })).toEqual([1, 2])
  })
})
