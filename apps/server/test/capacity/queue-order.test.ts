import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { admissionPass, type CapacityDeps, queueView } from '../../src/app/capacity-admit.ts'
import type { MergeLines } from '../../src/domains/improve/ports.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { setQueueState } from '../../src/app/capacity-queue.ts'
import { fileIssue } from '../../src/app/issues.ts'
import { queueNext } from '../../src/app/queue-next.ts'
import type { Actor } from '../../src/kernel/events.ts'
import type { Filer } from '@software-factory/contract'
import type { Edge } from '../../src/domains/planning/chain.ts'
import { type OpenIssue, orderQueue } from '../../src/domains/planning/queue.ts'
import { planningPass } from '../../src/app/planning-pass.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { setPrio } from '../../src/app/planning-chain.ts'
import { type IssueId, issueId, issueNumber } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'

/**
 * The admission order for throughput, through the real admission pass and Postgres: within one rank, project and priority
 * what finishes sooner starts first, an Issue that waited long enough is not starved, the filing order breaks the
 * ties after that, and the owner's prio stays absolute.
 */
let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

beforeEach(async () => {
  await world.reset()
  world.source.add('solo', {
    project: { state: 'text', sha: 'sha-solo', value: { apiVersion: 'factory/v2', name: 'solo', leads: 1, lanes: {} } },
  })
  value(await syncProjects(world.deps, { fetch: false }))
  world.accounts.rows = [account('a'), account('b')]
})

const HOUR = 3_600_000
const sized = async (size: 'small' | 'medium' | 'large' | null): Promise<string> => {
  const issue = await world.file({ repo: 'solo' })
  await world.send(issue, 'settled', 'settled', size ? { size } : {})
  return issue
}
const admitted = async (): Promise<string[]> => value(await admissionPass(world.deps)).admitted.map((a) => a.issue)
/** the order the pass found: what it admitted, then what stays queued */
const orderOf = async (): Promise<string[]> => {
  const pass = value(await admissionPass(world.deps))
  return [...pass.admitted.map((a) => a.issue), ...pass.queue.map((q) => q.issue)]
}

