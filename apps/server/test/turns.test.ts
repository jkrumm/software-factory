import { expect, test } from 'bun:test'
import { noteWrite, sharedRun } from '../src/kernel/fresh-for.ts'
import { LineFull, ReadAbandoned, turns } from '../src/kernel/turns.ts'

/** Work the test ends by hand, with the order in which it began. */
function held() {
  const began: string[] = []
  const ends = new Map<string, () => void>()
  const work = (name: string) => () => {
    began.push(name)
    return new Promise<string>((resolve) => ends.set(name, () => resolve(name)))
  }
  return { began, work, end: (name: string) => ends.get(name)?.() }
}

const caught = (promise: Promise<unknown>) => promise.catch((error: unknown) => error)

test('turns: the rest waits in order, a failure frees its place, a full line sends the next away', async () => {
  const { began, work, end } = held()
  const line = turns({ atOnce: 1, waiting: 2 })
  const failing = caught(line.take(() => Promise.reject(new Error('down'))))
  const second = line.take(work('b'))
  const third = line.take(work('c'))
  expect(await caught(line.take(work('d')))).toBeInstanceOf(LineFull)
  expect(await failing).toMatchObject({ message: 'down' })
  expect(began).toEqual(['b'])
  end('b')
  expect(await second).toBe('b')
  expect(began).toEqual(['b', 'c'])
  end('c')
  expect(await third).toBe('c')
})

test('turns: an aborted wait leaves the line and never starts', async () => {
  const { began, work, end } = held()
  const line = turns({ atOnce: 1 })
  const first = line.take(work('a'))
  const leaver = new AbortController()
  const left = caught(line.take(work('b'), leaver.signal))
  const last = line.take(work('c'))
  leaver.abort(new ReadAbandoned())
  expect(await left).toBeInstanceOf(ReadAbandoned)
  end('a')
  await first
  expect(began).toEqual(['a', 'c'])
  end('c')
  await last
})

test('sharedRun with a line: a repeat joins the run in flight across a write', async () => {
  const { began, work, end } = held()
  const read = sharedRun((key: string) => work(key)(), { line: turns({ atOnce: 1 }) })
  const first = read('a')
  noteWrite()
  const second = read('a')
  end('a')
  expect(await Promise.all([first, second])).toEqual(['a', 'a'])
  expect(began).toEqual(['a'])
})

test('sharedRun: the run stops only when its last caller has left, and the next ask starts anew', async () => {
  const signals: AbortSignal[] = []
  const { began, work, end } = held()
  const read = sharedRun(
    (key: string, signal) => {
      signals.push(signal)
      return work(key)()
    },
    { line: turns({ atOnce: 2 }) },
  )
  const [one, two] = [new AbortController(), new AbortController()]
  const first = caught(read('a', one.signal))
  const second = caught(read('a', two.signal))
  one.abort()
  expect(await first).toBeInstanceOf(ReadAbandoned)
  expect(signals[0]?.aborted).toBe(false)
  two.abort()
  expect(await second).toBeInstanceOf(ReadAbandoned)
  expect(signals[0]?.aborted).toBe(true)
  const third = read('a')
  expect(began).toEqual(['a', 'a'])
  end('a')
  expect(await third).toBe('a')
})
