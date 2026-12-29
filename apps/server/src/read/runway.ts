import {
  RUNWAY_PACE_DAYS,
  RUNWAY_SHIPPED_DAYS,
  type RunwayFigure,
  type RunwayDated,
  type RunwayModel,
  runwayHoursOf,
  runwayPaceOf,
  runwayRangeOf,
  type ShipSplitModel,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { type FolderRow, isReadRow } from '@software-factory/contract/plan-folder'
import { projectOf } from '../kernel/project-of.ts'
import { type HorizonOptions, readStanding } from './horizon.ts'
import { readAgentPauses } from './set-by-you.ts'
import { loadProjects } from './project-page.ts'
import { readLeadSeats } from './seats.ts'
import { readShipSplit } from './ship-split.ts'
import { windowOf } from './stats.ts'
import { readProjectTierMinutes } from './tier-minutes.ts'

/** The runway (`read runway`): the filed work over the minutes the leads deliver. A work repo is on no row, and counted only in what shipped in all (`all.shipped`, `shipped24h`). Read-only SQL. */

const DeliveredRow = z.object({ repo: z.string(), minutes: z.coerce.number() })
const MeasuringRow = z.object({ project: z.string(), key: z.string(), head: z.unknown() })

/** The ids (`row:<project>:<key>`) of the plan rows that measure: a date they wait for is a measurement's end. */
async function readMeasuring(sql: SQL): Promise<ReadonlySet<string>> {
  const rows: unknown[] = await sql`SELECT project, key, head FROM factory.plan_rows`
  return new Set(
    z
      .array(MeasuringRow)
      .parse(rows)
      .filter((row) => isReadRow((row.head ?? undefined) as FolderRow['row'] | undefined))
      .map((row) => `row:${row.project}:${row.key}`),
  )
}

/** The minutes Issues stood in `working` inside the window, by repo. */
async function deliveredIn(sql: SQL, now: Date, days: number): Promise<z.output<typeof DeliveredRow>[]> {
  const { from } = windowOf(now, days)
  const rows: unknown[] = await sql`
    SELECT i.repo, sum(extract(epoch FROM least(coalesce(t.nxt, ${now}), ${now}) - greatest(t.at, ${from}))) / 60 AS minutes
    FROM (
      SELECT x.issue_id, x.to_state, x.at, lead(x.at) OVER (PARTITION BY x.issue_id ORDER BY x.version) AS nxt
      FROM factory.issue_events x
      WHERE x.result = 'applied' AND x.issue_id IN (
        SELECT id FROM factory.issues WHERE state <> 'closed'
        UNION SELECT issue_id FROM factory.issue_events WHERE at >= ${from})) t
    JOIN factory.issues i ON i.id = t.issue_id
    WHERE t.to_state = 'working' AND t.at < ${now} AND coalesce(t.nxt, ${now}) > ${from}
    GROUP BY i.repo`
  return rows.map((raw) => DeliveredRow.parse(raw))
}

/** One counted Issue: where it stands (null: running) and its weight; null: nothing to weigh it by. */
interface Queued {
  project: string
  stands: 'ready' | 'work' | null
  minutes: number | null
}

function figureOf(input: {
  now: Date
  queued: readonly Queued[]
  /** the delivered minutes of each pace window, in the order of `RUNWAY_PACE_DAYS` */
  delivered: readonly number[]
  shipped: RunwayFigure['shipped']
}): RunwayFigure {
  const { queued } = input
  const weighed = queued.every((issue) => issue.minutes !== null)
  const minutes = weighed ? Math.round(queued.reduce((sum, issue) => sum + (issue.minutes ?? 0), 0)) : null
  const paces = RUNWAY_PACE_DAYS.map((windowDays, at) =>
    runwayPaceOf({ now: input.now, minutes, deliveredMinutes: input.delivered[at] ?? 0, windowDays }),
  )
  const days = runwayRangeOf(paces)
  const why =
    queued.length === 0
      ? 'nothing queued'
      : minutes === null
        ? 'no Issue ran in the last 7 days to weigh the work by'
        : days === null
          ? `no lead worked in the last ${Math.max(...RUNWAY_PACE_DAYS)} days`
          : null
  const standing = (stands: Queued['stands']): number => queued.filter((issue) => issue.stands === stands).length
  return {
    minutes,
    running: standing(null),
    ready: standing('ready'),
    blocked: standing('work'),
    days,
    hours: runwayHoursOf(days),
    paces,
    shipped: input.shipped,
    why,
  }
}

/** The Issues shipped per UTC day over the given projects, the last `RUNWAY_SHIPPED_DAYS`. */
function shippedOf(split: ShipSplitModel, projects: ReadonlySet<string>): RunwayFigure['shipped'] {
  const own = split.projects.filter((p) => projects.has(p.project))
  return split.days.slice(-RUNWAY_SHIPPED_DAYS).map((day) => ({
    day,
    count: own.reduce((sum, p) => {
      const cell = p.days.find((c) => c.day === day)
      return sum + (cell ? cell.planned + Object.values(cell.upkeep).reduce((a, b) => a + b, 0) : 0)
    }, 0),
  }))
}

const dateOf = (value: string | null | undefined): string | null => {
  const at = value ? Date.parse(value) : Number.NaN
  return Number.isNaN(at) ? null : new Date(at).toISOString()
}

export async function readRunway(sql: SQL, options: HorizonOptions): Promise<RunwayModel> {
  const { now } = options
  const loaded = await loadProjects(sql)
  const open = loaded.filter((p) => !p.work)
  const names = new Set(open.map((p) => p.name))
  // matched over every project, so a work repo never falls to an open one
  const projectNameOf = (repo: string | null): string | null => {
    const name = repo === null ? undefined : projectOf(loaded, repo)?.name
    return name !== undefined && names.has(name) ? name : null
  }
  const lead = (await options.seatTable?.lead().catch(() => null))?.tier ?? null
  const [{ chain, dated, standsOf, roots }, minutesOf, split, dayAgo, delivered, measuring] = await Promise.all([
    options.standing ?? readStanding(sql, options),
    readProjectTierMinutes(sql, now, lead, loaded),
    // what shipped is counted over every project, work repos too, as the headline counts it: a count names nothing of theirs
    readShipSplit(sql, { now, days: RUNWAY_SHIPPED_DAYS, projects: loaded }),
    readShipSplit(sql, { now, days: 1, projects: loaded }),
    Promise.all(RUNWAY_PACE_DAYS.map((days) => deliveredIn(sql, now, days))),
    readMeasuring(sql),
  ])

  const nodes = chain.nodes.flatMap((node) => {
    const project = projectNameOf(node.repo)
    return project === null || node.state === 'closed' ? [] : [{ node, project }]
  })
  const counted = nodes.flatMap(({ node, project }) => {
    // an Issue in the watch has shipped: its lead only waits for the check, so it is no work left and no lead's minutes
    if (node.kind !== 'issue' || node.state === 'watching') return []
    const stands = standsOf(node.id)
    return stands === null || stands === 'ready' || stands === 'work' ? [{ id: node.id, project, stands }] : []
  })
  const seats = await readLeadSeats(
    sql,
    counted.map((issue) => issue.id),
    options.seatTable,
  )
  const queued: Queued[] = counted.map((issue) => ({
    project: issue.project,
    stands: issue.stands,
    minutes: minutesOf(issue.project, seats.get(issue.id)?.tier ?? null),
  }))

  const waitOf = new Map(chain.nodes.map((node) => [node.id, node.waitReason]))
  const agentPauses = await readAgentPauses(sql)
  const waits: RunwayDated[] = nodes.flatMap(({ node, project }): RunwayDated[] => {
    const root = roots.get(node.id)
    if (!root) return []
    const about = { project, ref: node.id, title: node.title, short: node.short, by: root.ref }
    // a chat agent's own pause is not his switch
    const paused = waitOf.get(root.ref) === 'paused' && !agentPauses.has(root.ref)
    if (root.class === 'owner' || paused) {
      const kind = paused ? 'switch' : 'owner'
      return [{ ...about, kind, date: dateOf(root.gate?.nextCheck), why: root.why }]
    }
    if (root.class === 'gate' && root.gate?.kind === 'date')
      return [
        {
          ...about,
          // a row's own date is its plan's start; a measuring row's is its measurement's end
          kind: measuring.has(node.id)
            ? 'measurement_end'
            : root.ref === node.id && node.id.startsWith('row:')
              ? 'plan_start'
              : 'date',
          date: dateOf(root.gate.nextCheck ?? root.gate.ref),
          why: root.why,
        },
      ]
    // a day wait on a blocker still open: its date is not set until the blocker closes
    return root.class === 'work' && node.kind === 'issue' && dated.has(node.id)
      ? [{ ...about, kind: 'date', date: null, why: 'a day wait that starts when its blocker closes' }]
      : []
  })
  waits.sort(
    (a, b) => (a.date ?? '9').localeCompare(b.date ?? '9') || a.ref.localeCompare(b.ref, 'en', { numeric: true }),
  )

  const minutesBy = (project: string | null): number[] =>
    delivered.map((rows) =>
      rows.reduce((sum, row) => {
        const own = projectNameOf(row.repo)
        return own !== null && (project === null || own === project) ? sum + row.minutes : sum
      }, 0),
    )
  const yours = waits.filter((one) => one.kind === 'owner')
  return {
    at: now.toISOString(),
    queueRead: (options.queue ?? null) !== null,
    shipped24h: dayAgo.projects.reduce(
      (sum, p) => sum + p.planned + Object.values(p.upkeep).reduce((a, b) => a + b, 0),
      0,
    ),
    all: figureOf({
      now,
      queued,
      delivered: minutesBy(null),
      shipped: shippedOf(split, new Set(loaded.map((p) => p.name))),
    }),
    behindYou: { issues: yours.length, items: new Set(yours.map((one) => one.by)).size },
    projects: [...names].sort().map((project) => ({
      project,
      ...figureOf({
        now,
        queued: queued.filter((issue) => issue.project === project),
        delivered: minutesBy(project),
        shipped: shippedOf(split, new Set([project])),
      }),
    })),
    dated: waits,
  }
}
