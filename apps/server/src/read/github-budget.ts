import type { GithubHour } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { boundedRead } from './bounded.ts'

const DAY_MS = 24 * 3_600_000
/** Reset times this close are one window. */
const SAME_WINDOW_MS = 60_000

const Calls = z.object({ counted: z.number(), free: z.number(), refused: z.number() })

const Row = z.object({
  reset_at: z.date(),
  used: z.number().int(),
  limit_total: z.number().int(),
  calls: z.record(z.string(), Calls),
})

/** GitHub's core budget windows that reset in the last 24 hours or are still open, oldest first. */
export async function readGithubBudget(sql: SQL, now: Date): Promise<GithubHour[]> {
  const since = new Date(now.getTime() - DAY_MS)
  const rows = await boundedRead(sql, 5_000, async (tx) => {
    const found: unknown[] = await tx`
      SELECT reset_at, used, limit_total, calls FROM factory.github_budget
      WHERE reset_at >= ${since} AND at <= ${now} ORDER BY reset_at, at LIMIT 5000`
    return found
  })
  const windows: {
    resetAt: Date
    used: number
    limit: number
    calls: Map<string, z.infer<typeof Calls>>
  }[] = []
  for (const raw of rows) {
    const row = Row.parse(raw)
    let window = windows.at(-1)
    if (!window || row.reset_at.getTime() - window.resetAt.getTime() > SAME_WINDOW_MS) {
      window = { resetAt: row.reset_at, used: 0, limit: row.limit_total, calls: new Map() }
      windows.push(window)
    }
    window.used = Math.max(window.used, row.used)
    for (const [caller, spent] of Object.entries(row.calls)) {
      const sum = window.calls.get(caller) ?? { counted: 0, free: 0, refused: 0 }
      window.calls.set(caller, {
        counted: sum.counted + spent.counted,
        free: sum.free + spent.free,
        refused: sum.refused + spent.refused,
      })
    }
  }
  return windows.map((window) => ({
    resetAt: window.resetAt.toISOString(),
    used: window.used,
    limit: window.limit,
    calls: [...window.calls]
      .map(([caller, spent]) => ({ caller, ...spent }))
      .toSorted((a, b) => b.counted - a.counted || a.caller.localeCompare(b.caller)),
  }))
}
