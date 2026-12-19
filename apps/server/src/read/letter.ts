import type { SQL } from 'bun'
import type { LetterModel } from '@software-factory/contract'
import { postgresLetterStore } from '../adapters/postgres/letter-store.ts'
import type { QueuePause } from '../domains/team/letter.ts'
import { liveQueueRows, QueueRow } from './flow.ts'

/** The queue switches that are not `run` at `now` (a drain past its end is), the whole queue's first. Read-only SQL. */
export async function readQueuePauses(sql: SQL, now: Date): Promise<QueuePause[]> {
  const rows: unknown[] = await sql`
    SELECT project, state, prio, set_at, set_by, reason, until FROM factory.capacity_queue_states ORDER BY project`
  return liveQueueRows(
    rows.map((raw) => QueueRow.parse(raw)),
    now,
  )
    .filter((row) => row.state !== 'run')
    .map((row) => ({ project: row.project || null, by: row.set_by, reason: row.reason }))
}

/** `GET /v1/letter`: the letter of `day`, else the newest one. */
export async function readLetter(sql: SQL, day: string | undefined): Promise<LetterModel> {
  const store = postgresLetterStore(sql)
  const letter = await (day === undefined ? store.newest() : store.of(day))
  return {
    letter: letter && {
      day: letter.day,
      at: letter.at.toISOString(),
      sentAt: letter.sentAt?.toISOString() ?? null,
      openedAt: letter.openedAt?.toISOString() ?? null,
      text: letter.text,
    },
  }
}
