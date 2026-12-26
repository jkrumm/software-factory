import type { AccountsView, GithubHour, NowLimit, NowModel, NowWindow } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { PortError, Result } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { boundedRead } from './bounded.ts'
import { readGithubBudget } from './github-budget.ts'
import { type AwayFacts, type HeadFacts, headOf } from './now-head.ts'
import { datesOf, type DateFacts } from './now-dates.ts'
import { readHealedRegressions, readIncidents, readOpenRegressions } from './production.ts'
import { shippedSince } from './ship-split.ts'

/** The stored facts behind `NowModel.head` and `NowModel.dates`, each source failing alone and saying so in the log. */

export interface NowFactSources {
  sql: SQL
  /** the accounts as the package judges them, with the offers that run; absent: no account dates */
  accounts?: (() => Promise<Result<AccountsView, PortError>>) | undefined
  /** the cure of the standing limit (`app/next-cure.ts`); absent: none is said */
  cure?: ((now: Date, named: (repo: string) => boolean) => Promise<HeadFacts['cure']>) | undefined
  /** the owner's time zone; default: the host's */
  zone?: string | undefined
}

/** An absence older than this is told as this long. */
const AWAY_MAX_MS = 31 * 86_400_000

const TIMEOUT_MS = 5_000

async function orLog<T>(what: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    reportLine('warn', `the now read has no ${what}: ${String(error)}`, 'read.now_part_failed', { part: what })
    return null
  }
}

async function visitedAt(sql: SQL): Promise<Date | null> {
  const rows: unknown[] = await sql`SELECT seen_at FROM factory.console_visit`
  return rows[0] === undefined ? null : z.object({ seen_at: z.date() }).parse(rows[0]).seen_at
}

/** What came out and what broke since `since`; `rowOf`: the product of a repo, '' for a work repo's, null for no project. */
async function readAway(sql: SQL, since: Date, rowOf: (repo: string) => string | null): Promise<AwayFacts> {
  const [closed, incidents, regressions, healed] = await Promise.all([
    shippedSince(sql, since),
    readIncidents(sql, since),
    readOpenRegressions(sql),
    readHealedRegressions(sql, since),
  ])
  const began = <T extends { at: Date }>(rows: readonly T[]) => rows.filter((row) => row.at >= since)
  // an Issue that is both an incident and a regression broke once
  const open = new Map<string, { repo: string; at: Date }>()
  for (const row of [...began(incidents).filter((one) => one.open), ...began(regressions)]) open.set(row.issue_id, row)
  const repaired = new Set(
    [
      ...began(incidents).filter((one) => !one.open && (one.outcome === 'done' || one.outcome === 'healed')),
      ...began(healed),
    ]
      .map((row) => row.issue_id)
      .filter((id) => !open.has(id)),
  )
  return {
    since,
    shipped: closed.filter((issue) => rowOf(issue.repo) !== null).length,
    open: [...open.values()].toSorted((a, b) => b.at.getTime() - a.at.getTime()).map((row) => rowOf(row.repo) || null),
    repaired: repaired.size,
  }
}

const GateRow = z.object({ due: z.date() })

async function readGates(sql: SQL, now: Date): Promise<DateFacts['gates']> {
  const rows = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const found: unknown[] = await tx`
      SELECT g.due FROM factory.planning_gates g JOIN factory.issues i ON i.id = g.issue_id AND i.state <> 'closed'
      WHERE g.kind = 'owner' AND g.passed_at IS NULL AND g.default_answer IS NOT NULL AND g.due > ${now}
      ORDER BY g.due LIMIT 50`
    return found
  })
  return rows.map((raw) => GateRow.parse(raw))
}

export interface NowFactsInput {
  now: Date
  window: NowWindow
  aheadMs: number
  /** where the absence began that a visit mark ended; absent: the absence still running, from the last mark */
  since?: Date | undefined
  limit: NowLimit | null
  rowOf: ((repo: string) => string | null) | null
  dated: DateFacts['dated']
}

export async function readHeadAndDates(
  sources: NowFactSources,
  { now, aheadMs, since, limit, rowOf, dated }: NowFactsInput,
): Promise<Pick<NowModel, 'head' | 'dates'>> {
  const { sql } = sources
  // the host's zone is his (`hostTimeZone` of the capacity domain, which `read/` may not import)
  const zone = sources.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const [away, accounts, github, gates, cure] = await Promise.all([
    orLog('away', async () => {
      const from = since ?? (await visitedAt(sql))
      if (!from || !rowOf || from > now) return null
      return readAway(sql, new Date(Math.max(from.getTime(), now.getTime() - AWAY_MAX_MS)), rowOf)
    }),
    orLog('accounts', async () => {
      const view = await sources.accounts?.()
      if (view && !view.ok) throw new Error(view.error.detail)
      return view?.value ?? null
    }),
    orLog('github', (): Promise<GithubHour[]> => readGithubBudget(sql, now)),
    orLog('gates', () => readGates(sql, now)),
    sources.cure && limit && rowOf
      ? orLog('cure', async () => ({ of: await sources.cure?.(now, (repo) => Boolean(rowOf(repo))) })).then((read) =>
          read ? (read.of ?? null) : ('unread' as const),
        )
      : Promise.resolve('unread' as const),
  ])
  const dates = datesOf({ now, aheadMs, zone, accounts, github: github ?? [], gates: gates ?? [], dated })
  return { head: headOf({ now, zone, away, limit, cure, dates }), dates }
}
