import type { CiModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { MINI } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'
import { MINI_PLACEMENT_SQL, miniCause } from './machine-use.ts'
import { REPO_OF_STEP } from './retro-build.ts'

/**
 * What the Throughput Manager is woken on beside the step waits: the work that stayed on the mini though another machine
 * could have taken it, how busy each step host was meanwhile, and what CI costs per shipped change. Read-only SQL; the
 * wake check and the packet read the same figures.
 */

const TIMEOUT_MS = 5_000
const DAY_MS = 24 * 3_600_000
/** Days with a shipped change the median of the seven needs before it says anything. */
const BASELINE_DAYS_NEEDED = 3

/** A step of a lead is stored under its slot run's name: the lead's prefix is not part of it. */
export const LEAD_PREFIX = '^factory-[0-9]+-[0-9]+ '

/** The causes a repo or the factory can remove. */
export const MOVABLE: ReadonlySet<string> = new Set([
  'not_admitted',
  'not_recognised',
  'no_room_or_away',
  'held_after_red',
  'waited_for_host',
])

export interface MovableStep {
  /** the project's name; null: no known project */
  repo: string | null
  step: string
  cpuHours: number
}

export interface HostBusy {
  host: string
  /** mean share of its cores busy over the minutes it served; null: no such minute says */
  busyPct: number | null
  servingMinutes: number
}

export interface MovableWork {
  /** processor hours of the last 24 hours that stayed on the mini for a removable cause */
  hours: number
  /** by hours, the most first */
  steps: MovableStep[]
  hosts: HostBusy[]
}

const RunRow = z.object({
  repo: z.string().nullable(),
  name: z.string(),
  reason: z.string().nullable(),
  why: z.string().nullable(),
  cpu_seconds: z.number().nullable(),
})

const HostRow = z.object({ host: z.string(), busy: z.number().nullable(), minutes: z.number().int() })

export async function readMovableWork(sql: SQL, now: Date): Promise<MovableWork> {
  const since = new Date(now.getTime() - DAY_MS)
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const runs: unknown[] = await tx`
      SELECT c.of AS repo,
        regexp_replace(regexp_replace(c.name, ${LEAD_PREFIX}, ''), '^' || coalesce(c.of, '') || ' ', '') AS name,
        p.reason, p.why, c.cpu_seconds
      FROM (SELECT *, ${tx.unsafe(REPO_OF_STEP)} AS of FROM factory.step_costs) c
      ${tx.unsafe(MINI_PLACEMENT_SQL)}
      WHERE c.at > ${since} AND c.at <= ${now} AND coalesce(c.host, '${tx.unsafe(MINI)}') = '${tx.unsafe(MINI)}'`
    const hosts: unknown[] = await tx`
      SELECT host, avg(busy_pct)::float8 AS busy, count(busy_pct)::int AS minutes
      FROM factory.step_host_samples
      WHERE at > ${since} AND at <= ${now} AND offering AND host <> ${MINI}
      GROUP BY host ORDER BY host`
    const steps = new Map<string, MovableStep>()
    let seconds = 0
    for (const raw of runs) {
      const run = RunRow.parse(raw)
      if (!MOVABLE.has(miniCause(run.reason, run.why))) continue
      const own = run.cpu_seconds ?? 0
      seconds += own
      const key = JSON.stringify([run.repo, run.name])
      const step = steps.get(key) ?? { repo: run.repo, step: run.name, cpuHours: 0 }
      step.cpuHours += own / 3600
      steps.set(key, step)
    }
    return {
      hours: seconds / 3600,
      steps: [...steps.values()].sort((a, b) => b.cpuHours - a.cpuHours || a.step.localeCompare(b.step)),
      hosts: hosts.map((raw) => {
        const row = HostRow.parse(raw)
        return { host: row.host, busyPct: row.busy, servingMinutes: row.minutes }
      }),
    }
  })
}

export interface CiCost {
  repo: string
  /** shipped changes of the last 24 hours */
  ships: number
  /** runner minutes per shipped change in them; null: none shipped */
  perShip: number | null
  /** the median of that figure over the seven days before; null: fewer than three of them shipped */
  median: number | null
}

/** From a `readCi` answer of the last 24 hours with seven days before. */
export function ciCostOf(repos: CiModel['repos']): CiCost[] {
  return repos.map(({ repo, windows }) => {
    const [current, ...week] = windows
    const days = week.flatMap((w) => w.minutesPerShipped ?? []).sort((a, b) => a - b)
    const mid = (days.length - 1) / 2
    return {
      repo,
      ships: current?.shipped ?? 0,
      perShip: current?.minutesPerShipped ?? null,
      median:
        days.length < BASELINE_DAYS_NEEDED
          ? null
          : ((days[Math.floor(mid)] as number) + (days[Math.ceil(mid)] as number)) / 2,
    }
  })
}
