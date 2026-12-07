import type { SQL } from 'bun'
import * as z from 'zod'
import { postgresDriftStore } from '../adapters/postgres/basalt-store.ts'
import { postgresTeamStore } from '../adapters/postgres/team-store.ts'
import type { FieldWrite } from '../domains/team/acts.ts'
import type { QueueReasons } from './flow.ts'
import { readStaleWaits } from './stale-waits.ts'

const ACT_WINDOW_MS = 86_400_000

const EventRow = z.object({
  issue_id: z.string(),
  actor: z.string(),
  at: z.date(),
  version: z.coerce.number(),
  kind: z.enum(['noted', 'amended', 'seated']),
  fields: z.array(z.string()).nullable(),
  seat: z.string().nullable(),
})
const PrioRow = z.object({
  issue_id: z.string(),
  actor: z.string(),
  at: z.date(),
  id: z.coerce.number(),
  value: z.coerce.number(),
})
const RunRow = z.object({
  at: z.date(),
  libraries: z.preprocess(
    (value) => (typeof value === 'string' ? JSON.parse(value) : value),
    z.record(z.string(), z.object({ fragments: z.number() })),
  ),
})

/** The stored drift runs the lag is counted over: one per changed day, so months of them. */
const DRIFT_HISTORY = 120

/**
 * The writes of an act's field since `from`. A `noted` counts only when `issue note` sent it
 * (`noted:issue_<n>:<actor>:<call>`, the actor escaped by `kernel/keys.ts`: `team%3A<name>`), not a filing's first note.
 */
async function readWrites(sql: SQL, from: Date): Promise<FieldWrite[]> {
  const [events, prios] = await Promise.all([
    sql`
      SELECT issue_id, actor, at, version, kind,
        CASE WHEN kind = 'amended' THEN
          ARRAY(SELECT c->>'name' FROM jsonb_array_elements(COALESCE(payload->'changed', '[]'::jsonb)) c)
          || CASE WHEN payload ? 'body' THEN ARRAY['body'] ELSE ARRAY[]::text[] END
        END AS fields,
        CASE WHEN kind = 'seated' THEN
          concat_ws(' ', payload->>'tier', payload->>'effort', payload->>'role')
        END AS seat
      FROM factory.issue_events
      WHERE result = 'applied' AND at >= ${from} AND kind IN ('noted', 'amended', 'seated')
        AND (kind <> 'noted' OR key ~ '^noted:issue_[0-9]+:(owner|orchestrator|team%3A[a-z-]+):')` as Promise<
      unknown[]
    >,
    sql`SELECT issue_id, actor, at, id, value FROM factory.planning_prios WHERE at >= ${from}` as Promise<unknown[]>,
  ])
  return [
    ...events.map((raw): FieldWrite => {
      const row = EventRow.parse(raw)
      const base = { issue: row.issue_id, actor: row.actor, at: row.at, order: row.version }
      if (row.kind === 'noted') return { ...base, act: 'note' }
      if (row.kind === 'amended') return { ...base, act: 'amend', fields: row.fields ?? [] }
      return { ...base, act: 'seat', value: row.seat ?? '' }
    }),
    ...prios.map((raw): FieldWrite => {
      const row = PrioRow.parse(raw)
      return { issue: row.issue_id, actor: row.actor, at: row.at, order: row.id, act: 'prio', value: row.value }
    }),
  ]
}

async function readDrift(sql: SQL) {
  const latest = await postgresDriftStore(sql).latest()
  if (!latest) return null
  const rows: unknown[] = await sql`
    SELECT at, parts->'libraries' AS libraries FROM factory.basalt_drift ORDER BY at DESC, id DESC LIMIT ${DRIFT_HISTORY}`
  return { latest, history: rows.map((raw) => RunRow.parse(raw)) }
}

/**
 * The facts of `GET /v1/team` from the database (`app/team-read.ts` makes the model of them): the record, the last
 * day's writes, the stale waits and the drift job's runs. Read-only SQL.
 */
export async function readTeamFacts(sql: SQL, options: { now: Date; queue?: QueueReasons | null; redact?: boolean }) {
  const { now } = options
  const [events, writes, stale, drift] = await Promise.all([
    postgresTeamStore(sql).events(),
    readWrites(sql, new Date(now.getTime() - ACT_WINDOW_MS)),
    readStaleWaits(sql, { now, queue: options.queue, redact: options.redact }),
    readDrift(sql),
  ])
  return { now, events, writes, drift, staleWaits: { count: stale.count, queueRead: stale.queueRead } }
}
