import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { OPEN_SNAPSHOT_MAX_AGE_MS } from '../../domains/leads/light.ts'

/**
 * Where the gateway's wallet gate reads the metered key's spend snapshot (agent-workflows `packages/limits/src/spend.ts`,
 * `defaultSnapshotPath`): usage-tracker's host-side writer drops it there. The same file, never a copy.
 */
const spendSnapshotPath = (): string => join(homedir(), '.local', 'share', 'iu-portal', 'latest.json')

/** A `fetched_at` further ahead than this is a wrong clock, not a fresh snapshot. */
const FUTURE_SKEW_MS = 5 * 60_000

/**
 * The metered key's rolling 30-day spend in dollars (`{ schema: 1, fetched_at, rolling30_usd }`), read on every call (the file
 * is tiny). Null for a snapshot that is missing, unreadable, malformed, from the future or older than 48 hours: no credit.
 */
export async function readSpend(now: Date, path: string = spendSnapshotPath()): Promise<number | null> {
  let snapshot: unknown
  try {
    snapshot = JSON.parse(await readFile(path, 'utf-8'))
  } catch {
    return null
  }
  if (typeof snapshot !== 'object' || snapshot === null) return null
  const { schema, fetched_at: fetched, rolling30_usd: spend } = snapshot as Record<string, unknown>
  if (schema !== 1 || typeof fetched !== 'string') return null
  const at = Date.parse(fetched)
  if (Number.isNaN(at) || at - now.getTime() > FUTURE_SKEW_MS || now.getTime() - at > OPEN_SNAPSHOT_MAX_AGE_MS)
    return null
  return typeof spend === 'number' && Number.isFinite(spend) && spend >= 0 ? spend : null
}
