import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { PlanWordsModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { rowChoices, sentences } from '../../src/read/plan-words.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:00:00Z')
const TOKENS = { owner: 'owner-token-0123456789', read: 'read-token-0123456789' }

let db: TestCluster
let app: ReturnType<typeof createApp>
let keys = 0

const event = async (issue: string, version: number, kind: string, payload: Record<string, unknown>) => {
  keys += 1
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${keys}`}, ${issue}, ${`k_${keys}`}, ${kind}, ${payload}::jsonb, 'lead', ${NOW}, 'applied', ${version}, 'working')`
}

const issue = async (id: string, repo: string, plan: string | null, decided: string[] = []) => {
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, plan) VALUES (${id}, ${repo}, 'working', 9, ${plan})`
  await event(id, 1, 'filed', { repo, title: id, kind: 'feature', origin: 'factory' })
  if (decided.length > 0) await event(id, 2, 'shipped', { attempt: 1, decided })
}

const planOf = async (project: string, plan: string, name: string, decided: unknown) => {
  await db.sql`INSERT INTO factory.plans (id, project, plan, name, decided, blob, commit, synced_at)
    VALUES (${`${project}/${plan}`}, ${project}, ${plan}, ${name}, ${decided}::jsonb, 'b', 'c', ${NOW})`
}

const row = async (plan: string, key: string, decided: string) => {
  await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
    VALUES ('app', ${key}, ${plan}, ${`docs/plan/${plan}/${key}.yaml`}, true, 'b', 'c',
      ${{ title: key }}::jsonb, ${{ decided }}::jsonb, ${NOW})`
}

const get = (plan: string, token: string = TOKENS.owner) =>
  app.handle(
    new Request(`http://localhost/v1/plan-words?plan=${plan}`, { headers: { authorization: `Bearer ${token}` } }),
  )
const read = async (plan: string, token?: string) => PlanWordsModel.parse(await (await get(plan, token)).json())

let thread = 0
let said = 0

const message = async (id: string, author: string, text: string) => {
  const [stored] = await db.sql`INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
    VALUES (${id}, ${thread}, ${author}, 'message', ${text}, ${NOW}) RETURNING n`
  return Number(stored.n)
}

