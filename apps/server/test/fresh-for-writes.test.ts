import { expect, test } from 'bun:test'
import { noteChange, noteWrite, sharedRun } from '../src/kernel/fresh-for.ts'

test('afterWritesOnly: a heard change keeps the answer, a write of a person drops it', async () => {
  let runs = 0
  const read = sharedRun(async (_key: string) => (runs += 1), { keepMs: 60_000, afterWritesOnly: true })
  expect(await read('a')).toBe(1)
  noteChange(Date.now() + 1)
  expect(await read('a')).toBe(1)
  noteWrite()
  expect(await read('a')).toBe(2)
})
