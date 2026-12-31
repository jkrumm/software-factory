import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { YoursModel, whenWords } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { yoursPlain } from '../../../cli/src/plain-forms.ts'
import { factoryBoard } from '../../src/app/loops/pin-board.ts'
import { pinReads } from '../../src/compose-pin.ts'
import { countYours, matterProducts, needsModel, needsOfProduct, readNeeds } from '../../src/read/needs.ts'
import { readYours } from '../../src/read/yours.ts'
import { readOpenAsk } from '../../src/read/yours-chats.ts'
import { PROBE_IDS } from '../../src/kernel/probe-ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** The owner's list as matters: one thing is one matter, the sentence counts them, and a matter without a time says so. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-12-25T12:00:00Z')
const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000)

async function errand(
  id: string,
  summary: string,
  fields: {
    need?: string
    thing?: string
    command?: string
    minutes?: number
    expiresAt?: Date
    doneWhen?: string
    raised?: number
  } = {},
) {
  const card = fields.minutes === undefined ? null : JSON.stringify({ minutes: fields.minutes, from: {} })
  await sql`INSERT INTO factory.errands
    (id, key, summary, raised_at, reached_owner_at, source, need, thing, command, expires_at, done_when, card)
    VALUES (${id}, ${`key_${id}`}, ${summary}, ${at(fields.raised ?? -60)}, ${at(-60)}, 'ask-human', ${fields.need ?? null},
      ${fields.thing ?? null}, ${fields.command ?? null}, ${fields.expiresAt ?? null}, ${fields.doneWhen ?? null},
      ${card}::text::jsonb)`
}

const read = async () => YoursModel.parse(await readYours(sql, await readNeeds(sql, NOW), undefined))

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
})
beforeEach(async () => {
  await sql`DELETE FROM factory.errands`
  await sql`DELETE FROM factory.loop_passes`
})
afterAll(() => db.stop())

test('nothing open', async () => {
  const yours = await read()
  expect(yours.head).toEqual({
    count: 0,
    minutes: 0,
    unknown: 0,
    next: null,
    sentence: 'Nothing is yours',
  })
  expect(yours.matters).toEqual([])
  expect(yours.blindSince).toBeNull()
})

test('three Errands about one accessory are one matter; two commands for one account are two', async () => {
  const battery = { need: 'hands', thing: 'accessory:switch-battery' }
  await errand('errand_1', 'Change the battery', { ...battery, raised: -180, minutes: 2 })
  await errand('errand_2', 'Battery is low', { ...battery, minutes: 5 })
  await errand('errand_3', 'Swap the cell', battery)
  const account = { need: 'secret', thing: 'account:mail' }
  await errand('errand_4', 'Sign in', { ...account, command: 'make login', minutes: 1 })
  await errand('errand_5', 'Store the key', { ...account, command: 'make store', minutes: 1 })

  const yours = await read()
  expect(yours.matters.map((m) => [m.group, m.ids, m.minutes])).toEqual([
    ['macbook', ['errand_4'], 1],
    ['macbook', ['errand_5'], 1],
    ['hands', ['errand_1', 'errand_2', 'errand_3'], 5],
  ])
  expect(yours.matters[2]).toMatchObject({ id: 'errand_1', act: 'Change the battery', checks: 'none' })
  expect(yours.head).toMatchObject({ count: 3, minutes: 7, unknown: 0, sentence: 'Three things, about 7 minutes' })
})

test('a joined matter is where its command has to be run', async () => {
  const device = { need: 'hands', thing: 'device:printer' }
  await errand('errand_1', 'Restart the printer', { ...device, raised: -180 })
  await errand('errand_2', 'Restart it from the MacBook', { ...device, command: 'make printer' })
  await sql`UPDATE factory.errands SET host = 'macbook' WHERE id = 'errand_2'`
  const [joined] = (await read()).matters
  expect(joined).toMatchObject({ id: 'errand_1', group: 'macbook', place: 'On the MacBook' })
  expect(joined?.command).toBe('make printer')
  expect(joined?.steps).toEqual([])
  await sql`UPDATE factory.errands SET card = '{"steps":["Open the lid"],"from":{"steps":"screen"}}'::jsonb WHERE id = 'errand_1'`
  expect((await read()).matters[0]).toMatchObject({ steps: ['Open the lid'], stepsWritten: true })
  await sql`UPDATE factory.errands SET card = '{"steps":["Open the lid","Run make --force"],"from":{}}'::jsonb, need = 'approval' WHERE id = 'errand_1'`
  await sql`UPDATE factory.errands SET need = 'approval' WHERE id = 'errand_2'`
  expect((await read()).matters[0]).toMatchObject({
    command: null,
    steps: ['Open the lid', 'Run make --force'],
  })
  await sql`UPDATE factory.errands SET need = 'hands' WHERE id IN ('errand_1', 'errand_2')`
  // the named place outweighs a command that names none
  await sql`UPDATE factory.errands SET host = 'macbook', command = NULL WHERE id = 'errand_1'`
  await sql`UPDATE factory.errands SET host = 'any' WHERE id = 'errand_2'`
  expect((await read()).matters).toMatchObject([{ group: 'macbook', place: 'On the MacBook' }])
})

