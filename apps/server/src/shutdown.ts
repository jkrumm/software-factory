import { drainListener, type Lifecycle, type Listener } from 'basalt-server/lifecycle'

/** How long a drain may take before the process exits 1; the loops' own grace (10 s) is inside it. */
export const DRAIN_DEADLINE_MS = 30_000

/** How long the requests in flight get to answer in all, once the stop has begun. */
export const REQUEST_GRACE_MS = 5_000

/** How long of that the listener still accepts, so a probe reads the 503. */
const OPEN_GRACE_MS = 1_000

/** A step is named in a line from this long on. */
const SLOW_STEP_MS = 500

const seconds = (ms: number) => (ms / 1000).toFixed(1)

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** What of `Bun.serve`'s server a stop uses. */
export type ClosableServer = Listener

/**
 * `basalt-server`'s listener drain with a bound, then every connection closed. Its own wait for the requests in flight has
 * no end (a ship call waits minutes for git and agw), and an idle kept-alive socket would hold the server open.
 */
export async function closeListener(server: ClosableServer, graceMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, graceMs)
  })
  try {
    await Promise.race([drainListener(server, Math.min(OPEN_GRACE_MS, graceMs)), bound])
  } finally {
    clearTimeout(timer)
  }
  await server.stop(true)
}

export interface DrainStep {
  /** named in the lifecycle's lines: where the stop was when it failed or ran out of time */
  name: string
  run(): unknown
  /** the step fails when it has not ended by then, and the stop goes on; absent, only the deadline ends it */
  boundMs?: number
}

export interface DrainOptions {
  /**
   * True once the stop is the server's own restart (the watchdog): a step that fails is then only a line, so the process
   * still ends 0, which is what the heartbeat excuses.
   */
  forgiving?: () => boolean
  log?: (line: string) => void
  /** a monotonic clock in milliseconds */
  now?: () => number
}

/** The step's run, given up at its bound. */
async function runStep(step: DrainStep): Promise<void> {
  const { boundMs } = step
  if (boundMs === undefined) return void (await step.run())
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`did not end within ${seconds(boundMs)}s`)), boundMs)
  })
  try {
    await Promise.race([step.run(), late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Registers the drain's steps in their order, each with its bound and, when it took a while, a line saying so: where a
 * restart's stop seconds go. The lifecycle runs them once, goes on past a step that throws, and exits 1 if one did.
 */
export function onDrainSteps(
  lifecycle: Pick<Lifecycle, 'onDrain'>,
  steps: readonly DrainStep[],
  options: DrainOptions = {},
): void {
  const log = options.log ?? ((line: string) => console.log(line))
  const now = options.now ?? (() => performance.now())
  for (const step of steps)
    lifecycle.onDrain(step.name, async () => {
      const began = now()
      try {
        await runStep(step)
      } catch (error) {
        if (!options.forgiving?.()) throw error
        log(`drain: step "${step.name}" failed: ${message(error)}`)
      } finally {
        const took = now() - began
        if (took >= SLOW_STEP_MS) log(`drain: step "${step.name}" took ${seconds(took)}s`)
      }
    })
}
