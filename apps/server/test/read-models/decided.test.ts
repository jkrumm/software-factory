import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { DECIDED_MAX_ENTRIES, DecidedModel } from '@software-factory/contract'
import { decidedPlain } from '../../../cli/src/plain-forms.ts'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { readDecided, splitDecided } from '../../src/read/decided.ts'

/**
 * The lines the leads stated on their ships, over a real Postgres. In `app`: issue 1 (a plan row) ships on day 2 with two decided
 * lines and one idea; issue 2 ships on day 9 with one idea; issue 3 ships without lines; issue 4 shipped on day 1 of October, long
 * before the window, and a regressed Issue 5 ships twice. `work-app` has a ship with a line; `big` has more lines than the cap.
 */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-12-01T12:00:00Z')
const at = (day: number, hour = 0): Date => new Date(Date.UTC(2026, 10, day, hour))

let events = 0
async function event(issue: string, version: number, kind: string, when: Date, payload: Record<string, unknown>) {
  events += 1
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`event_${events}`}, ${issue}, ${`key_${events}`}, ${kind}, ${payload}, 'lead', ${when}, 'applied', ${version},
      ${version === 1 ? null : 'working'}, 'working')`
}

async function filed(issue: string, repo: string, title: string, when = at(1), extra: Record<string, unknown> = {}) {
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, ${repo}, 'working', 9)`
  await event(issue, 1, 'filed', when, { repo, title, kind: 'feature', origin: 'factory', ...extra })
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  for (const name of ['app', 'work-app', 'big', 'rows']) {
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES (${name}, ${`/src/${name}`}, ${name === 'work-app' ? 'defaults' : 'file'}, '{}'::jsonb)`
  }

  await filed('issue_1', 'app', 'Scan inbox')
  await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('app', 'scan-inbox', 'issue_1', ${at(1)})`
  await event('issue_1', 2, 'shipped', at(2), {
    attempt: 1,
    decided: ['Hint removed. Revert: put it back. Revert: restore the hint', 'No filter'],
    idea: ['A veto block. Why: ten follow-ups in 74 hours'],
  })
  await filed('issue_2', 'app', 'Second feature')
  await event('issue_2', 2, 'shipped', at(9), {
    attempt: 1,
    idea: ['Show the plan on the card. Why: the owner asked twice'],
  })
  await filed('issue_3', 'app', 'Silent ship')
  await event('issue_3', 2, 'shipped', at(10), { attempt: 1 })
  await filed('issue_4', 'app', 'Long ago', new Date('2026-10-01T00:00:00Z'))
  await event('issue_4', 2, 'shipped', new Date('2026-10-02T00:00:00Z'), { attempt: 1, decided: ['Old. Revert: x'] })
  await filed('issue_5', 'app', 'Regressed')
  await event('issue_5', 2, 'shipped', at(5), { attempt: 1, decided: ['First. Revert: a'] })
  await event('issue_5', 3, 'shipped', at(6), { attempt: 2, decided: ['Second. Revert: b'] })

  await filed('issue_6', 'work-app', 'Work ship')
  await event('issue_6', 2, 'shipped', at(3), { attempt: 1, decided: ['Work choice. Revert: undo'] })

  await filed('issue_7', 'rows', 'Row of its own plan', at(1), { filer: { plan: 'rows:own-row' } })
  await event('issue_7', 2, 'shipped', at(2), { attempt: 1, decided: ['A. Revert: a'] })
  await filed('issue_8', 'rows', 'Row of a work plan', at(1), { filer: { plan: 'work-app:other-row' } })
  await event('issue_8', 2, 'shipped', at(3), { attempt: 1, decided: ['B. Revert: b'] })

  for (let ship = 0; ship < 11; ship += 1) {
    await filed(`issue_${100 + ship}`, 'big', `Big ${ship}`)
    await event(`issue_${100 + ship}`, 2, 'shipped', at(2, ship), {
      attempt: 1,
      decided: Array.from({ length: 20 }, (_, line) => `Choice ${line}. Revert: undo ${line}`),
    })
  }
})
afterAll(() => db.stop())

const read = async (repo = 'app', kind: DecidedModel['kind'] = 'both', days = 30, redact = false, offset = 0) => {
  const model = await readDecided(sql, { now: NOW, repo, days, kind, redact, offset })
  return model ? DecidedModel.parse(model) : null
}
const lines = (model: DecidedModel | null) => (model?.entries ?? []).map((e) => [e.issue, e.kind, e.text])