beforeAll(async () => {
  db = await startMigratedCluster()
  const { sql } = db
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`
  await planOf('app', 'mail', 'Mail', [
    { date: '2026-12-01', words: 'One thumb, on the sofa.' },
    { date: '2026-12-02', words: 'No templates' },
  ])
  await row('mail', 'bar', 'The bar sits at the bottom. What the owner said: keep it small. It stays grey.')
  await issue('issue_1', 'app', 'app/mail', ['Speaking uses Iris. Revert: use the keyboard', 'No filter'])
  await issue('issue_2', 'app', null)
  await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan) VALUES ('app', 'bar', 'issue_2', ${NOW}, 'app/mail')`
  const [chat] = await sql`INSERT INTO factory.threads (made_id, title, product, products, made_at)
    VALUES ('seed', 'Mail', 'app', ARRAY['app'], ${NOW}) RETURNING thread`
  thread = Number(chat.thread)
  await sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'app', 'mail', ${NOW})`
  await message('agent-says', 'thread', 'No templates, then?')
  said = await message('he-says', 'owner', 'I want it for one thumb,  on the sofa. And quick.')

  await planOf('app', 'bare', 'Bare', null)
  await planOf('app', 'long', 'Long', null)
  for (let ship = 0; ship < 2; ship += 1)
    await issue(
      `issue_${10 + ship}`,
      'app',
      'app/long',
      Array.from({ length: 67 }, (_, line) => `Choice ${ship}.${line}. Revert: undo`),
    )
  await planOf('secret', 'plan', 'Secret', [{ date: '2026-12-01', words: 'private words' }])
  await issue('issue_20', 'secret', 'secret/plan', ['Private choice. Revert: x'])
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

describe('sentences', () => {
  test('splits at the end of a sentence, never inside a path or a version', () => {
    expect(sentences('Read plan.md first. Keep v2.1 here! Why? Because.')).toEqual([
      'Read plan.md first.',
      'Keep v2.1 here!',
      'Why?',
      'Because.',
    ])
  })
})

test('a "Revert:" sentence of a row belongs to the choice before it', () => {
  expect(rowChoices('Drop the tile. Revert: restore it. Keep the line.')).toEqual([
    { text: 'Drop the tile.', revert: 'restore it' },
    { text: 'Keep the line.', revert: null },
  ])
  expect(rowChoices('Drop the tile. Revert: ask the owner first.')).toEqual([{ text: 'Drop the tile.', revert: null }])
})

describe('GET /v1/plan-words', () => {
  test('his words with their message, then the ships and the rows; a sentence that names him is in neither', async () => {
    const words = await read('app/mail')
    expect(words.said).toEqual([
      { date: '2026-12-02', words: 'No templates', message: null },
      { date: '2026-12-01', words: 'One thumb, on the sofa.', message: { thread, n: said } },
    ])
    expect(words.decided.map((one) => [one.choice, one.revert, one.issue, one.row])).toEqual([
      ['Speaking uses Iris', 'use the keyboard', 'issue_1', null],
      ['No filter', null, 'issue_1', null],
      ['The bar sits at the bottom.', null, 'issue_2', 'bar'],
      ['It stays grey.', null, 'issue_2', 'bar'],
    ])
    expect(JSON.stringify(words)).not.toContain('the owner')
    expect(words.decided[0]?.undo.text).toBe(
      'Undo this in Mail: Speaking uses Iris (Issue 1). Its lead wrote: use the keyboard',
    )
    expect(words.decided[0]?.undo.id).toMatch(/^undo:issue_1:[0-9a-f]{64}$/)
    expect(words.decided[1]?.undo.text).toBe('Undo this in Mail: No filter (Issue 1)')
  })

  test('a plan.md without decided has no words of his', async () => {
    expect(await read('app/bare')).toMatchObject({ said: [], saidHidden: 0, decided: [], decidedHidden: 0 })
  })

  test('at most 100 lines, with the number left out', async () => {
    const words = await read('app/long')
    expect(words.decided).toHaveLength(100)
    expect(words.decidedHidden).toBe(34)
  })

  test('a work plan is hidden from the read token, and no plan is 404', async () => {
    expect((await read('secret/plan')).decided).toHaveLength(1)
    expect((await get('secret/plan', TOKENS.read)).status).toBe(404)
    expect((await get('app/none')).status).toBe(404)
  })

  test('the read token is not told where his words stand', async () => {
    const words = await read('app/mail', TOKENS.read)
    expect(words.said.every((one) => one.message === null)).toBe(true)
  })

  test('a row keeps its undo id when it is filed, and a reused key names no old Issue', async () => {
    await row('bare', 'later', 'Keep it flat.')
    const unfiled = (await read('app/bare')).decided[0]
    expect(unfiled?.undo.text).toBe('Undo this in Bare: Keep it flat (row later)')
    await issue('issue_40', 'app', null)
    await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('app', 'later', 'issue_40', ${NOW})`
    expect((await read('app/bare')).decided[0]).toMatchObject({ issue: 'issue_40', undo: { id: unfiled?.undo.id } })
    await event('issue_40', 2, 'shipped', { attempt: 1, decided: ['Keep it flat. Revert: round it'] })
    // one choice, with the ship's words on how to take it back and the id it was first offered under
    const shipped = (await read('app/bare')).decided
    expect(shipped.map((one) => [one.choice, one.revert, one.undo.id])).toEqual([
      ['Keep it flat', 'round it', unfiled?.undo.id ?? ''],
    ])
    await db.sql`DELETE FROM factory.issue_events WHERE issue_id = 'issue_40' AND kind = 'shipped'`
    // the Issue of that key was filed with another title and other facts, and is closed: not this row's
    await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = 'issue_40'`
    await db.sql`UPDATE factory.issue_events SET payload = '{"title":"another row"}'::jsonb WHERE issue_id = 'issue_40'`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES ('ev_note', 'issue_40', 'k_note', 'note_added', ${{ text: 'Plan row later.\ndecided: Something else.' }}::jsonb, 'factory', ${NOW}, 'applied', 2, 'closed')`
    expect((await read('app/bare')).decided[0]?.issue).toBeNull()
  })

  test('a ship line that opens with "Decided: " shows its choice without the word, under the id of its stored text', async () => {
    await planOf('app', 'stamp', 'Stamp', null)
    const stored = 'Decided: the stamp waits out its clock tick. Revert: run it at once'
    await issue('issue_50', 'app', 'app/stamp', [stored])
    const [line] = (await read('app/stamp')).decided
    expect(line).toMatchObject({
      choice: 'the stamp waits out its clock tick',
      revert: 'run it at once',
      issue: 'issue_50',
    })
    expect(line?.undo.text).toBe(
      'Undo this in Stamp: the stamp waits out its clock tick (Issue 50). Its lead wrote: run it at once',
    )
    expect(line?.undo.id).toBe(`undo:issue_50:${new Bun.CryptoHasher('sha256').update(stored).digest('hex')}`)
  })

  test('a sent undo is asked, and taken back once the Issue filed for it has shipped', async () => {
    const undo = (await read('app/mail')).decided[0]?.undo
    if (!undo) throw new Error('no decision')
    const n = await message(undo.id, 'owner', undo.text)
    expect((await read('app/mail')).decided[0]).toMatchObject({ asked: true, takenBackIn: null })
    await issue('issue_30', 'app', null)
    await db.sql`INSERT INTO factory.thread_acts (thread, act, target, message, at) VALUES (${thread}, 'issue.new', 'issue_30', ${n}, ${NOW})`
    expect((await read('app/mail')).decided[0]?.takenBackIn).toBeNull()
    await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = 'issue_30'`
    expect((await read('app/mail')).decided[0]).toMatchObject({ asked: true, takenBackIn: 'issue_30' })
  })
})
