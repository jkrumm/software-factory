/** Nobody waits for this read any more: every caller that asked for it has left. */
export class ReadAbandoned extends Error {
  constructor() {
    super('every caller of this read has left')
    this.name = 'ReadAbandoned'
  }
}

/** The line is full: the caller is told to come back, nothing was started for it. */
export class LineFull extends Error {
  constructor(readonly waiting: number) {
    super(`${waiting} reads wait already`)
    this.name = 'LineFull'
  }
}

export interface Turns {
  /**
   * Runs `work` once a place is free, first come first served. An aborted `signal` takes it out of the line and rejects
   * with the signal's reason; work that has begun is the caller's own to stop. A full line rejects with `LineFull`.
   */
  take<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T>
}

/** At most `atOnce` pieces of work at a time and at most `waiting` behind them. */
export function turns(options: { atOnce: number; waiting?: number }): Turns {
  const { atOnce, waiting = Number.POSITIVE_INFINITY } = options
  const line = new Set<() => void>()
  let busy = 0
  const start = async <T>(work: () => Promise<T>): Promise<T> => {
    busy += 1
    try {
      return await work()
    } finally {
      busy -= 1
      const [first] = line
      first?.()
    }
  }
  return {
    take<T>(work: () => Promise<T>, signal?: AbortSignal) {
      if (signal?.aborted) return Promise.reject<T>(signal.reason)
      if (busy < atOnce) return start(work)
      if (line.size >= waiting) return Promise.reject<T>(new LineFull(line.size))
      return new Promise<T>((resolve, reject) => {
        const leave = () => {
          line.delete(begin)
          reject(signal?.reason)
        }
        const begin = () => {
          line.delete(begin)
          signal?.removeEventListener('abort', leave)
          start(work).then(resolve, reject)
        }
        line.add(begin)
        signal?.addEventListener('abort', leave, { once: true })
      })
    },
  }
}

/** Computed reads that run at once, and how many may wait behind them before a caller is sent away (this plan's start values, 2026-12-25). */
const READS_AT_ONCE = 4
const READS_WAITING = 32

/** The one line the API's heaviest reads share (`createApp`): the planning context, test failures, a project's plan, an Issue. */
export const readLine = (): Turns => turns({ atOnce: READS_AT_ONCE, waiting: READS_WAITING })
