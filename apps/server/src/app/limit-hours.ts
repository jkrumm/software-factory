import { LIMIT_HOURS, type LimitCorrectBody, type LimitHourView } from '@software-factory/contract'
import type { SQL } from 'bun'
import { JUDGE_AFTER_MS, judgeHour, type LimitStore } from '../domains/improve/limit-hour.ts'
import type { Clock } from '../kernel/clock.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { readDueHours, readHourInput, readLimitHour, readLimitHours } from '../read/limit-hours.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface LimitHoursDeps {
  uow: UnitOfWork<{ limits: LimitStore }>
  sql: SQL
  clock: Clock
  /** the hosted jobs at once the account allows */
  ciCapJobs: number
}

/** A pass judges at most this many hours, so a long gap is caught up over a few minutes. */
const HOURS_PER_PASS = 24

export type LimitError = { kind: 'hour_not_over' }

/** The limit of each hour: judged by the rule once, corrected by hand beside it. */
export function limitHours({ uow, sql, clock, ciCapJobs }: LimitHoursDeps) {
  return {
    /** Judges the hours that are due, oldest first; how many it stored. */
    async judgeDue(): Promise<Result<number, PortError>> {
      const due = await readDueHours(sql, { now: clock.now(), limit: HOURS_PER_PASS, afterMs: JUDGE_AFTER_MS })
      for (const hour of due) {
        const verdict = judgeHour(await readHourInput(sql, hour, ciCapJobs))
        const stored = await uow.run(async ({ limits }) => ok(await limits.storeVerdict(hour, verdict)))
        if (!stored.ok) return stored
      }
      return ok(due.length)
    },

    async list(hours: number = LIMIT_HOURS): Promise<{ hours: number; readAt: string; limits: LimitHourView[] }> {
      const now = clock.now()
      return { hours, readAt: now.toISOString(), limits: await readLimitHours(sql, { now, hours }) }
    },

    async uncorrect(hour: Date): Promise<Result<LimitHourView, LimitError | PortError>> {
      if (hour.getTime() + 3_600_000 > clock.now().getTime()) return err({ kind: 'hour_not_over' as const })
      const stored = await uow.run(async ({ limits }) => ok(await limits.uncorrect(hour)))
      return stored.ok ? ok(await readLimitHour(sql, hour)) : stored
    },

    async correct(
      hour: Date,
      body: LimitCorrectBody,
      by: string,
    ): Promise<Result<LimitHourView, LimitError | PortError>> {
      const at = clock.now()
      if (hour.getTime() + 3_600_000 > at.getTime()) return err({ kind: 'hour_not_over' as const })
      const stored = await uow.run(async ({ limits }) => ok(await limits.correct(hour, { ...body, by, at })))
      return stored.ok ? ok(await readLimitHour(sql, hour)) : stored
    },
  }
}

export type LimitHours = ReturnType<typeof limitHours>
