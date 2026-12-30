import { whenWords } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { lockJam, STEP_HOST_IDLE_MS, STEP_HOST_STATE_FRESH_MS, stepHostLineText } from '../kernel/host-lines.ts'
import { hostLabel, MINI } from '../kernel/step-hosts.ts'

export interface HostLine {
  id: string
  kind: 'step-host' | 'capacity-lock' | 'lead-check'
  text: string
  since: string
}

const StateRow = z.object({
  host: z.string(),
  idle_since: z.date().nullable(),
  reasons: z.array(z.string()),
  answered: z.boolean(),
})

/** One line per step host that has given nothing for 12 hours while the mini's steps wait: the owner's to act on. */
export async function readStepHostLines(sql: SQL, now: Date): Promise<HostLine[]> {
  const rows: unknown[] = await sql`
    SELECT host, idle_since, reasons, answered FROM factory.step_host_state
    WHERE at >= ${new Date(now.getTime() - STEP_HOST_STATE_FRESH_MS)} AND idle_since IS NOT NULL ORDER BY host`
  if (rows.length === 0) return []
  const [wait] = await sql`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_ms)::float8 AS ms FROM factory.slot_waits
    WHERE at >= ${new Date(now.getTime() - STEP_HOST_IDLE_MS)} AND coalesce(host, ${MINI}) = ${MINI}`
  const p50 = z.object({ ms: z.number().nullable() }).parse(wait).ms
  return rows.flatMap((raw): HostLine[] => {
    const row = StateRow.parse(raw)
    const { host, idle_since: idleSince, reasons, answered } = row
    const text = stepHostLineText({ host, idleSince, reasons, answered }, p50, now)
    return text === null || idleSince === null
      ? []
      : [{ id: `step-host:${host}`, kind: 'step-host', text, since: idleSince.toISOString() }]
  })
}

const LeadCheckRow = z.object({
  host: z.string(),
  ok: z.boolean(),
  failed: z.string().nullable(),
  checked_at: z.date(),
})

/** One line per lead host whose newest check is red: it takes no new lead until one is green. */
export async function readLeadCheckLines(sql: SQL): Promise<HostLine[]> {
  const rows: unknown[] = await sql`
    SELECT DISTINCT ON (host) host, ok, failed, checked_at FROM factory.lead_checks ORDER BY host, checked_at DESC`
  return rows.flatMap((raw): HostLine[] => {
    const row = LeadCheckRow.parse(raw)
    if (row.ok) return []
    return [
      {
        id: `lead-check:${row.host}`,
        kind: 'lead-check',
        since: row.checked_at.toISOString(),
        text: `Lead host ${hostLabel(row.host)} takes no new lead, its check is red: ${row.failed ?? 'no probe named'}`,
      },
    ]
  })
}

const LockWaiterRow = z.object({ at: z.date(), capacity_lock_waiters: z.number().int().nullable() })

/** The line of a capacity lock that 3 or more connections have waited on for 10 samples in a row. */
export async function readCapacityLockLines(sql: SQL, now: Date): Promise<HostLine[]> {
  const rows: unknown[] = await sql`
    SELECT at, capacity_lock_waiters FROM factory.host_samples WHERE at >= ${new Date(now.getTime() - 60 * 60_000)}`
  const jam = lockJam(
    rows.map((raw) => {
      const row = LockWaiterRow.parse(raw)
      return { at: row.at, waiters: row.capacity_lock_waiters }
    }),
    now,
  )
  if (!jam) return []
  return [
    {
      id: 'capacity-lock',
      kind: 'capacity-lock',
      since: jam.since.toISOString(),
      text: `${jam.waiters} connections wait on the capacity lock, 3 or more in every minute since ${whenWords(jam.since)}`,
    },
  ]
}
