import { GITHUB_SAME_WINDOW_MS, type GithubHour } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { boundedRead } from './bounded.ts'

const DAY_MS = 24 * 3_600_000

const Calls = z.object({ counted: z.number(), free: z.number(), refused: z.number() })

const Row = z.object({
  reset_at: z.date(),
  used: z.number().int(),
  limit_total: z.number().int(),
  calls: z.record(z.string(), Calls),
})

/** Rows sorted by `reset_at`, one group per window: one window is stored under reset times a moment apart. */
export function sameWindows<T extends { reset_at: Date }>(rows: readonly T[]): [T, ...T[]][] {
  const windows: [T, ...T[]][] = []
  for (const row of rows) {
    const window = windows.at(-1)
    if (window && row.reset_at.getTime() - window[0].reset_at.getTime() <= GITHUB_SAME_WINDOW_MS) window.push(row)
    else windows.push([row])
  }
  return windows
}

/** GitHub's core budget windows that reset in the last 24 hours or are still open, oldest first. */
export async function readGithubBudget(sql: SQL, now: Date): Promise<GithubHour[]> {
  const since = new Date(now.getTime() - DAY_MS)
  const rows = await boundedRead(sql, 5_000, async (tx) => {
    const found: unknown[] = await tx`
      SELECT reset_at, used, limit_total, calls FROM factory.github_budget
      WHERE reset_at >= ${since} AND at <= ${now} ORDER BY reset_at, at LIMIT 20000`
    return found
  })
  const windows = sameWindows(rows.map((raw) => Row.parse(raw))).map(([first, ...rest]) => {
    const calls = new Map<string, z.infer<typeof Calls>>()
    let used = 0
    for (const row of [first, ...rest]) {
      used = Math.max(used, row.used)
      for (const [caller, spent] of Object.entries(row.calls)) {
        const sum = calls.get(caller) ?? { counted: 0, free: 0, refused: 0 }
        calls.set(caller, {
          counted: sum.counted + spent.counted,
          free: sum.free + spent.free,
          refused: sum.refused + spent.refused,
        })
      }
    }
    return { resetAt: first.reset_at, used, limit: first.limit_total, calls }
  })
  return windows.map((window) => ({
    resetAt: window.resetAt.toISOString(),
    used: window.used,
    limit: window.limit,
    calls: [...window.calls]
      .map(([caller, spent]) => ({ caller, ...spent }))
      .toSorted((a, b) => b.counted - a.counted || a.caller.localeCompare(b.caller)),
  }))
}
