// scans: apps/server/migrations
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { ISSUE_OUTCOMES, ISSUE_STATES } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { ACTORS } from '../../src/kernel/events.ts'
import { WAIT_REASONS } from '../../src/domains/work/issue.ts'

/**
 * The contract holds every closed vocabulary and every write parses with it, so a second copy as a database CHECK list
 * protects nothing a test cannot, and costs a migration for each new word. Two tables keep their lists: the guarded row
 * and its log, where a wrong word must not enter by any path. This test reads what is live in `pg_constraint`.
 */
const LISTED = {
  issues: { state: [...ISSUE_STATES], outcome: [...ISSUE_OUTCOMES], wait_reason: [...WAIT_REASONS] },
  issue_events: { actor: [...ACTORS], result: ['applied', 'refused', 'ignored'] },
} as const satisfies Record<string, Record<string, string[]>>

/** A CHECK that pairs a word list with another column ("a filed signal has an Issue"): a pairing, not a vocabulary. */
const PAIRINGS = new Set(['intake_signals.intake_signals_check'])

/** The later branches are the open shapes beside a list: a planning commit's actor, `plan:<commit>`, and a chat's, `thread:<n>`. */
const ENUM_CHECK =
  /^CHECK \(\(\(?(\w+) = ANY \(ARRAY\[(.+)\]\)\)(?:(?: OR \(actor ~ '\^(?:plan|thread):[^']+'::text\))+\))?\)$/

let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
})

afterAll(async () => {
  await db.stop()
})

test('only the Issue tables keep a word list as a CHECK, and those lists are the contract vocabularies', async () => {
  const checks: { tbl: string; conname: string; def: string }[] = await db.sql`
    SELECT c.conrelid::regclass::text AS tbl, c.conname, pg_get_constraintdef(c.oid) AS def
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = 'factory' AND c.contype = 'c' ORDER BY 1, 2`
  const found: Record<string, Record<string, string[]>> = {}
  const strays: string[] = []
  for (const { tbl, conname, def } of checks) {
    const table = tbl.replace(/^factory\./, '')
    const list = ENUM_CHECK.exec(def)
    if (!list) {
      if (def.includes('ANY (ARRAY[') && !PAIRINGS.has(`${table}.${conname}`))
        strays.push(`${table}.${conname}: ${def}`)
      continue
    }
    const words = [...(list[2] as string).matchAll(/'([^']*)'::text/g)].map((match) => match[1] as string)
    ;(found[table] ??= {})[list[1] as string] = words
  }
  expect(strays).toEqual([])
  expect(found).toEqual(LISTED as unknown as Record<string, Record<string, string[]>>)
})
