import { afterAll, beforeAll, expect, test } from 'bun:test'
import { NeedsModel } from '@software-factory/contract'
import type { ChainModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import type { SQL } from 'bun'
import {
  countYours,
  matterProducts,
  needsModel,
  needsOfProduct,
  readNeeds,
  REDACTED_TITLE,
} from '../../src/read/needs.ts'
import { needsPlain } from '../../../cli/src/plain-forms.ts'

/** The owner's list: what is his is counted, intake is counted apart, what he set himself is never counted. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
const json = (value: unknown): string => JSON.stringify(value)

let keys = 0
async function issue(id: string, state: string, wait: Record<string, unknown> | null) {
  const reason = typeof wait?.reason === 'string' ? wait.reason : null
  await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version) VALUES (${id}, 'app', ${state}, ${reason}, 2)`
  const event = async (version: number, kind: string, at: Date, payload: unknown, to: string, w: unknown) => {
    await sql`INSERT INTO factory.issue_events
      (id, issue_id, key, kind, payload, actor, at, result, version, to_state, wait)
      VALUES (${`event_${++keys}`}, ${id}, ${`key_${keys}`}, ${kind}, ${json(payload)}::text::jsonb, 'owner', ${at}, 'applied',
        ${version}, ${to}, ${w === null ? null : json(w)}::text::jsonb)`
  }
  await event(
    1,
    'filed',
    ago(50),
    { repo: 'app', title: `Work of ${id}`, kind: 'feature', origin: 'you' },
    'settling',
    null,
  )
  await event(2, wait ? 'paused' : 'admitted', ago(40), {}, state, wait)
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await issue('issue_1', 'waiting', { reason: 'paused', detail: 'The owner waits for the release', since: 2 })
  await issue('issue_2', 'working', null)
  await sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, detail, raised_at, reached_owner_at, source)
    VALUES ('errand_1', 'key_errand_1', NULL, NULL, 'Rotate the key', 'In the portal', ${ago(30)}, ${ago(30)}, 'ask-human')`
  await sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state)
    VALUES ('signal_1', 'github', 'request', 'github', 'outside', 'app', 'f1', 'Public report', 'words', ${ago(1)}, 'held')`
  await sql`INSERT INTO factory.capacity_queue_states (project, state, set_at) VALUES ('app', 'drain', ${ago(5)}), ('argo', 'run', ${ago(5)})`
})
afterAll(() => db.stop())

test('a quarantined signal is intake, a 30-hour-old Errand is counted, and what he set is shown and not counted', async () => {
  const needs = NeedsModel.parse(needsModel(await readNeeds(sql, NOW), { redact: false }))
  expect(needs.counts).toMatchObject({ yours: 2, intake: 1, errand: 1, held_signal: 1 })
  expect(needs.items.find((item) => item.id === 'errand_1')?.stale).toBe(true)
  // what to do is the server's: the Errand names a portal, the signal its promote verb, the pause and the switch their lift
  expect(needs.items.find((item) => item.id === 'errand_1')?.doThis).toMatchObject({
    machine: 'portal',
    command: null,
  })
  expect(needs.items.find((item) => item.id === 'signal_1')?.doThis.command).toBe(
    'factory signal promote signal_1 --repo app',
  )
  expect(needs.setByYou.map((s) => s.doThis.command)).toEqual([
    'factory queue set run --project app',
    "factory issue note 1 'go on' --wake",
  ])
  expect(needs.setByYou.map((s) => [s.kind, s.id, s.since])).toEqual([
    ['switch', 'switch:app', ago(5).toISOString()],
    ['pause', 'issue_1', ago(40).toISOString()],
  ])
  expect(needs.setByYou[1]).toMatchObject({
    issue: 'issue_1',
    title: 'Work of an Issue',
    summary: 'The owner waits for the release',
    until: null,
  })
  // the overview counts with the same queries
  expect(await countYours(sql, NOW)).toBe(needs.counts.yours)
})

/** A chain of the edges alone: what waits behind what is all the owner's list asks of it. */
const chainOf = (held: Record<string, readonly string[]>): ChainModel => ({
  at: NOW.toISOString(),
  nodes: [],
  edges: Object.entries(held).flatMap(([to, from]) => from.map((id) => ({ from: id, to, closed: false }))),
  blocking: {},
})
const numbered = (count: number, name: (n: number) => string): string[] =>
  Array.from({ length: count }, (_, n) => name(n + 1))

test('next is ordered by rows plus Issues held, ends with the product to plan, and leaves items in kind order', async () => {
  // the first test's Errand and pause are over, so what follows is all there is
  await sql`UPDATE factory.errands SET done_at = ${NOW} WHERE id = 'errand_1'`
  await sql`UPDATE factory.issues SET state = 'working', wait_reason = NULL WHERE id = 'issue_1'`
  await issue('issue_3', 'working', null)
  await issue('issue_4', 'queued', null)
  // stored as a path, as an old row may be: the drain of 'app' keeps it out all the same
  await sql`UPDATE factory.issues SET repo = '/src/app' WHERE id = 'issue_4'`
  await sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at, run_status, run_exit, run_head, run_at, run_attempts)
    VALUES ('errand_2', 'key_errand_2', 'issue_2', 1, 'Run the install', ${ago(3)}, ${ago(3)}, 'failed', 1,
      'fix the sudoers.d/colima mode first', ${ago(2)}, 1)`
  await sql`INSERT INTO factory.decisions
    (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
    VALUES ('decision_1', 'key_decision_1', 'issue_3', 'app', 1, 'Which logger?', 'Use pino', 'checked', '[]'::jsonb,
      '{"consequence":"x","default":"pino","waitMinutes":2880}'::jsonb, ${ago(1)})`
  await sql`INSERT INTO factory.planning_projects (name, repo, project, source)
    VALUES ('app', '/src/app', '{}'::jsonb, 'file'), ('argo', '/src/argo', '{}'::jsonb, 'file')`

  const needs = await readNeeds(sql, NOW, {
    chain: chainOf({
      issue_2: numbered(3, (n) => `issue_10${n}`),
      issue_3: numbered(17, (n) => `row:app:decided-${n}`),
      issue_4: [...numbered(24, (n) => `issue_2${n}`), ...numbered(49, (n) => `row:app:drained-${n}`)],
    }),
    queue: new Map([['issue_4', { kind: 'drain', message: 'app is set to drain', opensAt: null }]]),
    roadmap: {
      plans: async () => [
        {
          project: 'argo',
          pruned: 0,
          rows: [{ key: 'one', state: 'filable', issue: null, reason: null, outcome: null, target: 'argo' }],
        },
      ],
      groups: { order: ['Other'], of: () => 'Other' },
      productsFile: null,
    },
  })
  const model = NeedsModel.parse(needsModel(needs, { redact: false }))

  expect(model.next.map((line) => [line.kind, line.ref, line.holds])).toEqual([
    ['decision', 'decision_1', { rows: 17, issues: 0 }],
    ['errand', 'errand_2', { rows: 0, issues: 3 }],
    ['planning', 'argo', { rows: 0, issues: 0 }],
  ])
  expect(model.next[1]?.tried).toContain('fix the sudoers.d/colima mode first')
  expect(model.next[2]?.words).toBe('plan argo, 0 days runnable, /plan argo')
  expect(model.items.filter((item) => item.kind !== 'held_signal').map((item) => item.kind)).toEqual([
    'decision',
    'errand',
  ])

  // the read token hears no word of a work repo here either
  await sql`UPDATE factory.planning_projects SET project = '{"work": true}'::jsonb WHERE name = 'app'`
  const redacted = needsModel(await readNeeds(sql, NOW), { redact: true })
  expect(JSON.stringify(redacted.next)).not.toMatch(/logger|install|sudoers|app is set/)
})

test('an owner gate is a next line by what it holds, with its number, age and default date', async () => {
  await issue('issue_5', 'queued', null)
  await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, default_answer, due, source, created_at)
    VALUES ('issue_5', 'owner', 'Give the arena verdict', 'keep it', ${new Date('2026-12-20T00:00:00Z')}, 'plan', ${ago(72)})`
  const [stored] = (await sql`SELECT id FROM factory.planning_gates WHERE issue_id = 'issue_5'`) as { id: string }[]
  const id = stored?.id
  const model = NeedsModel.parse(
    needsModel(await readNeeds(sql, NOW, { chain: chainOf({ issue_5: numbered(17, (n) => `row:app:arena-${n}`) }) }), {
      redact: false,
    }),
  )
  const at = model.next.findIndex((line) => line.ref === `gate_${id}`)
  expect(at).toBeGreaterThanOrEqual(0)
  expect(at).toBeLessThan(2)
  expect(model.next[at]).toMatchObject({
    kind: 'gate',
    holds: { rows: 17, issues: 0 },
    words: `Give the arena verdict, gate ${id}, 3 days, holds 17 rows, default 20 Dec`,
  })
})

test('each item says its product and plan: the plan of its Issue, what the asker named, else none', async () => {
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('app', '/src/app', 'file', '{}'::jsonb), ('mail', '/src/mail', 'file', '{}'::jsonb)
    ON CONFLICT (name) DO NOTHING`
  await sql`INSERT INTO factory.plans (id, project, plan, about, product, title, chunks, blob, commit, synced_at)
    VALUES ('app/inbox', 'app', 'inbox', '["mail"]'::jsonb, 'app', 'Inbox', NULL, 'b', 'c', ${NOW})`
  await issue('issue_90', 'working', null)
  await sql`UPDATE factory.issues SET plan = 'app/inbox' WHERE id = 'issue_90'`
  await sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at)
    VALUES ('errand_90', 'key_errand_90', 'issue_90', 1, 'Passkey', ${ago(2)}, ${ago(2)})`
  await sql`INSERT INTO factory.errands (id, key, summary, raised_at, reached_owner_at, ask_plan, source)
    VALUES ('errand_91', 'key_errand_91', 'Look at the mail', ${ago(2)}, ${ago(2)}, 'app/inbox', 'ask-human')`
  await sql`INSERT INTO factory.errands (id, key, summary, raised_at, reached_owner_at, ask_repo, source)
    VALUES ('errand_92', 'key_errand_92', 'Sign in', ${ago(2)}, ${ago(2)}, 'mail', 'ask-human')`
  await sql`INSERT INTO factory.errands (id, key, summary, raised_at, reached_owner_at, source)
    VALUES ('errand_93', 'key_errand_93', 'Plug in the disk', ${ago(2)}, ${ago(2)}, 'ask-human')`
  await sql`INSERT INTO factory.errands (id, key, summary, raised_at, reached_owner_at, source)
    VALUES ('errand_94', 'key_errand_94', 'Joined only', ${ago(2)}, ${ago(2)}, 'ask-human')`
  await sql`INSERT INTO factory.errand_joins (errand_id, issue_id, attempt, joined_at, key)
    VALUES ('errand_94', 'issue_90', 1, ${ago(1)}, 'join_94')`

  const model = NeedsModel.parse(needsModel(await readNeeds(sql, NOW), { redact: false }))
  const about = (id: string) => {
    const item = model.items.find((one) => one.id === id)
    return [item?.product, item?.plan]
  }
  expect(about('errand_90')).toEqual(['mail', 'app/inbox'])
  expect(about('errand_91')).toEqual(['mail', 'app/inbox'])
  expect(about('errand_92')).toEqual(['mail', null])
  expect(about('errand_93')).toEqual([null, null])
  expect(about('errand_94')).toEqual(['mail', 'app/inbox'])

  const mail = needsOfProduct(model, 'mail', matterProducts(await readNeeds(sql, NOW), { redact: false }))
  expect(mail.items.map((item) => item.id).toSorted()).toEqual(['errand_90', 'errand_91', 'errand_92', 'errand_94'])
  expect(mail.counts).toMatchObject({ errand: 4, yours: 4, intake: 0 })
  expect(needsPlain(model)).toContain('\tno product\t')

  // a request no Issue raised stays redacted when it names an open project; its product is that project's own
  const read = needsModel(await readNeeds(sql, NOW), { redact: true })
  expect(read.items.find((item) => item.id === 'errand_92')).toMatchObject({
    redacted: true,
    repo: null,
    title: REDACTED_TITLE,
    product: 'mail',
  })
  // a name no open project has may be a work repo's: the read token sees no product
  await sql`UPDATE factory.errands SET ask_repo = 'elsewhere' WHERE id = 'errand_92'`
  const hidden = needsModel(await readNeeds(sql, NOW), { redact: true })
  expect(hidden.items.find((item) => item.id === 'errand_92')).toMatchObject({ product: null, plan: null })
})

test('a standing word is set by you with its cover and its uses, never for the read token, and gone once taken back', async () => {
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb) ON CONFLICT (name) DO NOTHING`
  await sql`INSERT INTO factory.permissions (id, kind, project, class, question, words, source_id, given_at, filer)
    VALUES ('permission_1', 'answer', 'app', 'direction', 'Keep the old list?', 'Keep it', 'decision_1', ${ago(3)}, 'owner')`
  await sql`INSERT INTO factory.permissions (id, kind, project, need, matter, question, words, source_id, given_at, filer)
    VALUES ('permission_2', 'hands', 'app', 'hands', 'thing:x', 'Change the battery', 'Do it yourself.', 'errand_9', ${ago(2)}, 'owner')`
  await sql`INSERT INTO factory.errand_refusals (at, rule, source, permission_id)
    VALUES (${ago(1)}, 'standing_word', NULL, 'permission_2'), (${ago(1)}, 'keyless', NULL, NULL)`
  const words = async (redact: boolean) =>
    NeedsModel.parse(needsModel(await readNeeds(sql, NOW), { redact })).setByYou.filter((s) => s.kind === 'permission')
  expect((await words(false)).map((s) => [s.id, s.title, s.summary, s.used, s.doThis.command])).toEqual([
    [
      'permission_2',
      'Do it yourself.',
      'The same thing in app: Change the battery',
      1,
      'factory permission withdraw permission_2',
    ],
    ['permission_1', 'Keep it', 'Questions about direction in app', 0, 'factory permission withdraw permission_1'],
  ])
  expect(await words(true)).toEqual([])
  await sql`UPDATE factory.permissions SET withdrawn_at = ${NOW}`
  expect(await words(false)).toEqual([])
})
