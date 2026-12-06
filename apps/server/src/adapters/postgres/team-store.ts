import type { SQL } from 'bun'
import * as z from 'zod'
import type { TeamStore } from '../../domains/team/ports.ts'
import { TeamEventSchema } from '../../domains/team/record.ts'

const Row = z.object({ key: z.string(), member: z.string(), kind: z.string(), payload: z.unknown(), at: z.date() })

/** The driver hands jsonb back as text (`capacity-store.ts`); a parsed value passes. */
const payloadOf = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

export function postgresTeamStore(tx: SQL): TeamStore {
  return {
    async append(candidate) {
      // refuse here what `events` could not read back: the table is append-only
      const event = TeamEventSchema.parse(candidate)
      const rows: unknown[] = await tx`
        INSERT INTO factory.team_events (key, member, kind, payload, at)
        VALUES (${event.key}, ${event.member}, ${event.kind}, ${JSON.stringify(event.payload)}::text::jsonb, ${event.at})
        ON CONFLICT (key) DO NOTHING
        RETURNING id`
      return rows.length > 0
    },

    async events(window) {
      const rows: unknown[] =
        window?.since === undefined
          ? await tx`SELECT key, member, kind, payload, at FROM factory.team_events ORDER BY at, id`
          : await tx`SELECT key, member, kind, payload, at FROM factory.team_events WHERE at >= ${window.since} ORDER BY at, id`
      return rows.map((raw) => {
        const row = Row.parse(raw)
        return TeamEventSchema.parse({
          key: row.key,
          member: row.member,
          kind: row.kind,
          payload: payloadOf(row.payload),
          at: row.at,
        })
      })
    },
  }
}
