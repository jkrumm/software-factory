import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { postgresInsightStore } from '../../src/adapters/postgres/insight-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { worthPass } from '../../src/app/loops/worth.ts'
import { USE_WINDOWS } from '../../src/domains/improve/worth.ts'
import { readUseFacts } from '../../src/read/use-facts.ts'
import { readWorthFacts } from '../../src/read/worth-facts.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/* The counts behind the three rules about use, over a real Postgres. */
let db: TestCluster
const NOW = new Date('2026-12-25T12:00:00Z')
const at = (day: string, time = '10:00') => new Date(`2026-12-${day}T${time}:00Z`)

const refused = async (operation: string, caller: string, status: number, when: Date, times = 1) => {
  await db.sql`INSERT INTO factory.api_refusals (at, operation, caller, status)
    SELECT ${when}, ${operation}, ${caller}, ${status} FROM generate_series(1, ${times})`
}

let message = 0
interface Sent {
  author?: string
  kind?: string
  reply?: string | null
  id?: string
}

/** A message closed `minutes` after it was stored, by `reply`; null: nothing was said back, as a move leaves it. */
const sent = async (
  when: Date,
  minutes: number | null,
  { author = 'owner', kind = 'message', reply = 'answer', id = '' }: Sent = {},
) => {
  message += 1
  const closed = minutes === null ? null : new Date(when.getTime() + minutes * 60_000)
  const [{ n }] = await db.sql`
    INSERT INTO factory.thread_messages (id, thread, plan, author, kind, text, stored_at, answered_at)
    VALUES (${id || `m${message}`}, 1, '', ${author}, ${kind}, 't', ${when}, ${closed}) RETURNING n`
  if (closed && reply) {
    await db.sql`INSERT INTO factory.thread_messages (id, thread, plan, author, kind, to_n, text, stored_at)
      VALUES (${`r${message}`}, 1, '', 'thread', ${reply}, ${n}, 't', ${closed})`
  }
  return Number(n)
}

/** The copy a move or a split makes of message `of`: stored when it was made. */
const copied = async (of: number, when: Date, answered: Date | null) => {
  message += 1
  const [{ n }] = await db.sql`
    INSERT INTO factory.thread_messages (id, thread, plan, author, kind, text, stored_at, answered_at, from_thread, from_n)
    VALUES (${`thread:pass:${of}:${message}`}, 1, '', 'owner', 'message', 't', ${when}, ${answered}, 1, ${of})
    RETURNING n`
  return Number(n)
}

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('software-factory', '/src/software-factory', 'file', '{}'::jsonb)`
  await db.sql`INSERT INTO factory.threads (thread, made_id, made_at, reopened_at) OVERRIDING SYSTEM VALUE VALUES (1, 'c1', ${at('20')}, ${at('20')})`
  await refused('queue.order', 'thread', 403, at('19'), 2)
  await refused('queue.order', 'thread', 403, at('21'))
  // eight days back is past the week
  await refused('queue.order', 'thread', 403, at('17'), 5)
  // a 404 of a chat is no refusal of what it may do, and another caller is no chat
  await refused('issue.show', 'thread', 404, at('22'))
  await refused('issue.show', 'thread', 404, at('23'))
  await refused('issue.new', 'agent', 403, at('22'))
  await refused('issue.new', 'agent', 403, at('23'))
  await refused('hook.post', 'agent', 409, at('24'), 101)
  await refused('hook.post', 'agent', 409, at('22'), 500)
  // two statuses of one operation do not add up
  await refused('slot.take', 'agent', 404, at('25'), 60)
  await refused('slot.take', 'agent', 409, at('25'), 60)
  await sent(at('25', '08:00'), 30)
  await sent(at('25', '09:00'), 6, { reply: 'question' })
  // moved while open: closed with nothing said back, and counted as its copy (still open) alone
  const moved = await sent(at('25', '09:00'), 40, { reply: null })
  await copied(moved, at('25', '09:40'), null)
  // passed on again and answered two minutes later: it waited 42 minutes since he sent it
  const first = await sent(at('25', '09:00'), 40, { reply: null })
  const second = await copied(first, at('25', '09:40'), at('25', '09:41'))
  const third = await copied(second, at('25', '09:41'), at('25', '09:42'))
  await db.sql`INSERT INTO factory.thread_messages (id, thread, plan, author, kind, to_n, text, stored_at)
    VALUES ('r-third', 1, '', 'thread', 'answer', ${third}, 't', ${at('25', '09:42')})`
  // split off once answered: the copy comes closed, the wait stays the original's
  const answered = await sent(at('25', '09:30'), 20)
  await copied(answered, at('25', '11:00'), at('25', '09:50'))
  // a talk's history and the trace of a taken-back split repeat a message already counted
  await sent(at('25', '09:00'), 50, { id: 'thread:pass:9:back:99', reply: null })
  await sent(at('25', '09:00'), 50, { id: 'thread:copy:2:1' })
  await sent(at('25', '10:00'), 5)
  await sent(at('25', '11:00'), null)
  await sent(at('23'), 60)
  await sent(at('25', '08:00'), 60, { author: 'probe' })
  await sent(at('25', '08:00'), 60, { kind: 'comment' })
})

afterAll(async () => {
  await db?.stop()
})

test('refusals by day and the slow answers of 24 hours', async () => {
  const facts = await readUseFacts(db.sql, NOW, USE_WINDOWS)
  expect(facts.refusedToChats).toEqual([{ operation: 'queue.order', days: 2, times: 3 }])
  expect(facts.refusedCalls.filter((one) => one.times > 100)).toEqual([
    { operation: 'hook.post', day: '2026-12-24', times: 101 },
  ])
  expect(facts.slowAnswers).toEqual({ count: 4, of: 7, longestMs: 42 * 60_000 })
})

test('the daily pass opens the three, and an unreadable table leaves them open', async () => {
  const uow = postgresUnitOfWork(db.sql, (tx) => ({ insights: postgresInsightStore(tx) }))
  const pass = () =>
    worthPass({
      uow,
      clock: { now: () => NOW },
      read: (now, days) => readWorthFacts(db.sql, { now, days, productsFile: { products: [] } }),
    })
  const open = async () =>
    ((await db.sql`SELECT rule FROM factory.insights WHERE ended_at IS NULL ORDER BY rule`) as { rule: string }[]).map(
      (row) => row.rule,
    )
  expect(await pass()).toMatchObject({ ok: true, value: { opened: 3 } })
  expect(await open()).toEqual(['call-refused', 'chat-refused', 'slow-answer'])
  await db.sql`ALTER TABLE factory.api_refusals RENAME TO api_refusals_away`
  expect(await pass()).toMatchObject({ ok: false })
  expect(await open()).toEqual(['call-refused', 'chat-refused', 'slow-answer'])
})
