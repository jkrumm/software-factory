import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * What of one loop pass its hang limit counts. Not the time inside a call that waits on a model, a person or another
 * machine and has a hang guard of its own (agw, the MacBook), and nothing before the last item a batch finished. Held in
 * memory, so it covers every such call, one that no table records too.
 */
export interface PassTime {
  now(): number
  /** the pass's start, or the last finished item of its batch */
  from: number
  /** uncounted calls open now; overlapping ones are counted once */
  open: number
  openedAt: number
  closedMs: number
}

const passes = new AsyncLocalStorage<PassTime>()

export const passTime = (now: () => number): PassTime => ({ now, from: now(), open: 0, openedAt: 0, closedMs: 0 })

export const withPassTime = <T>(time: PassTime, run: () => T): T => passes.run(time, run)

/** The time the limit is held against. */
export const countedMs = (time: PassTime): number =>
  time.now() - time.from - time.closedMs - (time.open > 0 ? time.now() - time.openedAt : 0)

/** A call the limit does not count; outside a pass it only runs. */
export async function uncounted<T>(run: () => Promise<T>): Promise<T> {
  const time = passes.getStore()
  if (!time) return run()
  if (time.open++ === 0) time.openedAt = time.now()
  try {
    return await run()
  } finally {
    if (--time.open === 0) time.closedMs += time.now() - time.openedAt
  }
}

/** A pass that works through a batch of any size says an item is done: the limit is for one item, not for the batch. */
export function passMoved(): void {
  const time = passes.getStore()
  if (!time) return
  time.from = time.openedAt = time.now()
  time.closedMs = 0
}
