import type { SQL } from 'bun'
import { isPaused, type LetterModel } from '@software-factory/contract'
import * as z from 'zod'
import { postgresLetterStore } from '../adapters/postgres/letter-store.ts'
import type { QueuePause } from '../domains/team/letter.ts'
import { liveQueueRows, QueueRow } from './flow.ts'

const WaitingRow = z.object({ waiting: z.number().int() })

/** The queue switches that are not `run` at `now` (a drain past its end is), the whole queue's first. Read-only SQL. */
export async function readQueuePauses(sql: SQL, now: Date): Promise<QueuePause[]> {
  const rows: unknown[] = await sql`
    SELECT project, state, prio, set_at, set_by, reason, until, paused FROM factory.capacity_queue_states ORDER BY project`
  const set = liveQueueRows(
    rows.map((raw) => QueueRow.parse(raw)),
    now,
  ).filter((row) => row.state !== 'run')
  return Promise.all(
    set.map(async (row): Promise<QueuePause> => {
      const pause = { project: row.project || null, by: row.set_by, reason: row.reason }
      if (!isPaused(row)) return pause
      // an Issue's repo is the project's name, or for a clone the path the project's row holds
      const counted: unknown[] = await sql`
        SELECT count(*)::int AS waiting FROM factory.issues i
        WHERE i.state IN ('queued', 'settling')
          AND (i.repo = ${row.project} OR i.repo IN (SELECT repo FROM factory.planning_projects WHERE name = ${row.project}))`
      const { waiting } = WaitingRow.parse(counted[0])
      return { ...pause, paused: { since: row.set_at.toISOString(), waiting } }
    }),
  )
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
