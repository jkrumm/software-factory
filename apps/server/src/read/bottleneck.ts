import { LEND_ASK_QUIET_DAYS } from '@software-factory/contract'
import { MAX_LEADS } from '@software-factory/contract/project'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { SampleSet } from '../domains/improve/limit-hour.ts'
import { placesOf } from '../kernel/places.ts'
import { boundedRead } from './bounded.ts'
import type { CLASSES } from './throughput.ts'
import { setsOf } from './limit-hours.ts'
import { loadProjects } from './project-page.ts'

const TIMEOUT_MS = 5_000
const DAY_MS = 86_400_000
/** Lending's record and the hour it missed are read this far back. */
const LENT_DAYS = 30
const MISSED_DAYS = 14

const Int = z.coerce.number().int()
const ClassRow = z.object({ class: z.string(), cpu_ms: z.coerce.number(), mib: z.coerce.number(), minutes: Int })

/** How each kind of work reads; `unseen` is busy CPU that no process holds. */
const CLASS_WORDS = {
  lead: 'Agents',
  step: 'Checks and builds',
  tenant: 'Products that run there',
  factory: 'The factory itself',
  system: 'macOS',
  owner: 'You',
  other: 'Other processes',
  unseen: 'Not in any process',
} satisfies Record<(typeof CLASSES)[number], string>

const round = (value: number, decimals: number): number => Math.round(value * 10 ** decimals) / 10 ** decimals

/**
 * The mean cores or GB each kind of work held in `[from, to)`, the most first: from the minute samples, and for a time
 * whose samples are gone from the hourly sums.
 */
export async function readClasses(
  sql: SQL,
  { from, to, unit }: { from: Date; to: Date; unit: 'cores' | 'GB' },
): Promise<{ name: string; value: number }[]> {
  const rows = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const samples: unknown[] = await tx`
      WITH m AS (SELECT count(DISTINCT at) AS minutes FROM factory.host_class_samples WHERE at >= ${from} AND at < ${to})
      SELECT class, coalesce(sum(cpu_ms), 0) AS cpu_ms, sum(footprint_mib) AS mib, max(m.minutes) AS minutes
      FROM factory.host_class_samples, m WHERE at >= ${from} AND at < ${to} GROUP BY class`
    if (samples.length > 0) return samples
    // one row per repo and tenant of a class: an hour's sampled minutes are its longest row's, for every class
    const hours: unknown[] = await tx`
      WITH h AS (
        SELECT hour, class, cpu_seconds, mib_minutes, max(minutes) OVER (PARTITION BY hour) AS sampled
        FROM factory.host_class_hours WHERE hour >= ${from} AND hour < ${to}),
      m AS (SELECT sum(sampled) AS minutes FROM (SELECT DISTINCT hour, sampled FROM h) each_hour)
      SELECT class, sum(cpu_seconds) * 1000 AS cpu_ms, sum(mib_minutes) AS mib, max(m.minutes) AS minutes
      FROM h, m GROUP BY class`
    return hours
  })
  return z
    .array(ClassRow)
    .parse(rows)
    .filter((row) => row.minutes > 0)
    .map((row) => ({
      name: (CLASS_WORDS as Partial<Record<string, string>>)[row.class] ?? row.class,
      value:
        unit === 'cores' ? round(row.cpu_ms / 1000 / (row.minutes * 60), 1) : round(row.mib / row.minutes / 1024, 1),
    }))
    .filter((row) => row.value > 0)
    .toSorted((a, b) => b.value - a.value || a.name.localeCompare(b.name))
}

const MergeRow = z.object({ merges: Int, hold: z.coerce.number().nullable(), wait: z.coerce.number().nullable() })

/** The merge windows of a project in the day before `to`. */
export async function readMergeFigures(
  sql: SQL,
  project: string,
  to: Date,
): Promise<{ checkMinutes: number | null; merges: number; waitMinutes: number | null }> {
  const [raw] = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const rows: unknown[] = await tx`
      SELECT count(*) AS merges,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM released_at - acquired_at) / 60) AS hold,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM acquired_at - requested_at) / 60) AS wait
      FROM factory.merge_windows
      WHERE project = ${project} AND released_at >= ${new Date(to.getTime() - DAY_MS)} AND released_at < ${to}
        AND exit_code = 0 AND acquired_at IS NOT NULL`
    return rows
  })
  const row = MergeRow.parse(raw)
  return {
    merges: row.merges,
    checkMinutes: row.hold === null ? null : round(row.hold, 1),
    waitMinutes: row.wait === null ? null : round(row.wait, 1),
  }
}

const SpanRow = z.object({ s: z.date(), e: z.date() })

/** The hosted jobs that ran in `[from, to)`, each cut to it. */
export async function readCiSpans(sql: SQL, from: Date, to: Date): Promise<{ s: Date; e: Date }[]> {
  const rows = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const spans: unknown[] = await tx`
      SELECT greatest((span ->> 0)::timestamptz, ${from}) AS s, least((span ->> 1)::timestamptz, ${to}) AS e
      FROM factory.ci_runs r, jsonb_array_elements(r.job_spans) AS span
      WHERE r.finished_at > ${from} AND NOT coalesce(r.self_hosted, false)
        AND (span ->> 0)::timestamptz < ${to} AND (span ->> 1)::timestamptz > ${from}`
    return spans
  })
  return z.array(SpanRow).parse(rows)
}

export interface PlacesFacts {
  places: number
  ruled: number
  by: 'your project file' | 'you' | 'the orchestrator' | 'its merge window'
  override: { places: number; until: string } | null
  /** the newest look at what waits; null: none is stored */
  sample: SampleSet | null
  max: number
}

