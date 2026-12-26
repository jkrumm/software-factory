import type { AccountsView } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { LetterCredit, LetterIncident, LetterLogin, LetterShipped } from '../domains/capacity/away-letter.ts'
import { readShippedHourly } from './flow.ts'

/** The reads the away letter takes from what the factory already knows, each one cut to the letter's figure. Read-only. */

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length / 2
  if (sorted.length === 0) return 0
  return sorted.length % 2 === 1 ? (sorted[Math.floor(mid)] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

/**
 * The ships of the last 24 hours against the median of the seven 24-hour counts that end now, with the ready Issues and the
 * queued ones (ready, and held by a queue reason). `counts`: the Pulse's `states.ready` and `states.held`.
 */
export async function readLetterShipped(
  sql: SQL,
  now: Date,
  counts: () => Promise<{ ready: number; held: number }>,
): Promise<LetterShipped> {
  const hourly = await readShippedHourly(sql, now)
  const days = Array.from({ length: 7 }, (_, day) =>
    hourly.slice(hourly.length - 24 * (day + 1), hourly.length - 24 * day).reduce((total, count) => total + count, 0),
  )
  const { ready, held } = await counts()
  return { last24h: days[0] ?? 0, medianDay: median(days), ready, queued: ready + held }
}

/** Every login the accounts' health rows say ends, once per account, the earliest end of it. Throws with no health rows. */
export const loginEnds = (view: AccountsView): LetterLogin[] => {
  const ends = new Map<string, Date>()
  if (!view.health) throw new Error('the accounts have no login health yet')
  for (const row of view.health.rows) {
    if (row.check !== 'login' || row.ends_at === undefined) continue
    const endsAt = new Date(row.ends_at)
    const known = ends.get(row.id)
    if (!Number.isNaN(endsAt.getTime()) && (known === undefined || endsAt < known)) ends.set(row.id, endsAt)
  }
  return [...ends].map(([id, endsAt]) => ({ id, endsAt }))
}

const IncidentRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  outcome: z.string().nullable(),
})

/**
 * The incidents whose page was sent in [since, now]: an Issue of the kind `incident` (as the claim reads it) with a sent page, and
 * how it stands: still open, or the outcome it closed with.
 */
export async function readLetterIncidents(sql: SQL, input: { since: Date; now: Date }): Promise<LetterIncident[]> {
  const rows: unknown[] = await sql`
    SELECT i.id, i.repo, i.state, i.outcome FROM factory.issues i
    WHERE EXISTS (
        SELECT 1 FROM factory.checkpoint_pages p
        WHERE p.issue_id = i.id AND p.sent_at >= ${input.since} AND p.sent_at <= ${input.now})
      AND (SELECT e.payload->>'kind' FROM factory.issue_events e
           WHERE e.issue_id = i.id AND e.kind IN ('filed', 'settled') AND e.result = 'applied'
             AND e.payload->>'kind' IS NOT NULL
           ORDER BY e.version DESC LIMIT 1) = 'incident'
    ORDER BY i.id`
  return rows.map((raw) => {
    const row = IncidentRow.parse(raw)
    return {
      issue: Number(row.id.replace(/^issue_/, '')),
      repo: row.repo.split('/').filter(Boolean).pop() ?? row.repo,
      ended: row.state === 'closed' ? `closed ${row.outcome ?? 'without an outcome'}` : 'still open',
    }
  })
}

/** The cap against the spend of the away read (`app/away.ts`); null with no cap. */
export const letterCredit = (credit: { capUsd: number; spentUsd: number | null } | null): LetterCredit | null =>
  credit && { capUsd: credit.capUsd, spentUsd: credit.spentUsd }
