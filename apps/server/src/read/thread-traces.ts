import type { SQL } from 'bun'
import * as z from 'zod'
import type { AutoNext } from '../domains/threads/traces.ts'
import { boundedRead } from './bounded.ts'
import { plainText } from './plain.ts'

/** What the lines of the factory in a chat are made from and read against. Read-only SQL. */

const TIMEOUT_MS = 5_000

const AutoRow = z.object({
  issue_id: z.string(),
  repo: z.string(),
  title: z.string().nullable(),
  at: z.date(),
  ended_at: z.date().nullable(),
  ended_how: z.string().nullable(),
})

const StretchRow = z.object({ project: z.string(), since: z.date() })

/** The cures the factory put next by itself, open or ended since `since`, and the open stretches of lending. */
export async function readTraceEvents(
  sql: SQL,
  since: Date,
): Promise<{ cures: AutoNext[]; lends: z.infer<typeof StretchRow>[] }> {
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const cures: unknown[] = await tx`
      SELECT q.issue_id, i.repo, i.title, q.at, q.ended_at, q.ended_how FROM factory.queue_next q
      JOIN factory.issues i ON i.id = q.issue_id
      WHERE q.auto AND (q.ended_at IS NULL OR q.ended_at >= ${since})
      ORDER BY q.at`
    const lends: unknown[] = await tx`SELECT project, since FROM factory.queue_lend_stretches ORDER BY since`
    return {
      cures: z
        .array(AutoRow)
        .parse(cures)
        .map((row) => ({
          issue: row.issue_id,
          repo: row.repo,
          title: plainText(row.title ?? row.issue_id),
          at: row.at,
          endedAt: row.ended_at,
          endedHow: row.ended_how,
        })),
      lends: z.array(StretchRow).parse(lends),
    }
  })
}

const OfferRow = z.object({
  id: z.string(),
  closed_at: z.date().nullable(),
  shipped_at: z.date().nullable(),
  put_at: z.date().nullable(),
  ended_at: z.date().nullable(),
  ended_how: z.string().nullable(),
})
export type OfferRow = z.infer<typeof OfferRow>

/** Where the Issues offered in a chat stand now. */
export async function readOffers(sql: SQL, ids: readonly string[]): Promise<ReadonlyMap<string, OfferRow>> {
  if (ids.length === 0) return new Map()
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const rows: unknown[] = await tx`
      SELECT i.id, i.closed_at, s.at AS shipped_at, q.at AS put_at, q.ended_at, q.ended_how
      FROM factory.issues i
      LEFT JOIN factory.queue_next q ON q.issue_id = i.id
      CROSS JOIN LATERAL (SELECT max(e.at) AS at FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.kind = 'shipped' AND e.result = 'applied') s
      WHERE i.id IN ${tx([...ids])}`
    return new Map(
      z
        .array(OfferRow)
        .parse(rows)
        .map((row) => [row.id, row]),
    )
  })
}