describe('queue next', () => {
  const id = (n: number) => issueId(n)
  const open = (n: number, extra: Partial<OpenIssue> = {}): OpenIssue => ({
    id: id(n),
    project: 'solo',
    kind: 'feature',
    state: 'queued',
    waitReason: null,
    finalizing: false,
    plan: 'first',
    ...extra,
  })
  const order = (issues: OpenIssue[], next: number[], edges: Edge[] = []) =>
    orderQueue({
      open: issues,
      edges,
      prio: new Map(),
      planRank: new Map([['first', 1]]),
      next: next.map(id),
    }).map((row) => issueNumber(row.issue.id))

  test('an entry stands before plan rank 1 and after an incident, the oldest entry first', () => {
    const issues = [
      open(1),
      open(2, { plan: undefined }),
      open(3, { plan: undefined }),
      open(4, { kind: 'incident', project: 'other' }),
    ]
    expect(order(issues, [3, 2])).toEqual([4, 3, 2, 1])
  })

  test('what must close before an entry takes its place', () => {
    const edge: Edge = { issue: id(2), after: id(3), kind: 'after', satisfied: false }
    const issues = [open(1), open(2, { plan: undefined }), open(3, { plan: undefined })]
    expect(order(issues, [2], [edge])).toEqual([3, 1, 2])
  })

  test('the pass starts it first; a full project still holds it; the start ends the entry', async () => {
    const small = await sized('small')
    const large = await sized('large')
    value(await queueNext(world.deps).add({ issue: large as IssueId, why: 'the owner waits', by: 'owner' }))
    expect(await admitted()).toEqual([large])
    expect(value(await queueNext(world.deps).list())).toEqual([])

    value(await queueNext(world.deps).add({ issue: small as IssueId, why: 'and then this', by: 'agent' }))
    const pass = value(await admissionPass(world.deps))
    expect(pass.admitted).toEqual([])
    expect(pass.queue.find((entry) => entry.issue === small)?.reason?.kind).toBe('claim')
    expect(value(await queueNext(world.deps).list())).toHaveLength(1)
  })

  const seat = { tier: 'haiku', effort: 'high', role: 'light', rule: 'kind:docs' }

  /** the moved-up attempt's finalize: until it is done the Issue cannot start again */
  const finalized = () => world.db.sql`UPDATE factory.issue_effects SET done_at = now() WHERE kind = 'finalize'`

  test('a lead moved up a seat gives the place back, until the next start', async () => {
    // filed first, so without its place the Issue would start after this one
    await sized('small')
    const issue = (await sized('small')) as IssueId
    const next = queueNext(world.deps)
    value(await next.add({ issue, why: 'the owner waits', by: 'owner' }))
    expect(await admitted()).toEqual([issue])
    await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: 't1', seat })
    world.clock.set(new Date(world.clock.now().getTime() + HOUR))
    expect(await world.send(issue, 'moved_up', 'moved_up', { attempt: 1, why: 'stalled twice' })).toBe('queued')

    // the second start: the place is free again, and it goes to this Issue before the older-filed rest
    await finalized()
    expect((await orderOf())[0]).toBe(issue)
    expect(value(await next.list())).toEqual([])
    await world.send(issue, 'lead_started_2', 'lead_started', { attempt: 2, terminal: 't2' })
    await orderOf()
    expect(value(await next.list())).toEqual([])
    const rows: unknown[] = await world.db.sql`SELECT ended_how FROM factory.queue_next`
    expect(rows).toEqual([{ ended_how: 'started' }])
  })

  test('a moved-up Issue that does not start yet stays listed, and an undo takes the place for good', async () => {
    const issue = (await sized('small')) as IssueId
    const next = queueNext(world.deps)
    value(await next.add({ issue, why: 'x', by: 'owner' }))
    await admitted()
    await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: 't1', seat })
    await world.send(issue, 'moved_up', 'moved_up', { attempt: 1, why: 'stalled twice' })
    value(await setQueueState(world.deps, { project: 'solo', state: 'drain', by: 'owner', paused: false }))
    expect(await admitted()).toEqual([])
    expect(value(await next.list()).map((entry) => entry.issue)).toEqual([issue])
    const changes: unknown[] = await world.db.sql`SELECT ended_at FROM factory.machine_changes`
    expect(changes).toEqual([{ ended_at: null }])
    value(await next.undo(issue))
    await admitted()
    expect(value(await next.list())).toEqual([])
  })

  test.each([
    ['to_mini', 'lead'],
    ['account', 'factory'],
    ['drain', 'factory'],
    ['host_lost', 'factory'],
  ] as const)('a lead moved off its machine or account (%s) gives the place back', async (why, actor) => {
    await sized('small')
    const issue = (await sized('small')) as IssueId
    const next = queueNext(world.deps)
    value(await next.add({ issue, why: 'the owner waits', by: 'owner' }))
    expect(await admitted()).toEqual([issue])
    await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: 't1', seat })
    const moved = { attempt: 1, why, detail: 'it goes on elsewhere' }
    expect(await world.send(issue, 'moved_host', 'moved_host', moved, actor)).toBe('queued')

    await finalized()
    expect((await orderOf())[0]).toBe(issue)
    expect(value(await next.list())).toEqual([])
  })

  test('a move does not reopen an entry he undid', async () => {
    const undone = (await sized('small')) as IssueId
    const next = queueNext(world.deps)
    value(await next.add({ issue: undone, why: 'x', by: 'owner' }))
    value(await next.undo(undone))
    expect(await admitted()).toEqual([undone])
    await world.send(undone, 'lead_started', 'lead_started', { attempt: 1, terminal: 't1', seat })
    await world.send(undone, 'moved_host', 'moved_host', { attempt: 1, why: 'drain', detail: 'x' })
    value(await setQueueState(world.deps, { project: 'solo', state: 'drain', by: 'owner', paused: false }))
    await admitted()
    expect(value(await next.list())).toEqual([])
  })

  test('a move does not reopen an entry spent on an earlier attempt', async () => {
    const spent = (await sized('small')) as IssueId
    const next = queueNext(world.deps)
    value(await next.add({ issue: spent, why: 'x', by: 'owner' }))
    expect(await admitted()).toEqual([spent])
    await world.send(spent, 'lead_started', 'lead_started', { attempt: 1, terminal: 't1', seat })
    expect(await world.send(spent, 'lead_gone', 'lead_gone', { attempt: 1, detail: 'its terminal ended' })).toBe(
      'queued',
    )
    await finalized()
    world.clock.set(new Date(world.clock.now().getTime() + HOUR))
    expect(await admitted()).toEqual([spent])
    await world.send(spent, 'lead_started_2', 'lead_started', { attempt: 2, terminal: 't2' })
    await world.send(spent, 'moved_host', 'moved_host', { attempt: 2, why: 'drain', detail: 'x' })
    value(await setQueueState(world.deps, { project: 'solo', state: 'drain', by: 'owner', paused: false }))
    await admitted()
    expect(value(await next.list())).toEqual([])
  })

  test('an Issue a lead has started is refused, waiting or not', async () => {
    const issue = (await sized('small')) as IssueId
    value(await admissionPass(world.deps))
    await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: 't1' })
    const until = '2027-01-01T00:00:00Z'
    expect(await world.send(issue, 'deferred', 'deferred', { attempt: 1, until }, 'lead')).toBe('waiting')
    expect((await queueNext(world.deps).add({ issue, why: 'x', by: 'owner' })).ok).toBe(false)
  })

  test('a repeated call changes nothing, an undo ends the entry and its change reads taken back', async () => {
    const issue = (await sized('small')) as IssueId
    const next = queueNext(world.deps)
    const first = value(await next.add({ issue, why: 'first', by: 'owner' }))
    world.clock.set(new Date(world.clock.now().getTime() + HOUR))
    expect(value(await next.add({ issue, why: 'again', by: 'agent' }))).toEqual({
      entry: first.entry,
      stored: false,
      notice: null,
    })
    expect(value(await next.undo(issue))).toMatchObject({ stored: true })
    expect(value(await next.undo(issue))).toMatchObject({ stored: false })
    const rows: unknown[] = await world.db
      .sql`SELECT kind, verdict, ended_at IS NOT NULL AS ended FROM factory.machine_changes`
    expect(rows).toEqual([{ kind: 'order', verdict: 'taken back', ended: true }])
  })

  test('ending a source keeps the standing order whose words start as named', async () => {
    const note = (what: string) => ({
      key: what,
      at: world.clock.now(),
      what,
      project: null,
      issue: null,
      ref: null,
      by: 'owner',
      figure: '',
      limit: null,
      before: null,
      source: 'mode',
      kind: 'order' as const,
    })
    const standing = async (keep: string | undefined) => {
      await world.deps.uow.run(async ({ changes }) => {
        await changes.endSource('mode', world.clock.now(), keep)
        return { ok: true, value: null }
      })
      const rows: { what: string }[] = await world.db
        .sql`SELECT what FROM factory.machine_changes WHERE ended_at IS NULL`
      return rows.map((row) => row.what)
    }
    await world.deps.uow.run(async ({ changes }) => {
      await changes.insert(note('mode: off (was on)'))
      return { ok: true, value: null }
    })
    expect(await standing('mode: off')).toEqual(['mode: off (was on)'])
    expect(await standing('mode: on')).toEqual([])
  })

  test('the eleventh entry is taken with a notice that names the oldest, and a pause ends the entries', async () => {
    const issues: IssueId[] = []
    for (let i = 0; i < 11; i++) issues.push((await sized('small')) as IssueId)
    const next = queueNext(world.deps)
    const replies = []
    for (const issue of issues) replies.push(value(await next.add({ issue, why: 'x', by: 'owner' })))
    expect(replies.slice(0, 10).every((reply) => reply.notice === null)).toBe(true)
    expect(replies[10]?.notice).toContain(`Issue ${issueNumber(issues[0] as IssueId)}`)

    value(await setQueueState(world.deps, { project: 'solo', state: 'drain', by: 'owner', paused: true }))
    value(await admissionPass(world.deps))
    expect(value(await next.list())).toEqual([])
    const refused = await next.add({ issue: issues[0] as IssueId, why: 'x', by: 'owner' })
    expect(refused.ok).toBe(false)
  })
})