test('a step in a web portal names it, and the count is one on every screen', async () => {
  await errand('errand_1', 'Create a token', { need: 'hands' })
  await errand('errand_2', 'Restart it', { need: 'hands', command: 'make printer' })
  await sql`UPDATE factory.errands SET host = 'portal', card = '{"steps":["On GitHub create a token"],"from":{}}'::jsonb WHERE id = 'errand_1'`
  await sql`UPDATE factory.errands SET host = 'macbook' WHERE id = 'errand_2'`

  const yours = await read()
  expect(yours.matters.find((m) => m.id === 'errand_1')?.place).toBe('In GitHub')
  expect(yours.head.count).toBe(2)
})

test('no minutes is counted as unknown, and an end in 20 minutes comes first', async () => {
  await errand('errand_1', 'Read the letter', { minutes: 3, raised: -500 })
  await errand('errand_2', 'Approve the sign-in', { expiresAt: at(20) })

  const yours = await read()
  expect(yours.matters.map((m) => m.id)).toEqual(['errand_2', 'errand_1'])
  expect(yours.matters[0]).toMatchObject({
    minutes: null,
    endsAt: at(20).toISOString(),
    atEnd: 'The request expires and is closed.',
  })
  expect(yours.head).toMatchObject({
    unknown: 1,
    sentence: 'Two things, about 3 minutes, one without a time',
    next: { id: 'errand_2', endsAt: at(20).toISOString() },
  })
  expect(yoursPlain(yours)).toContain('groups\there 2, macbook 0, hands 0')
})

test('a desk pass of an hour ago leaves a matter with a check unchecked since then', async () => {
  await errand('errand_1', 'Plug in the disk', { doneWhen: 'true' })
  await sql`INSERT INTO factory.loop_passes (loop, last_pass_at) VALUES ('desk', ${at(-60)})`
  await sql`UPDATE factory.loop_passes SET last_ok_at = ${at(-60)}`
  expect((await read()).blindSince).toBe(at(-60).toISOString())
  // a pass that failed since moves last_pass_at only: the last that worked is what counts
  await sql`UPDATE factory.loop_passes SET last_pass_at = ${at(-5)}`
  expect((await read()).blindSince).toBe(at(-60).toISOString())
  await sql`UPDATE factory.loop_passes SET last_ok_at = ${at(-10)}`
  expect((await read()).blindSince).toBeNull()
})

