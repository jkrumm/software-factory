import { z } from 'zod'

/** What linewatch's `GET /api/status` says of the host's line; every other field is its own. */
const Status = z.object({
  up: z.boolean(),
  ongoingOutages: z.array(z.unknown()).default([]),
})

/**
 * Whether the host has its line, from linewatch on the same host: false while its status says the line is down or an outage is
 * on, true while it says otherwise, null when it cannot answer (not running, slow, another shape). A null is "not known", never
 * "down": the resume plan then goes on its own clock.
 */
export function linewatchOnline(input: {
  url: string
  timeoutMs?: number
  fetch?: typeof fetch
}): () => Promise<boolean | null> {
  const request = input.fetch ?? fetch
  return async () => {
    try {
      const response = await request(input.url, { signal: AbortSignal.timeout(input.timeoutMs ?? 3_000) })
      if (!response.ok) return null
      const status = Status.safeParse(await response.json())
      if (!status.success) return null
      return status.data.up && status.data.ongoingOutages.length === 0
    } catch {
      return null
    }
  }
}
