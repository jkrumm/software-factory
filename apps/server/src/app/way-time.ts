import type { SQL } from 'bun'
import { lostSeconds } from '../domains/improve/lost.ts'
import type { Clock } from '../kernel/clock.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { readIssueSpans } from '../read/issue-spans.ts'
import { readDueWayTimes } from '../read/way-time.ts'
import type { LoopStore } from './loops/stores.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface WayTimeDeps {
  uow: UnitOfWork<{ loops: LoopStore }>
  sql: SQL
  clock: Clock
}

/** A pass writes at most this many rows, so the two weeks before the build are caught up over a few minutes. */
const ISSUES_PER_PASS = 50

/** How far back a closed Issue still gets its row: the GitHub budget and step host samples it is read from last as long. */
const BACK_MS = 14 * 86_400_000

/** Writes the `factory.way_time` row of each closed Issue that has none; how many it wrote. */
export async function recordWayTimes({ uow, sql, clock }: WayTimeDeps): Promise<Result<number, PortError>> {
  const now = clock.now()
  const due = await readDueWayTimes(sql, { since: new Date(now.getTime() - BACK_MS), limit: ISSUES_PER_PASS })
  let written = 0
  const failed: string[] = []
  for (const { issue, project, closedAt } of due) {
    // one Issue that cannot be read is named and does not hold the others back
    const spans = await readIssueSpans(sql, issue, { now }).catch((thrown: unknown) => {
      failed.push(`${issue}: ${thrown instanceof Error ? thrown.message : String(thrown)}`)
      return null
    })
    if (!spans) continue
    const lost = lostSeconds(
      spans.lost.map((s) => ({ from: new Date(s.from), to: new Date(s.to), cause: s.cause })),
    )
    const stored = await uow.run(async ({ loops }) =>
      ok(await loops.recordWayTime({ issue, project, closedAt, seconds: spans.split, lost })),
    )
    if (!stored.ok) return stored
    written++
  }
  return failed.length > 0
    ? err(portError('invalid', `${failed.length} way time(s) not read, ${written} written: ${failed[0]}`))
    : ok(written)
}
