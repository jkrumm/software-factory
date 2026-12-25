import type { MergeLines } from '../domains/improve/ports.ts'
import { limitNow, type LimitNowStore, nextStretch, STRETCH_KEEP_MS } from '../domains/improve/limit-now.ts'
import type { SQL } from 'bun'
import type { Clock } from '../kernel/clock.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { readNowInput } from '../read/limit-now.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface LimitNowDeps {
  uow: UnitOfWork<{ limits: LimitNowStore }>
  sql: SQL
  clock: Clock
  mergeLines: MergeLines
}

/** One look at what holds the factory back now, stored; its line says what it found. */
export async function limitNowLook({ uow, sql, clock, mergeLines }: LimitNowDeps): Promise<Result<string, PortError>> {
  const now = clock.now()
  const [input, lines] = await Promise.all([readNowInput(sql, now), mergeLines.lines()])
  const look = limitNow({ ...input, now, lines: lines.ok ? lines.value : null })
  const stored = await uow.run(async ({ limits }) => {
    const { takeover, stretch } = nextStretch(await limits.openStretch(), look, now)
    await limits.saveStretch(stretch, { takeover, keepFrom: new Date(now.getTime() - STRETCH_KEEP_MS) })
    return ok(takeover ? stretch.kind : null)
  })
  if (!stored.ok) return stored
  const taken = stored.value ? `limit now: ${stored.value}` : ''
  return ok([taken, lines.ok ? '' : `merge lines not read: ${lines.error.detail}`].filter(Boolean).join(', '))
}
