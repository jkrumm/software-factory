import type { Scheduler } from 'basalt-ui'

/**
 * Runs `run` at most once per `ms`. The first call runs at once; a call within `ms` of a run makes one more run at the end
 * of that time, so the last of a burst is never lost. `stop` clears the pending run.
 */
export function atMost(run: () => void, ms: number, clock: Scheduler) {
  let lastRun = -Infinity
  let timer: unknown

  const fire = () => {
    timer = undefined
    lastRun = clock.now()
    run()
  }

  return {
    call() {
      if (timer !== undefined) return
      const wait = lastRun + ms - clock.now()
      if (wait <= 0) return fire()
      timer = clock.set(fire, wait)
    },
    stop() {
      if (timer !== undefined) clock.clear(timer)
      timer = undefined
    },
  }
}
