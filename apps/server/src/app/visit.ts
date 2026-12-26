import { cameBack } from '../domains/errands/desk.ts'
import { LONG_AWAY_MS } from '../domains/team/queue-manager-wakes.ts'
import { FIRST_WINDOW_MS, VISIT_GAP_MS } from '../kernel/visit.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface VisitMarker {
  seenAt: Date
  sinceAt: Date
  /** the last time he came back after two hours or more away (the first read counts); the desk pass reads it */
  returnedAt: Date | null
}

/** The owner's visit marker (`migrations/1003_console_visit.sql`), inside one transaction. */
export interface VisitStore {
  /** null before the first visit */
  marker(): Promise<VisitMarker | null>
  save(marker: VisitMarker): Promise<void>
}

/**
 * The owner marks a visit at `now` (`POST /v1/since/visit`; no read calls this): the first visit looks back 24 hours; a mark
 * more than 30 minutes after the last one starts a new visit, whose band begins where the last one was seen; any other
 * mark only moves `seenAt`. A mark two hours or more after the last one also marks that he is back (`returnedAt`), which
 * makes the desk pass due. Answers where the band begins, whether this mark was his return (the caller starts the desk pass at
 * once), whether he was away `LONG_AWAY_MS` or more (the caller wakes the Queue Manager), and the absence it ended
 * (`awayFrom`, `awayMs`; null and 0 before the first mark), which the Console reads the head of `GET /v1/now` with.
 */
export async function registerVisit(
  uow: UnitOfWork<{ visits: VisitStore }>,
  now: Date,
): Promise<
  Result<{ since: Date; returned: boolean; longAway: boolean; awayFrom: Date | null; awayMs: number }, PortError>
> {
  return uow.run(async ({ visits }) => {
    const marker = await visits.marker()
    const sinceAt = !marker
      ? new Date(now.getTime() - FIRST_WINDOW_MS)
      : now.getTime() - marker.seenAt.getTime() > VISIT_GAP_MS
        ? marker.seenAt
        : marker.sinceAt
    const returned = cameBack(marker?.seenAt ?? null, now)
    const returnedAt = returned ? now : (marker?.returnedAt ?? null)
    await visits.save({ seenAt: now, sinceAt, returnedAt })
    const longAway = marker !== null && now.getTime() - marker.seenAt.getTime() >= LONG_AWAY_MS
    const awayFrom = marker?.seenAt ?? null
    const awayMs = awayFrom ? Math.max(0, now.getTime() - awayFrom.getTime()) : 0
    return ok({ since: sinceAt, returned, longAway, awayFrom, awayMs })
  })
}
