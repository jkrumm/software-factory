import { expect, test } from 'bun:test'
import { duSizer } from '../src/adapters/planning/worktree-sizer.ts'
import type { UnitOfWork } from '../src/app/unit-of-work.ts'
import { heldSlotCwds } from '../src/app/leads-quiesce.ts'
import type { CapacityStore } from '../src/domains/capacity/ports.ts'
import { err, portError } from '../src/kernel/result.ts'

test('du that cannot start, or exits non-zero, or prints no size, is an error value', async () => {
  const kinds = async (du: string, path: string) => {
    const size = await duSizer({ du }).sizeMib(path)
    return size.ok ? 'ok' : size.error.kind
  }
  expect(await kinds('/no/such/du', '/tmp')).toBe('gone')
  expect(await kinds('false', '/tmp')).toBe('unreadable')
  expect(await kinds('true', '/tmp')).toBe('unreadable')
})

test('a slot table that cannot be read is an error value, never "no slots"', async () => {
  const down = portError('gone', 'the database is away')
  const uow: UnitOfWork<{ capacity: Pick<CapacityStore, 'slots'> }> = {
    run: async () => err(down),
    inTransaction: () => false,
  }
  expect(await heldSlotCwds(uow)()).toEqual(err(down))
})
