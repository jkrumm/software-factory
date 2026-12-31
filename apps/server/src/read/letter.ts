import type { SQL } from 'bun'
import { isPaused, type LetterModel } from '@software-factory/contract'
import * as z from 'zod'
import { postgresLetterStore } from '../adapters/postgres/letter-store.ts'
import type { LetterNight, QueuePause } from '../domains/team/letter.ts'
import { quietStart } from '../domains/checkpoints/page.ts'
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

/** The shortest stretch with nothing ready that the letter names: a shorter gap is normal between two plans. */
const IDLE_MIN_MS = 3_600_000

const ShippedRow = z.object({ shipped: z.number().int() })
const IdleRow = z.object({ since: z.date(), ended_at: z.date().nullable() })

/** The night since the quiet hours last began, up to `now`. Read-only SQL. */
export async function readNight(sql: SQL, now: Date): Promise<LetterNight> {
  const since = quietStart(now)
  const counted: unknown[] = await sql`
    SELECT count(*)::int AS shipped FROM factory.issue_events
    WHERE kind = 'shipped' AND result = 'applied' AND at >= ${since} AND at <= ${now}`
  const rows: unknown[] = await sql`
    SELECT since, ended_at FROM factory.limit_now
    WHERE kind = 'idle' AND since < ${now} AND (ended_at IS NULL OR ended_at > ${since})`
  const stretches = rows.map((raw) => {
    const row = IdleRow.parse(raw)
    const from = row.since > since ? row.since : since
    return { from, to: row.ended_at, ms: (row.ended_at ?? now).getTime() - from.getTime() }
  })
  const longest = stretches.filter(({ ms }) => ms >= IDLE_MIN_MS).sort((a, b) => b.ms - a.ms)[0]
  return {
    since,
    shipped: ShippedRow.parse(counted[0]).shipped,
    idle: longest ? { from: longest.from, to: longest.to } : null,
    idleNow: stretches.some(({ to }) => to === null),
  }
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
