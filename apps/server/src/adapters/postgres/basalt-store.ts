import type { SQL } from 'bun'
import * as z from 'zod'
import { type DriftRecord, DriftParts, REASON_KINDS } from '../../domains/basalt/drift.ts'
import type { DriftStore } from '../../domains/basalt/ports.ts'

const Change = z.object({ at: z.string(), from: z.string().nullable(), to: z.string().nullable() })
const Diff = z.object({
  first: z.boolean(),
  changes: z.array(Change),
  reasons: z.array(
    z.object({
      kind: z.enum(REASON_KINDS),
      subject: z.string(),
      line: z.string(),
    }),
  ),
})
const Row = z.object({ at: z.date(), hash: z.string(), parts: z.unknown(), diff: z.unknown() })

/** The driver hands jsonb back as text (`team-store.ts`); a parsed value passes. */
const jsonOf = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

export function postgresDriftStore(tx: SQL): DriftStore {
  return {
    async latest() {
      const rows: unknown[] =
        await tx`SELECT at, hash, parts, diff FROM factory.basalt_drift ORDER BY at DESC, id DESC LIMIT 1`
      const raw = rows[0]
      if (raw === undefined) return null
      const row = Row.parse(raw)
      return {
        at: row.at,
        hash: row.hash,
        parts: DriftParts.parse(jsonOf(row.parts)),
        diff: Diff.parse(jsonOf(row.diff)),
      }
    },

    async record(run: DriftRecord) {
      await tx`INSERT INTO factory.basalt_drift (at, hash, parts, diff)
        VALUES (${run.at}, ${run.hash}, ${JSON.stringify(run.parts)}::text::jsonb, ${JSON.stringify(run.diff)}::text::jsonb)`
    },
  }
}
