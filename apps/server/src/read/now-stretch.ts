import { FAULT_WORK_NAME, type LimitKind, type NowModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import { reportLine } from '../kernel/telemetry.ts'
import { readStateIntervals } from './flow-trend.ts'
import { readLimitKinds } from './limit-hours.ts'
import { meansOf } from './now-means.ts'
import { readIncidents } from './production.ts'
import { issueNumberOf } from './sessions.ts'
import { shippedSince } from './ship-split.ts'
import { plain } from './words.ts'

/** The figures of a stretch of hours behind `GET /v1/now?from=&to=`: each source fails alone and says so in the log. */

export interface Stretch {
  from: Date
  /** no later than the reading */
  to: Date
}

/** Per row of the page (a product, or '' for the rest); null: not read. */
export interface StretchFigures {
  atWork: Map<string, number> | null
  proving: Map<string, number> | null
  queued: Map<string, number> | null
  shipped: Map<string, number> | null
  /** the limit of most of its judged hours; null: none was judged, or not read */
  limit: LimitKind | null
  broke: NonNullable<NowModel['stretch']>['broke']
}

/** What of `readProductRows` this needs. */
interface Rows {
  rowOf: (repo: string) => string | null
}

const BROKE_MAX = 20

async function orLog<T>(what: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    reportLine('warn', `the now read has no ${what} of the stretch: ${String(error)}`, 'read.now_part_failed', {
      part: what,
    })
    return null
  }
}

/** The means per row, rounded so that the rows add up to the rounded mean of all: the largest remainders get one more. */
function apportion(means: ReadonlyMap<string, number>): Map<string, number> {
  const rows = [...means].map(([row, mean]) => ({ row, n: Math.floor(mean), rest: mean - Math.floor(mean) }))
  const whole = Math.round([...means.values()].reduce((sum, mean) => sum + mean, 0))
  let left = whole - rows.reduce((sum, row) => sum + row.n, 0)
  for (const row of rows.toSorted((a, b) => b.rest - a.rest || a.row.localeCompare(b.row))) {
    if (left <= 0) break
    row.n += 1
    left -= 1
  }
  return new Map(rows.map((row) => [row.row, row.n]))
}

/** The kind most of the hours were held by; of two as frequent, the one that held later. */
function mostKind(kinds: readonly LimitKind[]): LimitKind | null {
  const hours = new Map<LimitKind, number>()
  for (const kind of kinds) if (kind !== 'unknown') hours.set(kind, (hours.get(kind) ?? 0) + 1)
  let most: LimitKind | null = null
  for (const kind of kinds) {
    const held = hours.get(kind)
    if (held !== undefined && held >= (most === null ? 0 : (hours.get(most) ?? 0))) most = kind
  }
  return most
}

export async function readStretch(
  sql: SQL,
  { rows, now, from, to }: Stretch & { rows: Promise<Rows>; now: Date },
): Promise<StretchFigures> {
  const bucket = { from: from.getTime(), to: to.getTime(), running: false }
  const [means, shipped, kinds, broke] = await Promise.all([
    orLog('work', async () => {
      const [{ rowOf }, intervals] = await Promise.all([rows, readStateIntervals(sql, { now, origin: from })])
      const of = (states: readonly string[]) => {
        const byRow = Map.groupBy(
          intervals.filter((interval) => states.includes(interval.state)),
          (interval) => rowOf(interval.repo) ?? '',
        )
        return apportion(new Map([...byRow].map(([row, mine]) => [row, meansOf([bucket], mine)[0] ?? 0])))
      }
      return { atWork: of(['working']), proving: of(['watching']), queued: of(['queued', 'settling']) }
    }),
    orLog('shipped', async () => {
      const [{ rowOf }, closed] = await Promise.all([rows, shippedSince(sql, from)])
      const counts = new Map<string, number>()
      for (const issue of closed) {
        // a stretch that reaches the reading holds what is stamped after it, as the clock's last bucket does
        if (issue.at >= to && to < now) continue
        const row = rowOf(issue.repo)
        if (row !== null) counts.set(row, (counts.get(row) ?? 0) + 1)
      }
      return counts
    }),
    orLog('limit', () => readLimitKinds(sql, from, to)),
    orLog('outages', async () => {
      const [{ rowOf }, incidents] = await Promise.all([rows, readIncidents(sql, from)])
      return incidents
        .filter((one) => one.unreachable && one.at < to && (one.at >= from || one.open))
        .flatMap((one) => {
          const row = rowOf(one.repo)
          if (row === null) return []
          const named = row !== ''
          return [
            {
              at: one.at.toISOString(),
              words: named ? plain(one.title ?? `${row} broke`, 120) : `${FAULT_WORK_NAME} broke`,
              issue: named ? issueNumberOf(one.issue_id) : null,
            },
          ]
        })
        .slice(0, BROKE_MAX)
    }),
  ])
  return {
    atWork: means?.atWork ?? null,
    proving: means?.proving ?? null,
    queued: means?.queued ?? null,
    shipped,
    limit: mostKind(kinds ?? []),
    broke,
  }
}
