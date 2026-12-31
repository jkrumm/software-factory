// How his chats went and what the API refused (`factory.api_refusals`, `factory.thread_messages`): the counts behind three rules
// of `domains/improve/worth.ts`. No word of a message is read.

import type { SQL } from 'bun'
import * as z from 'zod'
import type { UseWindows, WorthFacts } from '../domains/improve/worth.ts'
import { OWN_IDS } from '../kernel/own-ids.ts'
import { dayStart } from '../kernel/clock.ts'

const Refused = z.object({ operation: z.string(), days: z.coerce.number().int(), times: z.coerce.number().int() })
const Flood = z.object({ operation: z.string(), day: z.string(), times: z.coerce.number().int() })
const Slow = z.object({ count: z.coerce.number().int(), of: z.coerce.number().int(), longest_ms: z.coerce.number() })

/** `days` local days back from and with the day of `now`. */
const since = (now: Date, days: number): Date => {
  const from = dayStart(now)
  from.setDate(from.getDate() - (days - 1))
  return from
}

export async function readUseFacts(
  sql: SQL,
  now: Date,
  windows: UseWindows,
): Promise<Omit<WorthFacts['use'], 'product'>> {
  // the database buckets by the host's calendar day, as `localDay` reads one
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const refused: unknown[] = await sql`
    SELECT operation, count(DISTINCT (at AT TIME ZONE ${zone})::date) AS days, count(*) AS times
    FROM factory.api_refusals
    WHERE caller = 'thread' AND status = 403 AND at >= ${since(now, windows.chatDays)} AND at <= ${now}
    GROUP BY operation`
  const flooded: unknown[] = await sql`
    SELECT operation, to_char(at AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS day, count(*) AS times
    FROM factory.api_refusals WHERE at >= ${since(now, windows.callDays)} AND at <= ${now}
    GROUP BY operation, status, 2`
  // `answered_at` also closes a message that was moved or split off: only a reply of the chat's agent ends a wait. A
  // message still open when it moved counts where it went; a copy of an answered one (a split, a talk's history) and the
  // trace a taken-back split leaves repeat nothing
  const [slow] = await sql`
    WITH said AS (
      SELECT sent.at AS stored_at, answered_at,
        answered_at <= ${now} AND EXISTS (
          SELECT 1 FROM factory.thread_messages r WHERE r.to_n = m.n AND r.kind IN ('answer', 'question')) AS replied
      FROM factory.thread_messages m
      -- a moved message has waited since he sent it, not since the move
      CROSS JOIN LATERAL (
        WITH RECURSIVE back AS (
          SELECT m.from_n, m.stored_at
          UNION ALL
          SELECT o.from_n, o.stored_at FROM factory.thread_messages o JOIN back ON o.n = back.from_n)
        SELECT min(stored_at) AS at FROM back) sent
      WHERE author = 'owner' AND kind = 'message' AND NOT starts_with(id, ${`${OWN_IDS}copy:`}::text)
        AND id !~ ':back:[0-9]+$' AND NOT (from_n IS NOT NULL AND answered_at IS NOT NULL AND answered_at <= stored_at)
        AND NOT EXISTS (
          SELECT 1 FROM factory.thread_messages c
          WHERE c.from_n = m.n AND (c.answered_at IS NULL OR c.answered_at > c.stored_at))
        AND sent.at > ${new Date(now.getTime() - windows.slowHours * 3_600_000)} AND m.stored_at <= ${now})
    SELECT count(*) FILTER (WHERE replied AND answered_at - stored_at > make_interval(secs => ${windows.slowMs / 1000})) AS count,
      count(*) AS of,
      coalesce(max(extract(epoch FROM answered_at - stored_at)) FILTER (WHERE replied), 0) * 1000 AS longest_ms
    FROM said`
  const answers = Slow.parse(slow)
  return {
    refusedToChats: refused.map((raw) => Refused.parse(raw)),
    refusedCalls: flooded.map((raw) => Flood.parse(raw)),
    slowAnswers: { count: answers.count, of: answers.of, longestMs: Math.round(answers.longest_ms) },
  }
}