test('a matter has the product the products file gives its repo, as `read needs` says it', async () => {
  await errand('errand_1', 'Sign in')
  await sql`UPDATE factory.errands SET ask_repo = 'dotfiles'`
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('dotfiles', '/src/dotfiles', 'file', '{}'::jsonb)`
  const productsFile = { products: [{ name: 'Agent stack', repos: ['dotfiles'] }] }
  const yours = await readYours(sql, await readNeeds(sql, NOW, { productsFile }), undefined)
  expect(yours.matters[0]?.product).toBe('Agent stack')
})

test('a pending default stands in the row without its written time: `endsAt` carries it', async () => {
  await errand('errand_1', 'Sign in', { expiresAt: at(20) })
  const needs = await readNeeds(sql, NOW)
  const [item] = needs.items
  if (item === undefined) throw new Error('no item')
  const decision = {
    ...item,
    kind: 'decision' as const,
    defaultAt: at(20).toISOString(),
    doThis: {
      ...item.doThis,
      ends: `The factory takes "pino" on ${whenWords('2026-12-25T12:20:00Z')} if you have not answered.`,
    },
  }
  const yours = await readYours(sql, { ...needs, items: [decision] }, undefined)
  expect(yours.matters[0]).toMatchObject({
    ifYouLeave: 'The factory takes "pino" if you have not answered.',
    atEnd: 'The factory takes "pino" if you have not answered.',
    endsAt: at(20).toISOString(),
  })
})

test('a dated gate says its default without the time, which the read words with no preposition', async () => {
  await errand('errand_1', 'Sign in')
  const needs = await readNeeds(sql, NOW)
  const [item] = needs.items
  if (item === undefined) throw new Error('no item')
  const gate = {
    ...item,
    kind: 'gate' as const,
    summary: `Default "x" is taken ${whenWords('2026-12-25T12:20:00Z')}.`,
    defaultAt: at(20).toISOString(),
    doThis: {
      ...item.doThis,
      ends: `The default "x" is taken at its next pass (due since ${whenWords('2026-12-25T11:00:00Z')}).`,
    },
  }
  const yours = await readYours(sql, { ...needs, items: [gate] }, undefined)
  expect(yours.matters[0]).toMatchObject({
    ifYouLeave: 'Default "x" is taken.',
    atEnd: 'The default "x" is taken at its next pass.',
  })
})

test('a comment ask whose time passed is no coming end', async () => {
  await sql`INSERT INTO factory.artifacts (id, key, kind, format, author, repo, title, created_at, comments_by)
    VALUES ('artifact_2', 'key_a2', 'report', 'markdown', 'lead', 'app', 'Old', ${at(-6000)}, ${at(-4000)})`
  await errand('errand_1', 'Approve the sign-in', { expiresAt: at(20) })
  const yours = await read()
  expect(yours.head.next?.id).toBe('errand_1')
  expect(yours.matters.find((m) => m.id === 'artifact_2')).toMatchObject({ endsAt: null, atEnd: null })
  await sql`DELETE FROM factory.artifacts WHERE id = 'artifact_2'`
})

test('a document that asks takes its words over 220, markup not read', async () => {
  await sql`INSERT INTO factory.artifacts (id, key, kind, format, author, repo, title, created_at, comments_by)
    VALUES ('artifact_1', 'key_a1', 'report', 'markdown', 'lead', 'app', 'Findings', ${at(-60)}, ${at(600)})`
  await sql`INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, created_at)
    VALUES ('artifact_1', 1, 'rev_1', 'blob_1', 'x', 1, ${at(-60)})`
  // a table's rule row and a link's address are not read
  const text = `|-|-|\n[the letter](https://example.com/a/b) ${'word '.repeat(658)}`
  const blobs = { put: async () => ok({ path: '', sha256: '', bytes: 0 }), get: async () => ok(text) }
  const yours = await readYours(sql, await readNeeds(sql, NOW), blobs)
  expect(yours.matters[0]).toMatchObject({ kind: 'comment', act: 'Comment on: Findings', minutes: 3, group: 'here' })
})

test('a matter he put off leaves the count and stands in `later` with its time', async () => {
  await errand('errand_1', 'Change the battery', { minutes: 2 })
  await errand('errand_2', 'Read the letter', { minutes: 3 })
  await sql`DELETE FROM factory.artifact_revisions`
  await sql`DELETE FROM factory.artifacts`
  await sql`INSERT INTO factory.matters_later (matter_id, until, by, at) VALUES ('errand_1', ${at(60)}, 'owner', ${at(-1)})`

  const yours = await read()
  expect(yours.head).toMatchObject({ count: 1, minutes: 3, sentence: 'One thing, about 3 minutes' })
  expect(yours.later).toMatchObject([{ id: 'errand_1', until: at(60).toISOString(), sign: null, words: null }])
  expect(yoursPlain(yours)).toContain(`later\terrand_1\t${whenWords(at(60))}\tChange the battery`)
  // the sentences and columns with a time say it in words
  const blind = yoursPlain({
    ...yours,
    blindSince: at(0).toISOString(),
    head: { ...yours.head, next: { id: 'errand_2', endsAt: at(90).toISOString(), act: 'Read' } },
  })
  expect(blind).toContain(`blind\tno check since ${whenWords(at(0))}`)
  expect(blind).toContain(`next\terrand_2\t${whenWords(at(90))}\tRead`)
  await sql`DELETE FROM factory.matters_later`
})

