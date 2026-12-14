import { afterAll, beforeAll, expect, test } from 'bun:test'
import { postgresTeamStore } from '../../src/adapters/postgres/team-store.ts'
import { openReferrals, PLANNING } from '../../src/domains/team/record.ts'
import type { Key } from '../../src/kernel/keys.ts'
import { needsModel, readNeeds } from '../../src/read/needs.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

let db: Awaited<ReturnType<typeof startMigratedCluster>>

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

test("an open referral to planning is a line of the owner's next until planning takes it", async () => {
  const at = new Date('2026-12-14T08:00:00Z')
  const later = new Date('2026-12-14T09:00:00Z')
  const store = postgresTeamStore(db.sql)
  const referred = {
    member: 'queue-manager',
    at,
    kind: 'referred' as const,
    payload: { to: PLANNING, about: 'argo', ask: 'plan rows', by: '2026-12-16T23:59:59.999Z' },
  }
  await store.append({ ...referred, key: 'referral:1' as Key })
  await store.append({ ...referred, key: 'referral:2' as Key, payload: { ...referred.payload, about: 'shutterflow' } })
  await store.append({
    key: 'taken:referral:1' as Key,
    member: PLANNING,
    at: later,
    kind: 'taken',
    payload: { referral: 'referral:1' as Key },
  })

  await store.append({ ...referred, key: 'referral:3' as Key, payload: { ...referred.payload, about: 'fpp' } })
  await store.append({
    key: 'declined:referral:3' as Key,
    member: PLANNING,
    at: later,
    kind: 'declined',
    payload: { referral: 'referral:3' as Key, reason: 'later' },
  })
  // an answer of anyone but the receiver closes nothing
  await store.append({
    key: 'taken:referral:2' as Key,
    member: 'basalt-maintainer',
    at: later,
    kind: 'taken',
    payload: { referral: 'referral:2' as Key },
  })

  const { next } = needsModel(await readNeeds(db.sql, later), { redact: false })
  // the read's SQL and the record's fold hold one rule of what is open
  expect(next.map((line) => line.ref)).toEqual(
    openReferrals(await store.events(), later, PLANNING).map((referral) => referral.key),
  )
  expect(next.map((line) => [line.ref, line.words])).toEqual([
    ['referral:2', 'queue-manager asks planning: plan rows (shutterflow), by 16 Dec'],
  ])
})
