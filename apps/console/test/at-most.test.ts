import { expect, test } from 'bun:test'
import type { Scheduler } from 'basalt-ui'
import { atMost } from '../src/lib/at-most.ts'

/** The clock, moved by hand. */
function fakeClock() {
  let now = 0
  let next = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  const scheduler: Scheduler = {
    set(run, ms) {
      timers.set(++next, { at: now + ms, run })
      return next
    },
    clear: (handle) => void timers.delete(handle as number),
    now: () => now,
  }
  const advance = (ms: number) => {
    now += ms
    for (const [id, timer] of Array.from(timers)) {
      if (timer.at > now) continue
      timers.delete(id)
      timer.run()
    }
  }
  return { scheduler, advance }
}

test('the first call runs at once', () => {
  const clock = fakeClock()
  let runs = 0
  const once = atMost(() => (runs += 1), 60_000, clock.scheduler)
  once.call()
  expect(runs).toBe(1)
})

test('calls within the window make one more run at its end, and no more', () => {
  const clock = fakeClock()
  let runs = 0
  const once = atMost(() => (runs += 1), 60_000, clock.scheduler)
  once.call()
  clock.advance(5_000)
  once.call()
  clock.advance(5_000)
  once.call()
  expect(runs).toBe(1)
  clock.advance(49_999)
  expect(runs).toBe(1)
  clock.advance(1)
  expect(runs).toBe(2)
  clock.advance(60_000)
  expect(runs).toBe(2)
})

test('a call after the window runs at once', () => {
  const clock = fakeClock()
  let runs = 0
  const once = atMost(() => (runs += 1), 60_000, clock.scheduler)
  once.call()
  clock.advance(60_000)
  once.call()
  expect(runs).toBe(2)
})

test('stop clears the pending run', () => {
  const clock = fakeClock()
  let runs = 0
  const once = atMost(() => (runs += 1), 60_000, clock.scheduler)
  once.call()
  once.call()
  once.stop()
  clock.advance(120_000)
  expect(runs).toBe(1)
})
