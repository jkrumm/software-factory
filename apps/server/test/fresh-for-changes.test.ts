import { expect, test } from 'bun:test'
import { noteChange, sharedRun } from '../src/kernel/fresh-for.ts'

test('a kept answer from before the newest change a caller heard of is not served to it', async () => {
  let runs = 0
  const read = sharedRun(async (_key: string) => (runs += 1), { keepMs: 60_000 })
  expect(await read('a')).toBe(1)
  expect(await read('a')).toBe(1)
  // a time far ahead of the clock is not believed
  noteChange(Date.now() + 3_600_000)
  expect(await read('a')).toBe(1)
  const change = Date.now()
  noteChange(change)
  expect(await read('a')).toBe(2)
  // the same change named again costs nothing
  noteChange(change)
  expect(await read('a')).toBe(2)
})
