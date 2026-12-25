import type { SQL } from 'bun'
import * as z from 'zod'
import { boundedRead } from './bounded.ts'
import { USAGE_TIMEOUT_MS } from './usage.ts'

/** What the usage schema says of a session that wrote a document: the program that ran it and the machine it ran on. */
export type SessionFacts = ReadonlyMap<string, { tool?: string; machine?: string }>

const Rows = z.array(z.object({ session: z.string(), source: z.string().nullable(), machine: z.string().nullable() }))

/**
 * Read at the time of asking, never copied. A schema that cannot be read, or a session it does not have yet, leaves the
 * tool and the machine out: the writer is the session, which the factory keeps itself.
 */
export async function readSessionFacts(sql: SQL, sessions: readonly string[]): Promise<SessionFacts> {
  if (sessions.length === 0) return new Map()
  try {
    const rows = await boundedRead(sql, USAGE_TIMEOUT_MS, async (tx) =>
      Rows.parse(
        await tx`
          SELECT source_session_id AS session, source, machine FROM usage.sessions
          WHERE source_session_id = ANY(${tx.array([...sessions], 'TEXT')})`,
      ),
    )
    return new Map(
      rows.map((row) => [
        row.session,
        { ...(row.source ? { tool: row.source } : {}), ...(row.machine ? { machine: row.machine } : {}) },
      ]),
    )
  } catch {
    return new Map()
  }
}