export const PlacesOverrideRow = z.object({ places: Int, until: z.date(), by: z.string() })

/**
 * The places in force in a project and who set the figure: the unexpired override, else the count, else `leads:`. Limits
 * and the list of every product's places (`product-places.ts`) both say this one.
 */
export function placesFigure(
  stored: Parameters<typeof placesOf>[0],
  counted: number | undefined,
  override: z.infer<typeof PlacesOverrideRow> | null,
): Pick<PlacesFacts, 'places' | 'by'> {
  const automatic = placesOf(stored, counted === undefined ? undefined : { count: counted })
  const places = override?.places ?? automatic ?? stored.leads
  if (override) return { places, by: override.by === 'orchestrator' ? 'the orchestrator' : 'you' }
  return { places, by: places < stored.leads ? 'its merge window' : 'your project file' }
}

/** A project's places, who set the figure in force, and what waits for them; null: no such project or no places. */
export async function readPlaces(sql: SQL, project: string, now: Date): Promise<PlacesFacts | null> {
  const stored = (await loadProjects(sql)).find((one) => one.name === project)
  if (!stored) return null
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const [count] = (await tx`SELECT places FROM factory.repo_places WHERE project = ${project}`) as unknown[]
    const [raw] = (await tx`
      SELECT places, until, by FROM factory.queue_places WHERE project = ${project} AND until > ${now}`) as unknown[]
    const samples: unknown[] = await tx`
      SELECT at, kind, project, first_count, any_count FROM factory.wait_samples
      WHERE at = (SELECT max(at) FROM factory.wait_samples WHERE at > ${new Date(now.getTime() - 30 * 60_000)})`
    const override = raw ? PlacesOverrideRow.parse(raw) : null
    const counted = count ? z.object({ places: Int }).parse(count).places : undefined
    const [set] = setsOf(samples, [])
    return {
      ...placesFigure(stored.stored, counted, override),
      ruled: stored.stored.leads,
      override: override && { places: override.places, until: override.until.toISOString() },
      sample: set ?? null,
      max: MAX_LEADS,
    }
  })
}

const SwitchRow = z.object({ project: z.string(), lending: z.boolean(), by: z.string(), at: z.date() })
const BroughtRow = z.object({ project: z.string(), stretches: Int, hours: z.coerce.number() })
const MissedRow = z.object({ at: z.date(), waiting: Int })

export interface LendFacts {
  on: boolean
  since: string | null
  /** who set the switch in force; null: never set */
  by: 'you' | 'the orchestrator' | null
  ask: boolean
  brought: { stretches: number; hours: number }
  missed: { at: string; waiting: number } | null
  /** the other projects whose own switch is on */
  elsewhere: { project: string; since: string; stretches: number; hours: number }[]
}

/** The lending switch of a project, what it brought, and the hour it missed while off. */
export async function readLend(sql: SQL, project: string, now: Date): Promise<LendFacts> {
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const rows: unknown[] = await tx`SELECT project, lending, by, at FROM factory.queue_lending`
    const switches = new Map(
      z
        .array(SwitchRow)
        .parse(rows)
        .map((row) => [row.project, row]),
    )
    const lent: unknown[] = await tx`
      SELECT project, count(*) AS stretches,
        coalesce(sum(extract(epoch FROM coalesce(ended_at, ${now}) - at) / 3600), 0) AS hours
      FROM factory.machine_changes
      WHERE key LIKE 'queue lend:%' AND at >= ${new Date(now.getTime() - LENT_DAYS * DAY_MS)} GROUP BY project`
    const brought = new Map(
      z
        .array(BroughtRow)
        .parse(lent)
        .map((row) => [row.project, { stretches: row.stretches, hours: round(row.hours, 1) }]),
    )
    const none = { stretches: 0, hours: 0 }
    const all = switches.get('')
    const row = switches.get(project)
    // the owner's off for all stands over the orchestrator's off for one project: that answered nothing for him
    const repeated =
      row && !row.lending && row.by === 'orchestrator' && all && !all.lending && all.by !== 'orchestrator'
    const own = repeated ? all : (row ?? all)
    const on = own?.lending ?? false
    const by = own && (own.by === 'orchestrator' ? 'the orchestrator' : 'you')
    // only his own No quiets the question: the orchestrator switching lending off answers nothing for him
    const quiet = by === 'you' && now.getTime() - (own?.at.getTime() ?? 0) < LEND_ASK_QUIET_DAYS * DAY_MS
    let missed: LendFacts['missed'] = null
    if (!on) {
      const [worst] = (await tx`
        SELECT at, sum(first_count) AS waiting FROM factory.wait_samples
        WHERE project = ${project} AND kind IN ('claim', 'lane')
          AND at >= ${new Date(now.getTime() - MISSED_DAYS * DAY_MS)}
        GROUP BY at ORDER BY sum(first_count) DESC, at DESC LIMIT 1`) as unknown[]
      const row = worst ? MissedRow.parse(worst) : null
      if (row && row.waiting > 0) missed = { at: row.at.toISOString(), waiting: row.waiting }
    }
    return {
      on,
      since: own?.at.toISOString() ?? null,
      by: by ?? null,
      ask: !on && !quiet,
      brought: brought.get(project) ?? none,
      missed,
      elsewhere: [...switches.values()]
        .filter((row) => row.lending && row.project !== '' && row.project !== project)
        .map((row) => ({
          project: row.project,
          since: row.at.toISOString(),
          ...(brought.get(row.project) ?? none),
        }))
        .toSorted((a, b) => a.project.localeCompare(b.project)),
    }
  })
}
