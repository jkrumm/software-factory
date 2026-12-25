import { CHANGE_WORDS, ChangeValue } from '@software-factory/contract'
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
})

function changeOf(raw: unknown): MachineChange {
  const { issue_id, limit_kind, judged_at, ...row } = ChangeRow.parse(raw)
  return { ...row, issue: issue_id, limit: limit_kind, judgedAt: judged_at }
}

const first = (rows: unknown[]): MachineChange | null => (rows[0] === undefined ? null : changeOf(rows[0]))

const jsonOf = (value: ChangeValue | null): string | null => (value === null ? null : JSON.stringify(value))

/** The acts written by hand, on one transaction's connection. */
export function postgresChangeStore(tx: SQL): ChangeStore {
  return {
    async insert(change) {
      return first(
        await tx`
        INSERT INTO factory.machine_changes (key, at, what, project, issue_id, ref, by, figure, limit_kind, before, source)
        VALUES (${change.key}, ${change.at}, ${change.what}, ${change.project}, ${change.issue}, ${change.ref}, ${change.by},
          ${change.figure}, ${change.limit}, ${jsonOf(change.before)}::text::jsonb, ${change.source})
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
    async judge(id, verdict, after, at) {
      return first(
        await tx`
        UPDATE factory.machine_changes
        SET verdict = ${verdict}, after = ${jsonOf(after)}::text::jsonb, judged_at = ${at}
        WHERE id = ${id}
        RETURNING *`,
      )
    },
  }
}
