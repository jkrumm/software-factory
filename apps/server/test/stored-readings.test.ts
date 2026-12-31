import { expect, test } from 'bun:test'
import { noteWrite } from '../src/kernel/fresh-for.ts'
import { type ReadingSpec, storedReadings } from '../src/kernel/stored-readings.ts'

const MINUTE = 60_000

/** One process over a store that outlives it, at a clock the test moves. */
function world(files = new Map<string, string>()) {
  const clock = { at: 0 }
  const readings = storedReadings({
    store: {
      load: async (name) => files.get(name) ?? null,
      save: async (name, text) => void files.set(name, text),
    },
    now: () => clock.at,
  })
  const source = { value: 1, runs: 0 }
  const spec = (more: Partial<ReadingSpec<number>> = {}): ReadingSpec<number> => ({
    name: 'sum',
    everyMs: MINUTE,
    keys: ['all'],
    parse: (value) => {
      if (typeof value !== 'number') throw new Error('an older shape')
      return value
    },
    read: async () => {
      source.runs += 1
      return source.value
    },
    ...more,
  })
  return { files, clock, readings, source, spec }
}

/** The reads behind an answer and the save settle in microtasks. */
const settled = () => Bun.sleep(0)

test('the first ask after a restart is answered from the store, and a due one is renewed behind it', async () => {
  const before = world()
  expect(await before.readings.reading(before.spec())('all')).toBe(1)
  await settled()

  const after = world(before.files)
  after.clock.at = 10 * MINUTE
  after.source.value = 2
  const read = after.readings.reading(after.spec())
  expect(await read('all')).toBe(1)
  await settled()
  expect(await read('all')).toBe(2)
  expect(after.source.runs).toBe(1)
})

test('an answer older than an hour is not served', async () => {
  const { readings, spec, source, clock } = world()
  const read = readings.reading(spec())
  await read('all')
  source.value = 2
  clock.at = 61 * MINUTE
  expect(await read('all')).toBe(2)
})

test('the loop renews what was asked once it is due, and reads nothing nobody asked', async () => {
  const { readings, spec, source, clock } = world()
  const read = readings.reading(spec())
  await readings.renewDue()
  expect(source.runs).toBe(0)
  await read('all')
  source.value = 2
  clock.at = 2 * MINUTE
  await readings.renewDue()
  expect(await read('all')).toBe(2)
  expect(source.runs).toBe(2)
})

test('a key that is not kept is read as it is asked', async () => {
  const { readings, spec, source } = world()
  const read = readings.reading(spec())
  await read('other')
  await read('other')
  expect(source.runs).toBe(2)
})

test('after a write of a person, a reading that says so reads anew', async () => {
  const { readings, spec, source } = world()
  const read = readings.reading(spec({ freshAfterWrite: true }))
  await read('all')
  source.value = 2
  noteWrite()
  expect(await read('all')).toBe(2)
})

test('one that answers behind a write serves the kept answer of the key at once, the next ask the new one', async () => {
  const { readings, spec, source } = world()
  const read = readings.reading(spec({ freshAfterWrite: true, behindAfterWrite: true }))
  await read('all')
  source.value = 2
  noteWrite()
  expect(await read('all')).toBe(1)
  await settled()
  expect(await read('all')).toBe(2)
  expect(source.runs).toBe(2)
})

test('a kept answer made under another stamp is never served, not after a restart either', async () => {
  const before = world()
  let stamp = 'one plan'
  const marked = { stamp: async () => stamp }
  const read = before.readings.reading(before.spec(marked))
  expect(await read('all')).toBe(1)
  before.source.value = 2
  expect(await read('all')).toBe(1)
  stamp = 'two plans'
  expect(await read('all')).toBe(2)

  stamp = 'three plans'
  const after = world(before.files)
  after.source.value = 3
  expect(await after.readings.reading(after.spec(marked))('all')).toBe(3)
})

test('a value the reading does not keep leaves the kept one, and a stored one of an older shape is read anew', async () => {
  const first = world()
  const read = first.readings.reading(first.spec({ keeps: (value) => value > 0 }))
  await read('all')
  first.source.value = 0
  first.clock.at = 2 * MINUTE
  expect(await read('all')).toBe(1)
  await settled()
  expect(await read('all')).toBe(1)

  const older = world(new Map([['sum', JSON.stringify([['all', { value: 'words', at: 0 }]])]]))
  expect(await older.readings.reading(older.spec())('all')).toBe(1)
})

test('a source that is away is asked once per turn, and its answer is served meanwhile', async () => {
  const { readings, spec, source, clock } = world()
  const read = readings.reading(spec({ keeps: (value) => value > 0 }))
  source.value = 0
  expect(await read('all')).toBe(0)
  await readings.renewDue()
  expect(await read('all')).toBe(0)
  expect(source.runs).toBe(1)
  clock.at = 2 * MINUTE
  await readings.renewDue()
  expect(source.runs).toBe(2)
})

test('a read that throws is not tried again by the loop before it is due', async () => {
  const { readings, spec, source } = world()
  const read = readings.reading(
    spec({
      read: () => {
        source.runs += 1
        return Promise.reject(new Error('away'))
      },
    }),
  )
  await expect(read('all')).rejects.toThrow('away')
  await readings.renewDue()
  expect(source.runs).toBe(1)
})

test('with one answer for the last key asked, another key is served the old one once while its own is read', async () => {
  const { readings, spec } = world()
  const read = readings.reading(spec({ keys: undefined, read: async (key) => key.length }))
  expect(await read('a')).toBe(1)
  expect(await read('abc')).toBe(1)
  await settled()
  expect(await read('abc')).toBe(3)
})

test('a key the kept answer does not serve waits for its own', async () => {
  const { readings, spec } = world()
  const read = readings.reading(
    spec({ keys: undefined, serves: (kept, asked) => kept.startsWith(asked), read: async (key) => key.length }),
  )
  expect(await read('abc')).toBe(3)
  expect(await read('ab')).toBe(3)
  await settled()
  expect(await read('abcd')).toBe(4)
})
