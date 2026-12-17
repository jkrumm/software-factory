import { expect, test } from 'bun:test'
import { freshFor, sharedRun } from '../src/kernel/fresh-for.ts'

test('freshFor: concurrent callers share one run, an answer is reused until it is stale', async () => {
  let clock = 0
  let runs = 0
  const read = freshFor(
    1_000,
    async () => {
      runs += 1
      return runs
    },
    () => clock,
  )
  expect(await Promise.all([read(), read(), read()])).toEqual([1, 1, 1])
  clock = 999
  expect(await read()).toBe(1)
  clock = 1_000
  expect(await read()).toBe(2)
  expect(runs).toBe(2)
})

test('freshFor: a rejected run is not kept, the next call reads again', async () => {
  let runs = 0
  const read = freshFor(60_000, async () => {
    runs += 1
    if (runs === 1) throw new Error('down')
    return runs
  })
  const failed = await read().catch((error: unknown) => error)
  expect(failed).toBeInstanceOf(Error)
  expect(await read()).toBe(2)
  expect(await read()).toBe(2)
  expect(runs).toBe(2)
})

test('sharedRun: callers of one key share the run in flight, another key and a later call read again', async () => {
  const releases: Array<() => void> = []
  const started: string[] = []
  const read = sharedRun(
    (key: string) =>
      new Promise<string>((resolve) => {
        started.push(key)
        releases.push(() => resolve(`${key}:${started.length}`))
      }),
  )
  const first = [read('a'), read('a')]
  const other = read('b')
  expect(started).toEqual(['a', 'b'])
  for (const release of releases) release()
  expect(await Promise.all(first)).toEqual(['a:2', 'a:2'])
  expect(await other).toBe('b:2')
  const later = read('a')
  expect(started).toEqual(['a', 'b', 'a'])
  releases[2]?.()
  expect(await later).toBe('a:3')
})

test('sharedRun: a rejected run rejects its waiters and the next call starts again', async () => {
  let runs = 0
  const read = sharedRun(async (_key: string) => {
    runs += 1
    if (runs === 1) throw new Error('down')
    return runs
  })
  const waiters = await Promise.allSettled([read('a'), read('a')])
  expect(waiters.map((w) => w.status)).toEqual(['rejected', 'rejected'])
  expect(await read('a')).toBe(2)
  expect(runs).toBe(2)
})

test('sharedRun with keepMs: a finished answer serves the polls for that long per key, a rejected one is not kept', async () => {
  let clock = 0
  let runs = 0
  let badCalls = 0
  const read = sharedRun(
    async (key: string) => {
      runs += 1
      if (key === 'bad' && (badCalls += 1) === 1) throw new Error('down')
      return `${key}:${runs}`
    },
    { keepMs: 1_000, now: () => clock },
  )
  expect(await read('a')).toBe('a:1')
  clock = 999
  expect(await read('a')).toBe('a:1')
  expect(await read('b')).toBe('b:2')
  clock = 1_000
  expect(await read('a')).toBe('a:3')
  expect(runs).toBe(3)
  expect(await read('bad').catch((error: unknown) => error)).toBeInstanceOf(Error)
  expect(await read('bad')).toBe('bad:5')
  expect(await read('bad')).toBe('bad:5')
})
