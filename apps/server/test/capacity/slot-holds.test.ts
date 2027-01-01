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

const deps = () => ({ ...world.deps, slots: 2, cores: 12, loadCeiling: 36 })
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

test('a renewal of a live holder decides nothing: no step is sized, and a holder that stopped renewing goes', async () => {
  await ask('a', 'lint')
  await ask('b', 'unit')
  world.clock.set(after(20))
  await ask('a', 'lint', true)
  await ask('waiter', 'e2e')
  const used: string[] = []
  const uow: typeof world.deps.uow = {
    ...world.deps.uow,
    run: (work) =>
      world.deps.uow.run((ports) =>
        work({
          ...ports,
          capacity: new Proxy(ports.capacity, {
            get: (target, prop) => {
              used.push(String(prop))
              return Reflect.get(target, prop)
            },
          }),
        }),
      ),
  }
  // b's lease has ended by now, a's has not
  world.clock.set(after(32))
  const renewed = value(await touchSlot({ ...deps(), uow }, { id: 'a', name: 'lint', rssMib: 300, holding: true }))
  expect(renewed).toMatchObject({ granted: true, slot: 1, host: 'mini', why: null })
  expect(used).toEqual(['lock', 'slots', 'saveSlots'])
  const rows = await world.db.sql`SELECT id, rss_mib, leased_until FROM factory.capacity_slots ORDER BY id`
  expect(rows.map((r: { id: string }) => r.id)).toEqual(['a', 'waiter'])
  expect(rows[0]).toMatchObject({ rss_mib: 300, leased_until: new Date(after(32).getTime() + SLOT_LEASE_MS) })
  expect((await holdsSince(AT)).map((h) => [h.name, h.releasedAt])).toEqual([
    ['lint', null],
    ['unit', new Date(AT.getTime() + SLOT_LEASE_MS)],
  ])
})

test('a call writes the rows it changed and leaves the others as they are', async () => {
  const row = async (id: string) =>
    (await world.db.sql`SELECT xmin::text AS x, seen_at, leased_until FROM factory.capacity_slots WHERE id = ${id}`)[0]
  await ask('a', 'lint')
  await ask('b', 'unit')
  await ask('c', 'e2e')
  const [a, c] = [await row('a'), await row('c')]
  world.clock.set(after(5))
  await ask('c', 'e2e')
  // the waiter's own time moved (a waiter not seen for 15 s is dropped); the holder's row was not written
  expect(await row('c')).toMatchObject({ seen_at: after(5) })
  expect((await row('c'))?.x).not.toBe(c?.x)
  expect(await row('a')).toEqual(a)
  world.clock.set(after(20))
  await ask('a', 'lint', true)
  expect(await row('a')).toMatchObject({ leased_until: new Date(after(20).getTime() + SLOT_LEASE_MS) })
})

test('a holder whose command stands on a slot call takes no place, as stored, until that call ends', async () => {
  const under = (id: string, name: string, holder: string) =>
    touchSlot(deps(), { id, name, cwd: '/src/p/.claude/worktrees/factory-1-1', under: holder }).then(value)
  await ask('x', 'p-apple')
  await ask('outer', 'view-tests')
  expect((await ask('check', 'e2e')).granted).toBe(false)
  expect((await under('inner', 'p-view-tests-apple', 'outer')).granted).toBe(false)
  expect((await ask('check', 'e2e')).granted).toBe(true)
  value(await giveSlotBack(world.deps, 'inner'))
  expect(await ask('outer', 'view-tests', true)).toMatchObject({ granted: true, slot: 2 })
  expect((await ask('late', 'lint')).granted).toBe(false)
})
