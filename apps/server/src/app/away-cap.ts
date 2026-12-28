import { creditHold } from '../domains/capacity/away.ts'
import type { Away } from '../domains/capacity/away.ts'
import type { AgwPort } from '../kernel/agw.ts'
import { err, portError, type PortError, type Result } from '../kernel/result.ts'

export interface AwayCapSources {
  /** the owner's away record, null when nobody set one; a failed read is a failed call, never a call that runs uncapped */
  away(): Promise<Result<Away | null, PortError>>
  /** the metered key's rolling 30-day spend in dollars (`adapters/leads/spend.ts`), null when the snapshot is stale or missing */
  spend(now: Date): Promise<number | null>
  now(): Date
}

/**
 * The away credit cap in front of the agw port: every workflow is a call on the metered key, so while an away record with a cap is
 * active and the key's spend has risen by the cap since the record was set (or no fresh snapshot says otherwise), the call is
 * refused with `retryAfterMs` until the next 07:00 and agw is not started. A call retried after that runs again if the figure fell.
 * No record, no cap, a window not active: the call goes straight through and nothing is read but the record. The loops keep their
 * own backoff and screens. The gateway's wallet gate (agent-workflows) is separate.
 */
export function awayCappedAgw(inner: AgwPort, sources: AwayCapSources): AgwPort {
  return {
    run: async (name, request, key, options) => {
      const now = sources.now()
      const away = await sources.away()
      if (!away.ok) return away
      if (away.value?.creditCapUsd == null) return inner.run(name, request, key, options)
      const hold = creditHold(away.value, now, await sources.spend(now))
      if (hold === null) return inner.run(name, request, key, options)
      return err({ ...portError('refused', hold.detail), retryAfterMs: hold.retryAfterMs })
    },
  }
}
