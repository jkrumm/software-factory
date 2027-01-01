import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type ChangeGroup, KEPT_READS, type KeptRead } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { noteChange, noteStreamed, sharedRun } from '../src/kernel/fresh-for.ts'
import { askedStamp } from '../src/read/asked-stamp.ts'
import { changesAfter } from '../src/read/stream.ts'
import { startMigratedCluster } from './support/migrated-cluster.ts'

/** One change of each group, as the stream says it. */
const SAID: Record<ChangeGroup, { kind: string; subject: string | null }> = {
  issue: { kind: 'issue', subject: 'shipped' },
  session: { kind: 'session', subject: 'stop' },
  decision: { kind: 'decision', subject: 'asked' },
  artifact: { kind: 'artifact', subject: 'created' },
  errand: { kind: 'errand', subject: 'raised' },
  signal: { kind: 'signal', subject: 'held' },
  queue: { kind: 'queue', subject: 'next' },
  plan: { kind: 'plan', subject: 'row' },
  thread: { kind: 'thread', subject: 'mark' },
  'chat-agent': { kind: 'thread', subject: 'agent' },
  agent: { kind: 'agent', subject: 'step' },
  team: { kind: 'agent', subject: 'team' },
  load: { kind: 'place', subject: 'load' },
  account: { kind: 'place', subject: 'account' },
}
const UNKNOWN = [
  { kind: 'banana', subject: null },
  { kind: 'toString', subject: null },
  { kind: 'place', subject: 'moon' },
]

/** Written out by hand, not from the table. */
const MOVED: Record<KeptRead, ChangeGroup[]> = {
  needs: ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'plan', 'team', 'thread'],
  yours: ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'plan', 'team', 'thread'],
  settled: ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'plan', 'thread'],
  'look-at': ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'plan', 'thread'],
  threads: ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'plan', 'thread', 'chat-agent'],
  flow: ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'plan'],
  'project-index': ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'plan'],
  pulse: ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'plan', 'thread', 'load'],
  faults: ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'plan', 'load', 'account'],
  now: ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'load'],
  'at-work': ['agent', 'team', 'session', 'issue', 'queue'],
}

let seq = 0
const stream = (change: { kind: string; subject: string | null }, at = Date.now()) => {
  seq += 1
  const said = { ...change, cursor: `1.${seq}`, at: new Date(at).toISOString() }
  noteStreamed(said)
  return said
}

/** A run whose answer is the count of its runs. */
const counted = (read?: KeptRead) => {
  let runs = 0
  return sharedRun(async (_key: string) => (runs += 1), {
    keepMs: 60_000,
    ...(read ? { movedBy: KEPT_READS[read] } : {}),
  })
}
const drops = async (read: KeptRead | undefined, say: () => unknown): Promise<boolean> => {
  const run = counted(read)
  await run('a')
  say()
  return (await run('a')) === 2
}

test.each(Object.keys(MOVED) as KeptRead[])(
  '%s is dropped by its groups and by an unknown change alone',
  async (read) => {
    const dropped: string[] = []
    for (const [group, change] of Object.entries(SAID)) if (await drops(read, () => stream(change))) dropped.push(group)
    expect(dropped.sort()).toEqual([...MOVED[read]].sort())
    for (const change of UNKNOWN) expect(await drops(read, () => stream(change))).toBe(true)
  },
)

test('every read of the table is walked here', () => {
  expect(Object.keys(MOVED).sort()).toEqual(Object.keys(KEPT_READS).sort())
})

test('a run that names no group is dropped by every change', async () => {
  for (const change of [...Object.values(SAID), ...UNKNOWN])
    expect(await drops(undefined, () => stream(change))).toBe(true)
})

test('a replayed cursor drops nothing, a later one with an earlier time drops', async () => {
  const said = stream(SAID.issue)
  expect(await drops('needs', () => noteStreamed(said))).toBe(false)
  expect(await drops('needs', () => stream(SAID.issue, Date.now() - 60_000))).toBe(true)
})

test('a page that names a change the stream told of drops nothing more, one it did not tell of drops all', async () => {
  const at = Date.now() + 1_000
  const run = counted('needs')
  await run('a')
  stream(SAID.agent, at)
  noteChange(at)
  expect(await run('a')).toBe(1)
  noteChange(at + 1)
  expect(await run('a')).toBe(2)
})

let db: TestCluster
beforeAll(async () => {
  // its own cluster: the stream waits for the commit horizon, which another file's transaction would hold back
  db = await startMigratedCluster({ own: true })
})
afterAll(async () => {
  await db.stop()
})

const START = { txid: 0n, seq: 0n }
const AT = new Date('2026-12-30T10:00:00.000Z')

/** What `write` put on the stream, and whether it drops needs: as a shared run and as the stored reading. */
const told = async (write: () => Promise<unknown>) => {
  await db.sql`TRUNCATE factory.changes`
  const before = await askedStamp(db.sql)
  await write()
  const { changes } = await changesAfter(db.sql, { cursor: START, limit: 50 })
  return {
    changes: changes.map(({ kind, subject }) => [kind, subject]),
    run: await drops('needs', () => changes.forEach(noteStreamed)),
    stored: (await askedStamp(db.sql)) !== before,
  }
}

test('a Decision that reaches the owner, a paused plan and a shift each drop needs', async () => {
  await db.sql`INSERT INTO factory.issues (id, repo, state, attempt, version) VALUES ('issue_1', 'app', 'working', 1, 1)`
  await db.sql`INSERT INTO factory.decisions
    (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
    VALUES ('decision_1', 'decision_1', 'issue_1', 'app', 1, 'Which?', 'This', 'the code', '[]'::jsonb,
      ${{ consequence: 'it waits', default: null, waitMinutes: null }}::jsonb, ${AT})`
  const step = (name: string) => () =>
    db.sql`INSERT INTO factory.decision_steps (decision_id, step, outcome, at) VALUES ('decision_1', ${name}, 'open', ${AT})`
  expect(await told(step('judge'))).toEqual({ changes: [], run: false, stored: false })
  expect(await told(step('owner'))).toEqual({ changes: [['decision', 'reached']], run: true, stored: true })
  expect(
    await told(
      () =>
        db.sql`INSERT INTO factory.plan_events (plan_id, kind, actor, at) VALUES ('app/ui', 'paused', 'thread:1', ${AT})`,
    ),
  ).toEqual({ changes: [['plan', 'status']], run: true, stored: true })
  const say = (kind: string, subject: string) => () =>
    db.sql`INSERT INTO factory.changes (kind, subject) VALUES (${kind}, ${subject})`
  expect(await told(say('agent', 'team'))).toMatchObject({ run: true, stored: true })
  expect(await told(say('agent', 'step'))).toMatchObject({ run: false, stored: false })
})
