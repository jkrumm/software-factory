import type { SQL } from 'bun'
import * as z from 'zod'
import type { CallLoop, CallRow } from '../../domains/planning/calls.ts'
import type { CallStore } from '../../domains/planning/ports.ts'
import { AGW_CALL_LEASE_MS } from '../../kernel/agw.ts'

const Row = z.object({
  key: z.string(),
  loop: z.enum(['steward', 'triage', 'telemetry-review', 'throughput-review']),
  scope: z.string(),
  subject: z.string(),
  round: z.number().int(),
  claimed_at: z.date(),
  lease_until: z.date(),
  outcome: z.enum(['answered', 'rejected', 'failed']).nullable(),
  answer: z.unknown(),
  detail: z.string().nullable(),
  finished_at: z.date().nullable(),
})

const Sent = z.object({ sent: z.array(z.unknown()) })

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

const callOf = (raw: unknown): CallRow => {
  const row = Row.parse(raw)
  return {
    key: row.key,
    loop: row.loop,
    scope: row.scope,
    subject: row.subject,
    round: row.round,
    claimedAt: row.claimed_at,
    leaseUntil: row.lease_until,
    outcome: row.outcome,
    answer: json(row.answer),
    detail: row.detail,
    finishedAt: row.finished_at,
  }
}

/**
 * A loop call's answer as a jsonb object, over `c` (`factory.loop_calls`). Calls finished before `finishCall` stored the
 * object hold its JSON text as a jsonb string, whose `->>` reads null.
 */
export const callAnswer = (sql: SQL) =>
  sql`(CASE WHEN jsonb_typeof(c.answer) = 'string' THEN (c.answer #>> '{}')::jsonb ELSE c.answer END)`

/** The loops whose scope is not an Issue: the telemetry review's project and the throughput review's one scope, kept in `repo`. */
const onRepo = (loop: CallLoop): boolean => loop === 'telemetry-review' || loop === 'throughput-review'

/** The loops' agw calls (`migrations/0700_loops.sql`), on the transaction's connection. */
export function postgresCallStore(tx: SQL): CallStore {
  return {
    async calls(loop: CallLoop, scope, subject) {
      const rows: unknown[] = await tx`
        SELECT key, loop, scope, subject, round, claimed_at, lease_until, outcome, answer, detail, finished_at
        FROM factory.loop_calls
        WHERE loop = ${loop} AND scope = ${scope} AND (${subject ?? null}::text IS NULL OR subject = ${subject ?? null})
        ORDER BY round, claimed_at`
      return rows.map(callOf)
    },

    async claimCall(row) {
      const inserted: unknown[] = await tx`
        INSERT INTO factory.loop_calls (key, loop, issue_id, repo, subject, round, claimed_at, lease_until)
        VALUES (${row.key}, ${row.loop}, ${onRepo(row.loop) ? null : row.scope}, ${onRepo(row.loop) ? row.scope : null},
          ${row.subject}, ${row.round}, ${row.claimedAt}, ${row.leaseUntil})
        ON CONFLICT DO NOTHING RETURNING key`
      return inserted.length === 1
    },

    async retakeCall(key, claimedAt, leaseUntil) {
      const taken: unknown[] = await tx`
        UPDATE factory.loop_calls SET claimed_at = ${claimedAt}, lease_until = ${leaseUntil}
        WHERE key = ${key} AND outcome IS NULL AND lease_until <= ${claimedAt} RETURNING key`
      return taken.length === 1
    },

    async recordSent(key, sent) {
      await tx`
        UPDATE factory.loop_calls SET sent = sent || jsonb_build_array(${JSON.stringify(sent)}::text::jsonb) WHERE key = ${key}`
    },

    async sentWith(key) {
      const rows: unknown[] = await tx`SELECT sent FROM factory.loop_calls WHERE key = ${key}`
      return rows.flatMap((row) => Sent.parse(row).sent)
    },

    async lapseOpen(now) {
      const open: unknown[] = await tx`
        UPDATE factory.loop_calls SET lease_until = LEAST(lease_until, ${now}::timestamptz)
        WHERE outcome IS NULL AND lease_until > ${new Date(now.getTime() - AGW_CALL_LEASE_MS)} RETURNING key`
      return open.length
    },

    async finishCall(key, result) {
      // `::text::jsonb`: a bare `::jsonb` over a text parameter stores a jsonb string, which no `->>` reads
      await tx`
        UPDATE factory.loop_calls
        SET outcome = ${result.outcome}, answer = ${result.answer === undefined ? null : JSON.stringify(result.answer)}::text::jsonb,
            detail = ${result.detail}, finished_at = ${result.at}
        WHERE key = ${key} AND outcome IS NULL`
    },
  }
}