test('a held signal is a matter of his list and counts', async () => {
  await sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state)
    VALUES ('signal_1', 'github', 'request', 'github', 'outside', 'app', 'f1', 'Public report', 'words', ${at(-5)}, 'held')`
  try {
    const yours = await read()
    expect(yours.matters).toMatchObject([
      { id: 'signal_1', ids: ['signal_1'], kind: 'held_signal', text: 'Public report', minutes: 1 },
    ])
    expect(yours.head.count).toBe(1)
  } finally {
    await sql`DELETE FROM factory.intake_signals`
  }
})

test('one put off and one quarantined: overview, needs, the pin and the glance print the number of /yours', async () => {
  await errand('errand_1', 'Change the battery')
  await errand('errand_2', 'Read the letter')
  await sql`INSERT INTO factory.matters_later (matter_id, until, by, at) VALUES ('errand_1', ${at(60)}, 'owner', ${at(-1)})`
  await sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state)
    VALUES ('signal_1', 'github', 'request', 'github', 'outside', 'app', 'f1', 'Public report', 'words', ${at(-5)}, 'held')`
  try {
    const { head } = await read()
    expect(head.count).toBe(2)
    // the overview, the headline and the team's wake
    expect(await countYours(sql, NOW)).toBe(head.count)
    // `read needs`; the glance prints the overview's `counts.yours`, else this one
    const needs = await readNeeds(sql, NOW)
    const model = needsModel(needs, { redact: false })
    expect(model.counts.yours).toBe(head.count)
    expect(needsOfProduct(model, 'none such', matterProducts(needs, { redact: false })).counts.yours).toBe(0)
    expect([...needs.resting]).toEqual(['errand_1'])
    // the pin's own read names no matter he put off
    const pin = pinReads({
      sql,
      queueReasons: async () => null,
      seatTable: undefined,
      projectGroupsFile: '/nowhere/project-groups.json',
      longWaitMs: 3_600_000,
      epoch: null,
      roadmapPlans: async () => [],
    })
    const pinned = await pin.needs(NOW)
    expect(pinned.items.map((item) => item.id)).not.toContain('errand_1')
    expect(pinned.items.map((item) => item.id)).toContain('errand_2')
    const board = factoryBoard({
      now: NOW,
      overview: { counts: { work: { running: 0 }, yours: await countYours(sql, NOW) }, health: [], uptime: null },
      needs: pinned,
      runway: { shipped24h: 0, all: { days: null } },
      roadmap: { entries: [], folded: { items: [] } },
      finished: [],
    })
    expect(board.summary).toContain(`${head.count} wartet auf dich`)
  } finally {
    await sql`DELETE FROM factory.intake_signals`
    await sql`DELETE FROM factory.matters_later`
  }
})

test('a question a chat asks is a matter until he answers it', async () => {
  const [made] = (await sql`INSERT INTO factory.threads (made_id, title, made_at) VALUES ('a', 'The queue', ${at(-60)})
    RETURNING thread`) as { thread: number }[]
  const thread = made?.thread ?? 0
  try {
    const [asked] = (await sql`INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      VALUES ('m1', ${thread}, 'thread', 'question', '## Which one?', ${at(-10)}) RETURNING n`) as { n: string }[]
    const yours = await read()
    expect(yours.matters).toMatchObject([
      { id: `chat_${thread}_${asked?.n}`, kind: 'chat', thread, act: 'Which one?', text: 'The queue' },
    ])
    await sql`INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      VALUES ('m2', ${thread}, 'owner', 'message', 'The first.', ${at(-1)})`
    expect((await read()).head.count).toBe(0)
  } finally {
    await sql`DELETE FROM factory.thread_messages`
    await sql`DELETE FROM factory.threads`
  }
})

test("a probe chat's question is no matter of Yours, and its page still shows it", async () => {
  const chat = async (madeId: string) => {
    const [made] = (await sql`INSERT INTO factory.threads (made_id, title, made_at)
      VALUES (${madeId}, 'Weekly note', ${at(-60)}) RETURNING thread`) as { thread: number }[]
    const thread = made?.thread ?? 0
    await sql`INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      VALUES (${`q_${madeId}`}, ${thread}, 'thread', 'question', 'Monday or Friday?', ${at(-10)})`
    return thread
  }
  try {
    const probe = await chat(`${PROBE_IDS}doctor`)
    expect((await read()).matters).toEqual([])
    expect(await countYours(sql, NOW)).toBe(0)
    expect((await readOpenAsk(sql, probe))?.text).toBe('Monday or Friday?')

    const own = await chat('his')
    expect((await read()).matters).toMatchObject([{ kind: 'chat', thread: own }])
    expect(await countYours(sql, NOW)).toBe(1)
  } finally {
    await sql`DELETE FROM factory.thread_messages`
    await sql`DELETE FROM factory.threads`
  }
})