describe('splitDecided', () => {
  test('splits at the last "Revert:" and drops the full stop that ends the choice', () => {
    expect(splitDecided('Hint removed. Revert: put it back. Revert: restore it')).toEqual({
      choice: 'Hint removed. Revert: put it back',
      revert: 'restore it',
    })
  })

  test('a line without a clause, or with an empty side, stays whole', () => {
    expect(splitDecided('No filter')).toEqual({ choice: null, revert: null })
    expect(splitDecided('Revert: only the clause')).toEqual({ choice: null, revert: null })
    expect(splitDecided('A choice. Revert:')).toEqual({ choice: null, revert: null })
  })
})

describe('readDecided', () => {
  test('lists every stored line, newest ship first and in the order stated, with the plan row of its Issue', async () => {
    const model = await read()
    expect(lines(model)).toEqual([
      ['issue_2', 'idea', 'Show the plan on the card. Why: the owner asked twice'],
      ['issue_5', 'decided', 'Second. Revert: b'],
      ['issue_5', 'decided', 'First. Revert: a'],
      ['issue_1', 'decided', 'Hint removed. Revert: put it back. Revert: restore the hint'],
      ['issue_1', 'decided', 'No filter'],
      ['issue_1', 'idea', 'A veto block. Why: ten follow-ups in 74 hours'],
    ])
    expect(model?.entries[3]).toMatchObject({
      title: 'Scan inbox',
      shippedAt: at(2).toISOString(),
      planRow: 'scan-inbox',
      choice: 'Hint removed. Revert: put it back',
      revert: 'restore the hint',
    })
    expect(model?.entries[4]).toMatchObject({ choice: null, revert: null })
    expect(model?.entries[0]).toMatchObject({ planRow: null, choice: null, revert: null })
    expect(model).toMatchObject({ repo: 'app', days: 30, kind: 'both', total: 6, hidden: 0 })
  })

  test('kind narrows the lines; a ship with no lines and a ship before the window add none', async () => {
    expect(lines(await read('app', 'idea')).map(([issue]) => issue)).toEqual(['issue_2', 'issue_1'])
    expect(lines(await read('app', 'decided')).map(([issue]) => issue)).toEqual([
      'issue_5',
      'issue_5',
      'issue_1',
      'issue_1',
    ])
    expect((await read('app', 'both', 90))?.entries.map((e) => e.issue)).toContain('issue_4')
    expect((await read('app'))?.entries.map((e) => e.issue)).not.toContain('issue_3')
    expect((await read('app'))?.entries.map((e) => e.issue)).not.toContain('issue_4')
  })

  test('the window is the days before now', async () => {
    expect(lines(await read('app', 'both', 1))).toEqual([])
    expect((await read('app', 'both', 30))?.total).toBe(6)
  })

  test('at most 200 entries, with the count of what the cap hid', async () => {
    const model = await read('big')
    expect(model?.entries).toHaveLength(DECIDED_MAX_ENTRIES)
    expect(model).toMatchObject({ total: 220, hidden: 20 })
    expect(model?.entries[0]?.issue).toBe('issue_110')
  })

  test('an offset reaches every line past the cap', async () => {
    const first = await read('big')
    const second = await read('big', 'both', 30, false, DECIDED_MAX_ENTRIES)
    expect(second).toMatchObject({ total: 220, hidden: 0 })
    const keys = [...(first?.entries ?? []), ...(second?.entries ?? [])].map((e) => `${e.issue} ${e.text}`)
    expect(new Set(keys).size).toBe(220)
  })

  test("a ship no filed row names takes the key of its filer's plan, never a work plan's for the read token", async () => {
    expect((await read('rows'))?.entries.map((e) => [e.issue, e.planRow])).toEqual([
      ['issue_8', 'work-app:other-row'],
      ['issue_7', 'own-row'],
    ])
    expect((await read('rows', 'both', 30, true))?.entries.map((e) => e.planRow)).toEqual([null, 'own-row'])
  })

  test('a project of the factory only: an unknown name is null, a work project is null for the read token', async () => {
    expect(await read('nothing')).toBeNull()
    expect(await read('work-app', 'both', 30, true)).toBeNull()
    expect(lines(await read('work-app'))).toEqual([['issue_6', 'decided', 'Work choice. Revert: undo']])
  })

  test('--format plain prints a line per entry and names the cap', async () => {
    const text = decidedPlain(await read('big'))
    const rows = text.split('\n')
    expect(rows).toHaveLength(DECIDED_MAX_ENTRIES + 1)
    expect(rows[0]).toBe('2026-11-02 10:00\tdecided\tissue_110\t-\tChoice 0\tundo 0')
    expect(rows.at(-1)).toBe('(20 more not shown: --offset 200)')
    expect(decidedPlain(await read('app', 'idea'))).toBe(
      '2026-11-09 00:00\tidea\tissue_2\t-\tShow the plan on the card. Why: the owner asked twice\t-\n2026-11-02 00:00\tidea\tissue_1\tscan-inbox\tA veto block. Why: ten follow-ups in 74 hours\t-',
    )
  })
})
