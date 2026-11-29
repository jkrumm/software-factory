import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * What one loop pass spent inside open agw calls, which its hang limit does not count: a judgment takes as long as it takes,
 * and the adapter's idle watchdog ends a silent one. Held in memory, so it covers every call a pass makes, one that no
 * table records too.
 */
export interface PassTime {
  now(): number
  /** calls open now; overlapping ones are counted once */
  open: number
  openedAt: number
  closedMs: number
}

const passes = new AsyncLocalStorage<PassTime>()

export const passTime = (now: () => number): PassTime => ({ now, open: 0, openedAt: 0, closedMs: 0 })

export const withPassTime = <T>(time: PassTime, run: () => T): T => passes.run(time, run)

export const agwMs = (time: PassTime): number => time.closedMs + (time.open > 0 ? time.now() - time.openedAt : 0)

/** An agw call, counted against the pass it is made in; outside a pass it only runs. */
export async function duringAgwCall<T>(run: () => Promise<T>): Promise<T> {
  const time = passes.getStore()
  if (!time) return run()
  if (time.open++ === 0) time.openedAt = time.now()
  try {
    return await run()
  } finally {
    if (--time.open === 0) time.closedMs += time.now() - time.openedAt
  }
}
