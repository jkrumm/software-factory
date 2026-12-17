import { expect, test } from 'bun:test'
import { freshFor, noteWrite, sharedRun } from '../src/kernel/fresh-for.ts'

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

test('sharedRun with staleMs: an answer past its keep is served at once while one background run replaces it', async () => {
  let clock = 0
  let runs = 0
  const releases: Array<() => void> = []
  const read = sharedRun(
    (key: string) =>
      new Promise<string>((resolve) => {
        runs += 1
        const n = runs
        releases.push(() => resolve(`${key}:${n}`))
      }),
    { keepMs: 1_000, staleMs: 5_000, now: () => clock },
  )
  const first = read('a')
  releases[0]?.()
  expect(await first).toBe('a:1')
  clock = 2_000
  // past the keep, inside the stale window: the old answer now, one refresh started, a second poll starts none
  expect(await read('a')).toBe('a:1')
  expect(await read('a')).toBe('a:1')
  expect(runs).toBe(2)
  releases[1]?.()
  await Promise.resolve()
  await Promise.resolve()
  expect(await read('a')).toBe('a:2')
  // past the stale window the caller waits for the run
  clock = 10_000
  const late = read('a')
  expect(runs).toBe(3)
  releases[2]?.()
  expect(await late).toBe('a:3')
})

test('sharedRun with staleMs: a failed background refresh keeps the old answer and the next poll tries again; a write ends it', async () => {
  let clock = 0
  let runs = 0
  const read = sharedRun(
    async (key: string) => {
      runs += 1
      if (runs === 2) throw new Error('down')
      return `${key}:${runs}`
    },
    { keepMs: 1_000, staleMs: 5_000, now: () => clock },
  )
  expect(await read('a')).toBe('a:1')
  clock = 2_000
  expect(await read('a')).toBe('a:1')
  await Promise.resolve()
  await Promise.resolve()
  expect(await read('a')).toBe('a:1')
  await Promise.resolve()
  await Promise.resolve()
  expect(runs).toBe(3)
  expect(await read('a')).toBe('a:3')
  clock = 4_000
  noteWrite()
  expect(await read('a')).toBe('a:4')
})

test('sharedRun: a write answered (noteWrite) ends a kept answer and a run in flight: neither is served or kept after it', async () => {
  let runs = 0
  const releases: Array<() => void> = []
  const read = sharedRun(
    (key: string) =>
      new Promise<string>((resolve) => {
        runs += 1
        const n = runs
        releases.push(() => resolve(`${key}:${n}`))
      }),
    { keepMs: 60_000, now: () => 0 },
  )
  const kept = read('a')
  releases[0]?.()
  expect(await kept).toBe('a:1')
  expect(await read('a')).toBe('a:1')
  expect(runs).toBe(1)
  noteWrite()
  const afterWrite = read('a')
  expect(runs).toBe(2)
  releases[1]?.()
  expect(await afterWrite).toBe('a:2')
  // a run in flight at the write is not joined after it, and when it lands it does not overwrite the newer answer
  const inFlight = read('b')
  noteWrite()
  const joined = read('b')
  expect(runs).toBe(4)
  releases[3]?.()
  expect(await joined).toBe('b:4')
  releases[2]?.()
  expect(await inFlight).toBe('b:3')
  expect(await read('b')).toBe('b:4')
  expect(runs).toBe(4)
})
