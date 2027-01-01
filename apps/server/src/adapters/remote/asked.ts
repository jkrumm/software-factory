/**
 * How a step host is asked, over whatever it answers: apart from the slot call, which gets the newest answer and never
 * waits, at most every `PROBE_EVERY_MS`. A read (`look`) waits only where the answer is old and the host is not known to
 * be silent.
 */
import type { RemoteHostProbe, RemoteProbeAnswer } from '../../domains/capacity/ports.ts'
import { REMOTE_READING_MAX_AGE_MS } from '../../kernel/step-hosts.ts'

const PROBE_EVERY_MS = 30_000

/** The answer of one ask, or null where the host gave none: the last one then ages out. */
type Keep = (answer: RemoteProbeAnswer | null) => void

export function askedProbe(input: {
  label: string
  now: () => Date
  log?: ((line: string) => void) | undefined
  /** one ask of the host; `live` is the slot ids that hold a slot on it now, null where none were read */
  refresh: (live: ReadonlySet<string> | null, keep: Keep) => Promise<void>
}): Required<Pick<RemoteHostProbe, 'latest' | 'peek' | 'look' | 'silentSince'>> & {
  /** whether the last ask got no answer */
  failed: () => boolean
} {
  let answer: RemoteProbeAnswer | null = null
  let failed = false
  let silent: Date | null = null
  let askedAt = 0
  let running: Promise<void> | null = null
  // the slot ids of the last slot call, which a read's own ask (`look`) goes by while they are as new as a probe
  let held: { ids: readonly string[]; at: number } | null = null
  const keep: Keep = (next) => {
    failed = next === null
    if (next !== null) answer = next
    // a host that answers that it serves nothing is as silent as one that does not answer
    if (next === null || next.offer?.serving === false) silent ??= input.now()
    else silent = null
  }
  const ask = (live: ReadonlySet<string> | null): RemoteProbeAnswer | null => {
    const t = input.now().getTime()
    if (running === null && t - askedAt >= PROBE_EVERY_MS) {
      askedAt = t
      running = input
        .refresh(live === null ? null : new Set(live), keep)
        .catch((error: unknown) => {
          silent ??= input.now()
          input.log?.(`remote probe of ${input.label} failed: ${String(error)}`)
        })
        .finally(() => {
          running = null
        })
    }
    return answer
  }
  return {
    latest(live) {
      if (live !== null) held = { ids: [...live], at: input.now().getTime() }
      return ask(live)
    },
    peek: () => answer,
    async look() {
      ask(held && input.now().getTime() - held.at < PROBE_EVERY_MS ? new Set(held.ids) : null)
      // nothing asked the host lately: wait for the ask just made, which ends by its own process timeouts
      const old = answer === null || input.now().getTime() - answer.reading.at.getTime() > REMOTE_READING_MAX_AGE_MS
      if (old && !failed) await running
      return answer
    },
    failed: () => failed,
    silentSince: () => silent,
  }
}
