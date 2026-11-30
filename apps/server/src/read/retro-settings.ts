import type { SQL } from 'bun'
import * as z from 'zod'
import type { RetroSetting } from '@software-factory/contract'
import { DEFAULT_LEADS } from '@software-factory/contract/project'
import { countedFrom } from '../kernel/epoch.ts'
import { boundedRead } from './bounded.ts'
import { loadProjects } from './project-page.ts'

const num = z.coerce.number()

const BindingRow = z.object({ project: z.string(), lane: z.string().nullable(), minutes: num, issues: num, idle: num })

/**
 * The owner's caps that held Issues back while seats idled in `[from, to)`: what the weekly retro recommends on, and no loop
 * files (docs/decisions.md, NL57). The binding minutes are the host's minute samples in which an Issue of the project was
 * queued for a claim (`leads`), or for a lane's cap (the lane the Issue was filed in), and the accounts had a seat free. Only
 * a cap still set is listed: a `leads` back at the default, or a lane with no cap, is left out. The per-minute samples are
 * kept for 14 days, so a longer window counts only those.
 */
export async function readRetroSettings(
  sql: SQL,
  window: { from: Date; to: Date },
  epoch: Date | null = null,
): Promise<RetroSetting[]> {
  const from = countedFrom(window.from, epoch)
  const { to } = window
  const shapes = new Map((await loadProjects(sql)).map((p) => [p.name, p.stored]))
  const rows: unknown[] = await boundedRead(
    sql,
    20_000,
    (tx) => tx`
      WITH bound AS (
        SELECT q.project, CASE WHEN q.kind = 'lane' THEN coalesce(f.payload->>'lane', '') END AS lane, h.at, q.issue_id,
          h.seats - h.leads AS idle
        FROM factory.host_samples h
        JOIN factory.queue_intervals q ON q.kind IN ('claim', 'lane') AND q.from_at <= h.at AND coalesce(q.to_at, ${to}) > h.at
        LEFT JOIN factory.issue_events f ON f.issue_id = q.issue_id AND f.kind = 'filed' AND f.version = 1
        WHERE q.from_at < ${to} AND coalesce(q.to_at, ${to}) > ${from}
          AND h.at >= ${from} AND h.at < ${to} AND h.seats IS NOT NULL AND h.leads IS NOT NULL AND h.seats > h.leads),
      minutes AS (SELECT DISTINCT project, lane, at, idle FROM bound),
      held AS (SELECT project, lane, count(DISTINCT issue_id)::float8 AS issues FROM bound GROUP BY project, lane)
      SELECT m.project, m.lane, count(*)::float8 AS minutes, h.issues,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY m.idle)::float8 AS idle
      FROM minutes m JOIN held h ON h.project = m.project AND h.lane IS NOT DISTINCT FROM m.lane
      GROUP BY m.project, m.lane, h.issues`,
  )
  return rows
    .flatMap((raw) => {
      const row = BindingRow.parse(raw)
      const shape = shapes.get(row.project)
      if (!shape) return []
      const cap = row.lane === null ? shape.leads : (shape.lanes[row.lane]?.leads ?? null)
      if (cap === null || (row.lane === null && cap >= DEFAULT_LEADS)) return []
      return [
        {
          project: row.project,
          lane: row.lane,
          cap,
          bindingMinutes: row.minutes,
          issues: row.issues,
          seatsFree: Math.round(row.idle),
        },
      ]
    })
    .toSorted(
      (a, b) =>
        b.bindingMinutes - a.bindingMinutes ||
        a.project.localeCompare(b.project) ||
        (a.lane ?? '').localeCompare(b.lane ?? ''),
    )
}