describe('his orders', () => {
  const id = (n: number) => issueId(n)
  const open = (n: number, extra: Partial<OpenIssue> = {}): OpenIssue => ({
    id: id(n),
    project: 'solo',
    kind: 'feature',
    state: 'queued',
    waitReason: null,
    finalizing: false,
    ...extra,
  })
  const order = (issues: OpenIssue[], next: number[] = [], prio: [number, number][] = []) =>
    orderQueue({
      open: issues,
      edges: [],
      prio: new Map(prio.map(([n, v]) => [id(n), v])),
      planRank: new Map([['first', 1]]),
      next: next.map(id),
    }).map((row) => issueNumber(row.issue.id))

  test('an order goes before an older finding and a plan step, the oldest order first', () => {
    const issues = [
      open(1),
      open(2, { plan: 'first' }),
      open(3, { ordered: true, size: 'large' }),
      open(4, { ordered: true, size: 'small' }),
    ]
    expect(order(issues)).toEqual([3, 4, 2, 1])
  })

  test('an incident, a landing and queue next go before an order', () => {
    const issues = [
      open(1, { ordered: true }),
      open(2),
      open(3, { landing: true }),
      open(4, { kind: 'incident', project: 'other' }),
    ]
    expect(order(issues, [2])).toEqual([3, 4, 2, 1])
  })

  test('a plan step with a message number keeps its plan rank', () => {
    const issues = [open(1, { plan: 'first' }), open(2, { plan: 'unranked', ordered: true })]
    expect(order(issues)).toEqual([1, 2])
  })

  test('the prio of one of his orders puts it before an older one', () => {
    const issues = [open(1, { ordered: true }), open(2, { ordered: true })]
    expect(order(issues, [], [[2, 1]])).toEqual([2, 1])
  })

  const filed = async (actor: Actor, filer?: Filer): Promise<IssueId> => {
    const { issue } = value(
      await fileIssue(world.deps, {
        key: key('filed', world.deps.ids.next('signal')),
        event: {
          kind: 'filed',
          payload: { repo: 'solo', title: 'a change', kind: 'feature', origin: 'you', ...(filer ? { filer } : {}) },
          actor,
        },
      }),
    )
    await world.send(issue.id, 'settled', 'settled', { size: 'medium' })
    return issue.id
  }
  const chatNamed = async (name: string): Promise<number> => {
    const rows: { thread: number }[] = await world.db.sql`
      INSERT INTO factory.threads (made_id, product, products, made_at)
      VALUES (${name}, 'solo', ${world.db.sql.array(['solo'], 'TEXT')}, now()) RETURNING thread`
    return Number(rows[0]?.thread)
  }
  const said = async (thread: number, author: 'owner' | 'host'): Promise<number> => {
    const rows: { n: string }[] = await world.db.sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      VALUES (${`${author}-${thread}`}, ${thread}, ${author}, 'message', 'Go.', now()) RETURNING n`
    return Number(rows[0]?.n)
  }

  test('the pass reads an order from the filing and says how many go first', async () => {
    const [his, other] = [await chatNamed('his'), await chatNamed('other')]
    const finding = await filed('factory')
    const notHis = await filed(`thread:${his}`, { message: await said(his, 'host') })
    const named = await said(his, 'owner')
    const elsewhere = await filed(`thread:${other}`, { message: named })
    const chat = await filed(`thread:${his}`, { message: named })
    const hermes = await filed('owner:hermes')
    const signal = await filed('factory', { source: 'owner:hermes' })

    world.host.loadValue = ok(75)
    const pass = value(await admissionPass(world.deps))
    world.host.loadValue = ok(1)
    expect(pass.queue.map((q) => q.issue)).toEqual([chat, hermes, signal, finding, notHis, elsewhere])
    expect(pass.queue.find((q) => q.issue === finding)?.reason?.message).toStartWith(
      '3 queued Issues go first (your orders: 3)',
    )
  })
})

describe('the queue order within a priority', () => {
  test('a small Issue filed after a large one of the same prio starts first', async () => {
    const large = await sized('large')
    const small = await sized('small')
    expect(await admitted()).toEqual([small])
    expect(large).not.toBe(small)
  })

  test('the Issue number decides between equal sizes, and unsized counts as medium', async () => {
    const first = await sized(null)
    const second = await sized('medium')
    const third = await sized('small')
    const queue = await orderOf()
    expect(queue.slice(0, 3)).toEqual([third, first, second])
  })

  test('a large Issue that waited 12 hours is not starved by a fresh small one', async () => {
    const large = await sized('large')
    world.clock.set(new Date(world.clock.now().getTime() + 12 * HOUR))
    await world.calm()
    const small = await sized('small')
    expect(await admitted()).toEqual([large])
    expect(small).not.toBe(large)
  })

  test("the owner's prio is never overridden by size", async () => {
    const large = await sized('large')
    const small = await sized('small')
    value(await setPrio(world.deps, { issue: large as IssueId, value: 5, key: key('prio', 'large') }))
    expect(await admitted()).toEqual([large])
    expect(small).not.toBe(large)
  })

  test("the pass starts the plan's step that others wait for, filed or not, before an older one", async () => {
    const files = {
      'one/plan.md': '---\nproduct: solo\ntitle: one\n---\n',
      'one/a.yaml': 'title: A\nfacts: { why: a }\n',
      'one/b.yaml': 'title: B\nfacts: { why: b }\n',
      'one/c.yaml': 'title: C\nafter: [b]\nfacts: { why: c }\n',
    }
    world.source.set('solo', {
      folder: {
        commit: 'c1',
        files: Object.entries(files).map(([path, text]) => ({
          path: `docs/plan/${path}`,
          blob: new Bun.CryptoHasher('sha1').update(text).digest('hex'),
          state: 'text' as const,
          text,
        })),
      },
    })
    const { filed } = value(await planningPass(world.deps))
    expect(filed.map((f) => f.row)).toEqual(['a', 'b'])
    for (const { issue } of filed) await world.send(issue, 'settled', 'settled', {})
    expect(await admitted()).toEqual([filed[1]?.issue as string])
  })

  test('Issues of equal size go in filing order, and never ahead of a smaller one', async () => {
    const a = await sized('medium')
    const b = await sized('medium')
    const big = await sized('large')
    const little = await sized('small')
    const queue = await orderOf()
    expect(queue.slice(0, 4)).toEqual([little, a, b, big])
  })
})

describe('the merge line in the queue view', () => {
  const lines = (read: MergeLines['lines']): CapacityDeps => ({ ...world.deps, mergeLines: { lines: read } })
  const view = async (deps: CapacityDeps) => value(await queueView(deps))

  test('a crowded repo goes later and the entry says so; an unread line keeps the order and is noted', async () => {
    world.source.add('other', {
      project: { state: 'text', sha: 'sha-o', value: { apiVersion: 'factory/v2', name: 'other', leads: 1, lanes: {} } },
    })
    value(await syncProjects(world.deps, { fetch: false }))
    const first = await sized('small')
    const second = await world.file({ repo: 'other' })
    await world.send(second, 'settled', 'settled', { size: 'small' })

    const crowded = await view(
      lines(async () => ok([{ project: 'solo', holder: null, inLine: 2, oldestAt: world.clock.now() }])),
    )
    expect(crowded.queue.map((e) => [e.issue, e.lineWaiting])).toEqual([
      [second, undefined],
      [first as IssueId, 2],
    ])
    const unread = await view(lines(async () => err(portError('timeout', 'ps did not answer'))))
    expect(unread.queue.map((e) => e.issue)).toEqual([first, second] as IssueId[])
    expect(unread.notes.join(' ')).toContain('merge lines unread (ps did not answer)')
  })
})
