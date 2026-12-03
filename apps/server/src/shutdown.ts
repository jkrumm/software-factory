import type { Lifecycle } from 'basalt-server/lifecycle'

/** How long a drain may take before the process exits 1; the loops' own grace (10 s) is inside it. */
export const DRAIN_DEADLINE_MS = 30_000

/** How long the requests in flight get to answer in all, once the stop has begun. */
export const REQUEST_GRACE_MS = 5_000

/** How long of that the listener still accepts, so a probe reads the 503; `drainListener` waits the rest. */
export const OPEN_GRACE_MS = 1_000

/** A step is named in a line from this long on. */
const SLOW_STEP_MS = 500

const seconds = (ms: number) => (ms / 1000).toFixed(1)

export interface DrainStep {
  /** named in the lifecycle's lines: where the stop was when it failed or ran out of time */
  name: string
  run(): unknown
  /** the step fails when it has not ended by then, and the stop goes on; absent, only the deadline ends it */
  timeoutMs?: number
  /** runs after every ordinary step, also on a failed boot: the telemetry's flush */
  last?: boolean
}

export interface DrainOptions {
  log?: (line: string) => void
  /** a monotonic clock in milliseconds */
  now?: () => number
}

/**
 * Registers the drain's steps on the lifecycle, which runs them in order, once, bounds a step by its `timeoutMs`, goes on
 * past one that throws and exits 1 if one did. What the package does not give: a line naming a step that took a while,
 * where a restart's stop seconds go (docs/operations.md, `scripts/deploy.sh`).
 */
export function onDrainSteps(
  lifecycle: Pick<Lifecycle, 'onDrain'>,
  steps: readonly DrainStep[],
  options: DrainOptions = {},
): void {
  const log = options.log ?? ((line: string) => console.log(line))
  const now = options.now ?? (() => performance.now())
  for (const step of steps)
    lifecycle.onDrain(
      step.name,
      async () => {
        const began = now()
        try {
          await step.run()
        } finally {
          const took = now() - began
          if (took >= SLOW_STEP_MS) log(`drain: step "${step.name}" took ${seconds(took)}s`)
        }
      },
      { timeoutMs: step.timeoutMs, last: step.last },
    )
}
