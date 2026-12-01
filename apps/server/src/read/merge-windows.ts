import type { ProjectMerge } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'

const num = z.coerce.number()
const DAY_MS = 86_400_000

const Windows = z.object({
  windows: num,
  merges: num,
  hold: num.nullable(),
  wait: num.nullable(),
  wait_p90: num.nullable(),
})

const tenth = (value: number | null): number => Math.round((value ?? 0) * 10) / 10

/**
 * What a project's merge windows measured over the `days` before `to`: how many calls got the window, how many of them merged,
 * and how long they held it and waited for it. Stored rows only; null: no window was held.
 */
export async function readMergeWindows(
  sql: SQL,
  options: { project: string; to: Date; days: number },
): Promise<ProjectMerge | null> {
  const { project, to, days } = options
  const from = new Date(to.getTime() - days * DAY_MS)
  const [row] = (await sql`
    SELECT count(*)::float8 AS windows, (count(*) FILTER (WHERE exit_code = 0))::float8 AS merges,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM released_at - acquired_at) / 60.0)::float8 AS hold,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM acquired_at - requested_at) / 60.0)::float8 AS wait,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM acquired_at - requested_at) / 60.0)::float8 AS wait_p90
    FROM factory.merge_windows
    WHERE project = ${project} AND acquired_at IS NOT NULL AND released_at >= ${from} AND released_at < ${to}`) as unknown[]
  const w = Windows.parse(row)
  if (w.windows === 0) return null
  return {
    days,
    windows: w.windows,
    merges: w.merges,
    holdMedianMinutes: tenth(w.hold),
    waitMedianMinutes: tenth(w.wait),
    waitP90Minutes: tenth(w.wait_p90),
  }
}
