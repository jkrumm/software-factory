import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * The server's stop as one loop pass sees it. The runner gives every pass the drain signal (`withPassStop`); a pass that
 * sees it stops at its next step, ends its child processes and returns, so a stop does not cut it at the grace. Outside a
 * pass (a route's own call) there is no stop and every function here does nothing.
 */
const stops = new AsyncLocalStorage<AbortSignal | undefined>()

/** A pass ended by the stop: not a failure, and not a pass that ran, so the next boot runs it again. */
export class PassStopped extends Error {
  constructor() {
    super('the server is stopping: the pass ends here')
    this.name = 'PassStopped'
  }
}

export const withPassStop = <T>(signal: AbortSignal | undefined, run: () => T): T => stops.run(signal, run)

/** The signal a child process or a request of this pass ends on. */
export const passStop = (): AbortSignal | undefined => stops.getStore()

export const stopping = (): boolean => stops.getStore()?.aborted === true

/** Between two steps of a pass, and before it records or acts on what a step that the stop may have ended answered. */
export function throwIfStopping(): void {
  if (stopping()) throw new PassStopped()
}

/** Waits for `work`, or throws `PassStopped` at the stop; the work itself is not ended by this. */
export async function unlessStopped<T>(work: Promise<T>): Promise<T> {
  const signal = stops.getStore()
  if (!signal) return work
  let onAbort = () => {}
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(new PassStopped())
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([work, stopped])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** A sleep inside a pass: the stop ends it at once. */
export async function pause(ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await unlessStopped(
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms)
      }),
    )
  } finally {
    clearTimeout(timer)
  }
}
