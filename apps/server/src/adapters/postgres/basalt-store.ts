import type { SQL } from 'bun'
import * as z from 'zod'
import { type DriftRecord, DriftParts, REASON_KINDS } from '../../domains/basalt/drift.ts'
import type { DriftStore } from '../../domains/basalt/ports.ts'

const Change = z.object({ at: z.string(), from: z.string().nullable(), to: z.string().nullable() })
const Diff = z.object({
  first: z.boolean(),
  changes: z.array(Change),
  // a stored run may hold a kind the job no longer raises (`library_release`, until 26 December 2026): it is left out
  reasons: z.array(z.object({ kind: z.string(), subject: z.string(), line: z.string() })).transform((reasons) =>
    reasons.flatMap((reason) => {
      const kind = REASON_KINDS.find((known) => known === reason.kind)
      return kind ? [{ ...reason, kind }] : []
    }),
  ),
})
const Row = z.object({ at: z.date(), hash: z.string(), parts: z.unknown(), diff: z.unknown() })

/** The driver hands jsonb back as text (`team-store.ts`); a parsed value passes. */
const jsonOf = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

const runOf = (raw: unknown): DriftRecord => {
  const row = Row.parse(raw)
  return { at: row.at, hash: row.hash, parts: DriftParts.parse(jsonOf(row.parts)), diff: Diff.parse(jsonOf(row.diff)) }
}

/** The run that stood at `at`: the newest stored no later than it, null before the first. */
export async function driftRunAt(sql: SQL, at: Date): Promise<DriftRecord | null> {
  const rows: unknown[] = await sql`SELECT at, hash, parts, diff FROM factory.basalt_drift
    WHERE at <= ${at} ORDER BY at DESC, id DESC LIMIT 1`
  return rows[0] === undefined ? null : runOf(rows[0])
}

export function postgresDriftStore(tx: SQL): DriftStore {
  return {
    async latest() {
      const rows: unknown[] =
        await tx`SELECT at, hash, parts, diff FROM factory.basalt_drift ORDER BY at DESC, id DESC LIMIT 1`
      return rows[0] === undefined ? null : runOf(rows[0])
    },

    async checkedDay() {
      const rows: unknown[] = await tx`SELECT day FROM factory.basalt_drift_day`
      return rows[0] === undefined ? null : z.object({ day: z.string() }).parse(rows[0]).day
    },

    async markDay(day: string) {
      await tx`INSERT INTO factory.basalt_drift_day (day) VALUES (${day})
        ON CONFLICT (one) DO UPDATE SET day = excluded.day`
    },

    async record(run: DriftRecord) {
      await tx`INSERT INTO factory.basalt_drift (at, hash, parts, diff)
        VALUES (${run.at}, ${run.hash}, ${JSON.stringify(run.parts)}::text::jsonb, ${JSON.stringify(run.diff)}::text::jsonb)`
    },
  }
}
