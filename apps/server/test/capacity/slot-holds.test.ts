import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { giveSlotBack, touchSlot } from '../../src/app/capacity-slots.ts'
import { SLOT_LEASE_MS, slotHoldLines } from '../../src/domains/capacity/slots.ts'
import { startWorld, value, type World } from '../planning/support.ts'

/** The ledger of holds (`factory.slot_holds`), written through the calls `factory slot run` makes. */
const AT = new Date('2026-11-14T12:00:00Z')
const after = (seconds: number) => new Date(AT.getTime() + seconds * 1000)

let world: World
beforeAll(async () => {
  world = await startWorld()
})
afterAll(() => world.stop())
beforeEach(async () => {
  await world.reset()
  await world.db.sql`DELETE FROM factory.slot_holds`
  world.clock.set(AT)
})

const deps = () => ({ ...world.deps, slots: 2, slotsMax: 2, slotExtraLoad: 12, cores: 12, loadCeiling: 36 })
const holdsSince = async (since: Date) =>
  value(
    await world.deps.uow.run(async ({ capacity }) => ({ ok: true as const, value: await capacity.slotHolds(since) })),
  )
const ask = async (id: string, name: string, holding?: boolean) =>
  value(await touchSlot(deps(), { id, name, cwd: '/src/p/.claude/worktrees/factory-1-1', holding }))

test('a grant is one row: renewals move its lease, the release call closes it, a waiter has none', async () => {
  expect((await ask('a', 'lint')).granted).toBe(true)
  expect((await ask('b', 'unit')).granted).toBe(true)
  expect((await ask('c', 'e2e')).granted).toBe(false)
  world.clock.set(after(20))
  await ask('a', 'lint', true)
  await ask('b', 'unit', true)
  world.clock.set(after(25))
  value(await giveSlotBack(world.deps, 'a'))

  const holds = await holdsSince(AT)
  expect(holds.map((h) => [h.name, h.grantedAt, h.releasedAt])).toEqual([
    ['lint', AT, after(25)],
    ['unit', AT, null],
  ])
  expect(holds[1]?.leasedUntil).toEqual(new Date(after(20).getTime() + SLOT_LEASE_MS))
  // a hold that ended before the window is left out
  expect((await holdsSince(after(26))).map((h) => h.name)).toEqual(['unit'])
})

test('a holder that stops renewing is closed at the end of its lease, and one that takes its slot back is a second hold', async () => {
  await ask('a', 'lint')
  await ask('b', 'unit')
  // both lapse; b's command still runs and takes a slot back two minutes later
  world.clock.set(after(120))
  await ask('b', 'unit', true)

  const lease = new Date(AT.getTime() + SLOT_LEASE_MS)
  const holds = await holdsSince(AT)
  expect(holds.map((h) => [h.name, h.grantedAt, h.releasedAt])).toEqual([
    ['lint', AT, lease],
    ['unit', AT, lease],
    ['unit', after(120), null],
  ])
  expect(slotHoldLines(holds, AT, after(121))).toEqual([
    'Test slot holds from 2026-11-14T12:00:00.000Z to 2026-11-14T12:02:01.000Z (grant-release, UTC): 3',
    'held "lint" in factory-1-1 at 12:00:00-12:00:30 (lease ended)',
    'held "unit" in factory-1-1 at 12:00:00-12:00:30 (lease ended), 12:02:00-still held',
  ])
})
