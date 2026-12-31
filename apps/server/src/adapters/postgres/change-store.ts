import { ACT_KINDS, CHANGE_WORDS, ChangeValue } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { ChangeStore, MachineChange } from '../../domains/improve/changes.ts'

const ChangeRow = z.object({
  id: z.coerce.number().int(),
  key: z.string(),
  at: z.date(),
  what: z.string(),
  project: z.string().nullable(),
  issue_id: z.string().nullable(),
  ref: z.string().nullable(),
  by: z.string(),
  figure: z.string(),
  limit_kind: z.string().nullable(),
  before: ChangeValue.nullable(),
  after: ChangeValue.nullable(),
  verdict: z.enum(CHANGE_WORDS).nullable(),
  judged_at: z.date().nullable(),
  source: z.string().nullable(),
  first_verdict: z.enum(CHANGE_WORDS).nullable(),
  first_after: ChangeValue.nullable(),
  first_judged_at: z.date().nullable(),
  kind: z.enum(ACT_KINDS),
  ended_at: z.date().nullable(),
})

function changeOf(raw: unknown): MachineChange {
  const { issue_id, limit_kind, judged_at, ended_at, first_verdict, first_after, first_judged_at, ...row } =
    ChangeRow.parse(raw)
  return {
    ...row,
    issue: issue_id,
    limit: limit_kind,
    judgedAt: judged_at,
    firstVerdict: first_verdict,
    firstAfter: first_after,
    firstJudgedAt: first_judged_at,
    endedAt: ended_at,
  }
}

const first = (rows: unknown[]): MachineChange | null => (rows[0] === undefined ? null : changeOf(rows[0]))

const jsonOf = (value: ChangeValue | null): string | null => (value === null ? null : JSON.stringify(value))

/** The acts written by hand, on one transaction's connection. */
export function postgresChangeStore(tx: SQL): ChangeStore {
  return {
    async insert(change) {
      return first(
        await tx`
        INSERT INTO factory.machine_changes (key, at, what, project, issue_id, ref, by, figure, limit_kind, before, source, kind)
        VALUES (${change.key}, ${change.at}, ${change.what}, ${change.project}, ${change.issue}, ${change.ref}, ${change.by},
          ${change.figure}, ${change.limit}, ${jsonOf(change.before)}::text::jsonb, ${change.source},
          ${change.kind ?? 'tuning'})
        ON CONFLICT (key) DO NOTHING
        RETURNING *`,
      )
    },
    async byKey(key) {
      return first(await tx`SELECT * FROM factory.machine_changes WHERE key = ${key}`)
    },
    async byId(id) {
      return first(await tx`SELECT * FROM factory.machine_changes WHERE id = ${id} FOR UPDATE`)
    },
    async judge(id, { verdict, after, at, keepFirst }) {
      return first(
        await tx`
        UPDATE factory.machine_changes
        SET verdict = ${verdict}, after = ${jsonOf(after)}::text::jsonb, judged_at = ${at},
          -- the right-hand sides read the row as it was
          first_verdict = CASE WHEN ${keepFirst} THEN verdict ELSE first_verdict END,
          first_after = CASE WHEN ${keepFirst} THEN after ELSE first_after END,
          first_judged_at = CASE WHEN ${keepFirst} THEN judged_at ELSE first_judged_at END
        WHERE id = ${id}
        RETURNING *`,
      )
    },
    async end(key, at, verdict) {
      await tx`
        UPDATE factory.machine_changes
        SET ended_at = ${at}, verdict = COALESCE(${verdict}, verdict),
          judged_at = CASE WHEN ${verdict}::text IS NULL THEN judged_at ELSE ${at}::timestamptz END
        WHERE key = ${key}`
    },
    async endSource(source, at, keep) {
      await tx`
        UPDATE factory.machine_changes SET ended_at = ${at}
        WHERE source = ${source} AND ended_at IS NULL
          AND (${keep ?? null}::text IS NULL OR NOT starts_with(what, ${keep ?? null}::text))`
    },
    async reopen(key) {
      await tx`UPDATE factory.machine_changes SET ended_at = NULL WHERE key = ${key}`
    },
  }
}
