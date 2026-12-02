import type { SQL } from 'bun'
import * as z from 'zod'
import type { RetroOutcomes } from '../domains/improve/retro.ts'
import { windowOf } from './stats.ts'

const Count = z.object({ n: z.coerce.number().int() })

/** Issues closed from `since` to `now`, whatever the outcome: an applied event into `closed`. What the friction loop's volume trigger counts. */
export async function readClosedSince(sql: SQL, options: { since: Date; now: Date }): Promise<number> {
  const [row] = await sql`
    SELECT count(*) AS n FROM factory.issue_events
    WHERE to_state = 'closed' AND result = 'applied' AND at > ${options.since} AND at <= ${options.now}`
  return Count.parse(row).n
}

/** When the subject last had an Issue filed for it, null when never: what the friction loop reads to file the retro once a week. */
export async function readLastFiled(sql: SQL, options: { source: string; subject: string }): Promise<Date | null> {
  const [row] = await sql`
    SELECT max(filed_at) AS at FROM factory.intake_subjects
    WHERE source = ${options.source} AND subject = ${options.subject}`
  return z.object({ at: z.date().nullable() }).parse(row).at
}

/** Whether `issue` is an Issue intake filed under the subject: the retro Issue, whose lead alone may file a finding (`app/retro-findings.ts`). */
export async function readIsFiledUnder(
  sql: SQL,
  options: { source: string; subject: string; issue: string },
): Promise<boolean> {
  const [row] = await sql`
    SELECT count(*) AS n FROM factory.intake_subjects
    WHERE source = ${options.source} AND subject = ${options.subject} AND issue_id = ${options.issue}`
  return Count.parse(row).n > 0
}

const Row = z.object({
  signals: z.coerce.number().int(),
  shipped: z.coerce.number().int(),
  done: z.coerce.number().int(),
  dropped: z.coerce.number().int(),
  open: z.coerce.number().int(),
})

/**
 * What the retro's findings of the last `days` days (the rows of loop `retro` in `loop_findings`) led to: shipped, closed done
 * without a ship, dropped or cancelled, still open. Each finding is counted once, in the first of shipped, done, dropped, open that fits.
 */
export async function readRetroOutcomes(sql: SQL, options: { now: Date; days: number }): Promise<RetroOutcomes> {
  const w = windowOf(options.now, options.days)
  const [row] = await sql`
    SELECT count(*) AS signals,
      count(*) FILTER (WHERE shipped) AS shipped,
      count(*) FILTER (WHERE NOT shipped AND state = 'closed' AND outcome IN ('done', 'healed')) AS done,
      count(*) FILTER (WHERE NOT shipped AND state = 'closed' AND outcome IN ('dropped', 'cancelled')) AS dropped,
      count(*) FILTER (WHERE NOT shipped AND state IS NOT NULL AND state <> 'closed') AS open
    FROM (
      SELECT i.state, i.outcome, EXISTS (
        SELECT 1 FROM factory.issue_events e WHERE e.issue_id = f.issue_id AND e.kind = 'shipped' AND e.result = 'applied') AS shipped
      FROM factory.loop_findings f JOIN factory.issues i ON i.id = f.issue_id
      WHERE f.loop = 'retro' AND f.filed_at >= ${w.from} AND f.filed_at < ${w.to}
    ) r`
  return { days: options.days, ...Row.parse(row) }
}
