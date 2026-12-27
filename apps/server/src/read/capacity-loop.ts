import type { SQL } from 'bun'
import * as z from 'zod'
import type { CapacityLoopModel } from '@software-factory/contract'
import { StepDefaults } from '@software-factory/contract/project'
import { BENCH_LOOKBACK_MS, type LedgerEvent, ledgerFor, standingOf } from '../kernel/remote-bench.ts'
import { LEGACY_HOST, MINI, type RemoteOffer, stayReason, stepRuleOf, unnamedStep } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'
import { queuedHours } from './queue-time.ts'
import { countedFrom, epochNote } from '../kernel/epoch.ts'
import { EDGE_NEED_DAYS, notNeededShare, stopsEdges } from '../kernel/edge-need.ts'
import { readEdgeNeed } from './edge-need.ts'
import { readLeadCosts } from './lead-costs.ts'
import { REPO_OF_STEP } from './retro-build.ts'
import { windowOf } from './stats.ts'

/** The settings in force that the capacity loop tunes; the server hands them over from the settings it holds. */
export type CapacityConstants = CapacityLoopModel['constants']

const TOP = 8
const NEWEST_REAPED = 5
const DAY_MS = 24 * 3_600_000

const Day = z.object({ day: z.string(), v: z.coerce.number().nullable() })
const Total = z.object({ v: z.coerce.number().nullable() })

/** The edges the factory added over the window, whether they were needed, per source and in all. */
async function edgesOf(tx: SQL, window: { from: Date; to: Date }): Promise<CapacityLoopModel['edges']> {
  const need = await readEdgeNeed(tx, window)
  // `stopped` is what the loops decide: over the last `EDGE_NEED_DAYS` ending with the window, not over the days asked for
  const deciding = await readEdgeNeed(tx, {
    from: new Date(window.to.getTime() - EDGE_NEED_DAYS * DAY_MS),
    to: window.to,
  })
  const stopped = (source: string) => stopsEdges(deciding.find((n) => n.source === source))
  const total = need.reduce((sum, n) => ({ needed: sum.needed + n.needed, notNeeded: sum.notNeeded + n.notNeeded }), {
    needed: 0,
    notNeeded: 0,
  })
  return {
    notNeededShare: notNeededShare(total),
    bySource: need.map((n) => ({ ...n, notNeededShare: notNeededShare(n), stopped: stopped(n.source) })),
  }
}

const DeclaredDefaults = z.object({ project: z.string(), defaults: StepDefaults })
const DeclaredStep = z.object({
  project: z.string(),
  kind: z.string(),
  step: z.object({
    needs: z.array(z.string()).default([]),
    remote: z.boolean().optional(),
    dockerfile: z.string().optional(),
    make: z.string().optional(),
    carry: z.array(z.string()).default([]),
  }),
})
const RanRow = z.object({ name: z.string(), project: z.string().nullable() })
const NewestPlacement = z.object({ name: z.string(), reason: z.string(), why: z.string().nullable() })
const LedgerRow = z.object({
  name: z.string(),
  at: z.coerce.date(),
  disagreed: z.boolean(),
  host: z.string(),
  wrote: z.array(z.string()).nullish(),
  offline: z.string().nullish(),
  tests: z.array(z.string()).nullable(),
  image_revision: z.number().nullable(),
  branch: z.string().nullable(),
})

/**
 * Where each step of the admitted projects stands off the mini: the declared steps, every other name that ran in the window,
 * and what their ledger shows (`standingOf`). A step that cannot leave the mini says why: its need, its `remote: false`, or
 * what its newest run said when it was never weighed for a host (the placement reason `stays`). Null: no project is admitted.
 */
async function standingsOf(
  tx: SQL,
  input: { now: Date; from: Date; projects: readonly string[]; box: readonly string[] },
): Promise<NonNullable<CapacityLoopModel['stepStandings']> | null> {
  if (input.projects.length === 0) return null
  const declared = (
    await tx`
      SELECT p.name AS project, s.key AS kind, s.value AS step
      FROM factory.planning_projects p, jsonb_each(coalesce(p.project -> 'steps', '{}'::jsonb)) AS s`
  )
    .map((raw: unknown) => DeclaredStep.parse(raw))
    .filter((row: z.infer<typeof DeclaredStep>) => input.projects.includes(row.project))
  const ledger = (
    await tx`
      SELECT name, at, coalesce(disagreed, false) AS disagreed,
        CASE WHEN disagreed THEN coalesce(disagreed_with, ${LEGACY_HOST}) ELSE host END AS host,
        CASE WHEN disagreed THEN disagreement->'wrote' END AS wrote,
        CASE WHEN disagreed THEN disagreement->>'offline' END AS offline,
        CASE WHEN disagreed THEN (disagreement->>'imageRevision')::int END AS image_revision,
        CASE WHEN disagreed THEN jsonb_path_query_array(disagreement, '$.tests[*].name') END AS tests,
        CASE WHEN disagreed THEN branch END AS branch
      FROM factory.step_costs
      WHERE at >= ${new Date(input.now.getTime() - BENCH_LOOKBACK_MS)}
        AND (disagreed OR (host <> ${MINI} AND exit_code = 0))`
  ).map((raw: unknown) => LedgerRow.parse(raw))
  // every name that ran in the window, with the project that owns its directory
  const ran = (
    await tx`
      SELECT DISTINCT c.name, p.name AS project
      FROM factory.step_costs c LEFT JOIN factory.planning_projects p ON p.repo = c.repo
      WHERE c.at >= ${input.from} AND c.at < ${input.now}`
  ).map((raw: unknown) => RanRow.parse(raw))
  const newest = new Map<string, z.infer<typeof NewestPlacement>>(
    (
      await tx`
        SELECT DISTINCT ON (name) name, reason, why FROM factory.step_placements
        WHERE at >= ${input.from} AND at < ${input.now} ORDER BY name, at DESC, id DESC`
    ).map((raw: unknown) => {
      const row = NewestPlacement.parse(raw)
      return [row.name, row] as const
    }),
  )
  // the `steps.defaults` each file states: a step it does not name takes them
  const defaultsOf = new Map<string, z.infer<typeof StepDefaults>>(
    (
      await tx`
      SELECT p.name AS project, p.project -> 'stepDefaults' AS defaults
      FROM factory.planning_projects p
      WHERE p.project -> 'stepDefaults' IS NOT NULL`
    )
      .map((raw: unknown) => DeclaredDefaults.parse(raw))
      .map((row: z.infer<typeof DeclaredDefaults>): [string, z.infer<typeof StepDefaults>] => [
        row.project,
        row.defaults,
      ]),
  )
  const stepsOf = (project: string) =>
    Object.fromEntries(
      declared
        .filter((row: z.infer<typeof DeclaredStep>) => row.project === project)
        .map((row: z.infer<typeof DeclaredStep>) => [row.kind, row.step]),
    )
  // by name: the declared steps, then the names that ran or have a ledger of their own
  const steps = new Map<string, { project: string; kind: string; step: z.infer<typeof DeclaredStep>['step'] }>(
    declared.map((row: z.infer<typeof DeclaredStep>) => [`${row.project} ${row.kind}`, row]),
  )
  for (const { name, project: owner } of [
    ...ran,
    ...ledger.map((e: z.infer<typeof LedgerRow>) => ({ name: e.name, project: null })),
  ]) {
    const project = owner ?? name.split(' ')[0] ?? ''
    if (!steps.has(name) && input.projects.includes(project))
      steps.set(name, {
        project,
        kind: name.slice(name.lastIndexOf(' ') + 1),
        step:
          stepRuleOf(project, stepsOf(project), name, false, defaultsOf.get(project)) ??
          unnamedStep(stepsOf(project), defaultsOf.get(project)),
      })
  }
  return [...steps]
    .map(([name, row]) => {
      const { step } = row
      const stays = stayReason({ key: name, kind: row.kind, step, pinnedHere: false })
      if (stays !== null) return { step: name, state: 'mini-only' as const, why: stays }
      const last = newest.get(name)
      if (last?.reason === 'stays') return { step: name, state: 'mini-only' as const, why: last.why ?? 'it never left' }
      if (stepRuleOf(row.project, stepsOf(row.project), name) === undefined)
        return {
          step: name,
          state: 'mini-only' as const,
          why: `not named \`<project> <step>\`, so no host is asked for it`,
        }
      const events: LedgerEvent[] = ledger
        .filter((e: z.infer<typeof LedgerRow>) => e.name === name)
        .map((e: z.infer<typeof LedgerRow>) => ({
          at: e.at,
          host: e.host,
          kind: e.disagreed ? ('disagreed' as const) : ('green' as const),
          ...(e.wrote ? { wrote: e.wrote } : {}),
          ...(e.offline ? { offline: e.offline } : {}),
          ...(e.branch ? { branch: e.branch } : {}),
          ...(e.tests?.length ? { tests: e.tests } : {}),
          ...(e.image_revision === null ? {} : { imageRevision: e.image_revision }),
        }))
      return {
        step: name,
        ...standingOf({
          declared: step.remote === true,
          events: ledgerFor(events, input.box.includes(row.project)),
          now: input.now,
        }),
      }
    })
    .toSorted((a: { step: string }, b: { step: string }) => a.step.localeCompare(b.step))
}

const Stats = {
  waits: z.coerce.number().int(),
  total: z.coerce.number(),
  p50: z.coerce.number().nullable(),
  p90: z.coerce.number().nullable(),
  max: z.coerce.number().nullable(),
}
const Reason = z.enum(['slots', 'memory', 'swap', 'load', 'unsized', 'line', 'cores', 'class'])
const ReasonStatsRow = z.object({ reason: Reason, ...Stats })
const RepoReasonStatsRow = z.object({ repo: z.string(), reason: Reason, ...Stats })
const RepoStatsRow = z.object({ repo: z.string(), ...Stats })
const PlacementCountRow = z.object({
  runs: z.coerce.number().int(),
  placements: z.coerce.number().int(),
  running: z.coerce.number().int(),
})
const MedianRunsRow = z.object({ median: z.coerce.number().nullable(), runs: z.coerce.number().int() })
const PhaseRow = z.object({
  phase: z.string(),
  runs: z.coerce.number().int(),
  median_ms: z.coerce.number(),
  total_ms: z.coerce.number(),
})

/**
 * What the capacity loop did over the last `days` days, all computed in SQL over the window `[now - days, now)`. A day is
 * a UTC date. Percentiles are `percentile_cont` (linear interpolation, the same rule as `stats.ts`'s `percentile`, which
 * the KPIs use in memory), so the figures are the database's own and the test restates each one in plain SQL.
 * Counts every applied event into `closed`, whatever the outcome; the cycle KPI times only the done and healed ones.
 */
export async function readCapacityLoop(
  sql: SQL,
  options: {
    now: Date
    days: number
    constants: CapacityConstants
    epoch?: Date | null
    /** the step hosts by name, in list order; absent or empty, the model names none */
    stepHosts?: readonly string[]
    /** the projects some step host admits: their steps are listed with where each stands off the mini */
    stepProjects?: readonly string[]
    /** the projects whose steps run in a warm box: a run that wrote files off the mini holds none of theirs */
    boxProjects?: readonly string[]
    /** what the hosts that say so offer now, by name: the MacBook's runner mode */
    stepHostOffers?: ReadonlyMap<string, RemoteOffer>
  },
): Promise<CapacityLoopModel> {
  const { now } = options
  const epoch = options.epoch ?? null
  const asked = windowOf(options.now, options.days)
  const w = { from: countedFrom(asked.from, epoch), to: asked.to }
  // the days the counted window spans: the asked days, fewer when the epoch cut it (a per-day figure divides by these)
  const days = Math.max(1, Math.min(options.days, Math.ceil((w.to.getTime() - w.from.getTime()) / DAY_MS)))
  const leadCosts = await readLeadCosts(sql, epoch)

  const body = await boundedRead(sql, 10_000, async (tx) => {
    // every UTC date the window touches, so a day with no rows is a 0 (or null for a percentile), not a gap
    const dates: string[] = []
    for (
      let t = Date.UTC(w.from.getUTCFullYear(), w.from.getUTCMonth(), w.from.getUTCDate());
      t <= w.to.getTime();
      t += DAY_MS
    )
      dates.push(new Date(t).toISOString().slice(0, 10))

    const perDay = (rows: unknown[], empty: number | null) => {
      const found = new Map(rows.map((raw) => Day.parse(raw)).map((r) => [r.day, r.v]))
      return dates.map((day) => ({ day, value: found.get(day) ?? empty }))
    }
    const total = async (rows: Promise<unknown[]>) => Total.parse((await rows)[0]).v ?? 0

    const closedDay: unknown[] = await tx`
      SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*) AS v
      FROM factory.issue_events
      WHERE result = 'applied' AND to_state = 'closed' AND at >= ${w.from} AND at < ${w.to} GROUP BY 1`
    const closed = await total(tx`
      SELECT count(*) AS v FROM factory.issue_events
      WHERE result = 'applied' AND to_state = 'closed' AND at >= ${w.from} AND at < ${w.to}`)

    // what the queue waited for: intervals clipped to the window
    const queued = await queuedHours(tx, w)
    const queuedByKind = new Map(
      [...Map.groupBy(queued, (s) => s.kind)].map(([kind, spans]) => [
        kind,
        { issues: new Set(spans.map((s) => s.issue)).size, hours: spans.reduce((sum, s) => sum + s.hours, 0) },
      ]),
    )
    const reposByKind = new Map<string, Array<{ repo: string; queuedHours: number; issues: number }>>()
    for (const [kind, spans] of Map.groupBy(queued, (s) => s.kind))
      reposByKind.set(
        kind,
        [...Map.groupBy(spans, (s) => s.project)].map(([repo, rows]) => ({
          repo,
          queuedHours: rows.reduce((sum, s) => sum + s.hours, 0),
          issues: new Set(rows.map((s) => s.issue)).size,
        })),
      )
    const queueByReason = [...queuedByKind]
      .map(([kind, held]) => ({
        kind,
        queuedHours: held.hours,
        issues: held.issues,
        byRepo: (reposByKind.get(kind) ?? []).toSorted(
          (a, b) => b.queuedHours - a.queuedHours || a.repo.localeCompare(b.repo),
        ),
      }))
      .toSorted((a, b) => b.queuedHours - a.queuedHours || a.kind.localeCompare(b.kind))

    const overDay: unknown[] = await tx`
      SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*) AS v
      FROM factory.host_samples
      WHERE load > load_ceiling AND at >= ${w.from} AND at < ${w.to} GROUP BY 1`
    const over = await total(tx`
      SELECT count(*) AS v FROM factory.host_samples WHERE load > load_ceiling AND at >= ${w.from} AND at < ${w.to}`)

    const waitDay: unknown[] = await tx`
      SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_ms)::float8 AS v
      FROM factory.step_costs WHERE at >= ${w.from} AND at < ${w.to} GROUP BY 1`
    const leadsDay: unknown[] = await tx`
      SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, avg(leads)::float8 AS v
      FROM factory.host_samples WHERE leads IS NOT NULL AND at >= ${w.from} AND at < ${w.to} GROUP BY 1`
    const [wait] = await tx`
      SELECT count(*) AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_ms)::float8 AS p50,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY wait_ms)::float8 AS p90
      FROM factory.step_costs WHERE at >= ${w.from} AND at < ${w.to}`
    const waitRow = z
      .object({ n: z.coerce.number().int(), p50: z.coerce.number().nullable(), p90: z.coerce.number().nullable() })
      .parse(wait)

    // what each wait waited for: a wait's ms are split by reason, so a reason's figures are over the waits that spent time under it
    const REASON_STATS = `count(*) AS waits, sum(ms) AS total, percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) AS p50,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY ms) AS p90, max(ms) AS max`
    const reasonRows: unknown[] = await tx`
      WITH x AS (
        SELECT coalesce(${tx.unsafe(REPO_OF_STEP)}, '(unknown)') AS repo, w.key AS reason, w.value::float8 AS ms
        FROM factory.slot_waits s, jsonb_each_text(s.split) w WHERE s.at >= ${w.from} AND s.at < ${w.to})
      SELECT repo, reason, ${tx.unsafe(REASON_STATS)} FROM x GROUP BY repo, reason`
    const repoRows: unknown[] = await tx`
      WITH x AS (
        SELECT coalesce(${tx.unsafe(REPO_OF_STEP)}, '(unknown)') AS repo, wait_ms::float8 AS ms
        FROM factory.slot_waits s WHERE s.at >= ${w.from} AND s.at < ${w.to})
      SELECT repo, ${tx.unsafe(REASON_STATS)} FROM x GROUP BY repo`
    const allReasonRows: unknown[] = await tx`
      WITH x AS (
        SELECT w.key AS reason, w.value::float8 AS ms
        FROM factory.slot_waits s, jsonb_each_text(s.split) w WHERE s.at >= ${w.from} AND s.at < ${w.to})
      SELECT reason, ${tx.unsafe(REASON_STATS)} FROM x GROUP BY reason`
    const statsOf = (r: {
      waits: number
      total: number
      p50: number | null
      p90: number | null
      max: number | null
    }) => ({
      waits: r.waits,
      totalMs: r.total,
      p50Ms: r.p50,
      p90Ms: r.p90,
      maxMs: r.max,
    })
    const byTotal = <T extends { totalMs: number }>(list: T[]) => list.toSorted((a, b) => b.totalMs - a.totalMs)
    const byReasonAll = byTotal(
      allReasonRows.map((raw) => ReasonStatsRow.parse(raw)).map((r) => ({ reason: r.reason, ...statsOf(r) })),
    )
    const reasonsByRepo = new Map<string, typeof byReasonAll>()
    for (const raw of reasonRows) {
      const r = RepoReasonStatsRow.parse(raw)
      reasonsByRepo.set(r.repo, [...(reasonsByRepo.get(r.repo) ?? []), { reason: r.reason, ...statsOf(r) }])
    }
    const byRepoAll = byTotal(
      repoRows
        .map((raw) => RepoStatsRow.parse(raw))
        .map((r) => ({ repo: r.repo, ...statsOf(r), byReason: byTotal(reasonsByRepo.get(r.repo) ?? []) })),
    )

    const [aimNow] = await tx`SELECT target FROM factory.slot_aim WHERE id = 1`
    const slotAim = { target: aimNow ? z.object({ target: z.coerce.number().int() }).parse(aimNow).target : null }

    const steps: unknown[] = await tx`
      SELECT name, count(*) AS runs, max(peak_rss_mib) AS max_peak,
        percentile_cont(0.8) WITHIN GROUP (ORDER BY peak_rss_mib)::float8 AS p80_peak,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::float8 AS median_duration,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_ms)::float8 AS median_wait
      FROM factory.step_costs WHERE at >= ${w.from} AND at < ${w.to} AND peak_rss_mib IS NOT NULL
      GROUP BY name ORDER BY max(peak_rss_mib) DESC, name LIMIT ${TOP}`

    const reapDay: unknown[] = await tx`
      SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*) AS v
      FROM factory.reaped_processes
      WHERE signal IN ('SIGTERM', 'SIGKILL') AND at >= ${w.from} AND at < ${w.to} GROUP BY 1`
    const reaped = await total(tx`
      SELECT count(*) AS v FROM factory.reaped_processes
      WHERE signal IN ('SIGTERM', 'SIGKILL') AND at >= ${w.from} AND at < ${w.to}`)
    const newest: unknown[] = await tx`
      SELECT comm, session, reason, at FROM factory.reaped_processes
      WHERE signal IN ('SIGTERM', 'SIGKILL') AND at >= ${w.from} AND at < ${w.to}
      ORDER BY at DESC, pid DESC LIMIT ${NEWEST_REAPED}`

    const Step = z.object({
      name: z.string(),
      runs: z.coerce.number().int(),
      max_peak: z.coerce.number().int(),
      p80_peak: z.coerce.number(),
      median_duration: z.coerce.number(),
      median_wait: z.coerce.number(),
    })
    const Reaped = z.object({
      comm: z.string(),
      session: z.string(),
      reason: z.enum(['session', 'worktree']),
      at: z.coerce.date(),
    })
    const stepHosts = []
    for (const name of options.stepHosts ?? []) {
      const [raw] = await tx`
        SELECT
          (SELECT count(*) FROM factory.step_costs WHERE host = ${name} AND at >= ${w.from} AND at < ${w.to}) AS runs,
          (SELECT count(*) FROM factory.step_placements WHERE host = ${name} AND at >= ${w.from} AND at < ${w.to}) AS placements,
          (SELECT count(*) FROM factory.capacity_slots WHERE host = ${name} AND slot IS NOT NULL AND leased_until >= ${now}) AS running`
      const row = PlacementCountRow.parse(raw)
      const [behind] = await tx`
        WITH mini AS (
          SELECT name, percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::float8 AS ms
          FROM factory.step_costs
          WHERE coalesce(host, 'mini') = 'mini' AND exit_code = 0 AND at >= ${w.from} AND at < ${w.to} GROUP BY name)
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY c.duration_ms - mini.ms)::float8 AS median, count(*) AS runs
        FROM factory.step_costs c JOIN mini USING (name)
        WHERE c.host = ${name} AND c.exit_code = 0 AND c.at >= ${w.from} AND c.at < ${w.to}`
      const slower = MedianRunsRow.parse(behind)
      // the start alone: the run's time less the step's own (`read/machine-use.ts` counts it the same way)
      const [started] = await tx`
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms - (phases ->> 'stepMs')::float8)::float8 AS median,
          count(*) AS runs
        FROM factory.step_costs
        WHERE host = ${name} AND exit_code = 0 AND at >= ${w.from} AND at < ${w.to}
          AND jsonb_typeof(phases -> 'stepMs') = 'number'`
      const start = MedianRunsRow.parse(started)
      const phaseRows: unknown[] = await tx`
        SELECT regexp_replace(p.key, 'Ms$', '') AS phase, count(*) AS runs,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY (p.value #>> '{}')::float8)::float8 AS median_ms,
          sum((p.value #>> '{}')::float8)::float8 AS total_ms
        FROM factory.step_costs c, jsonb_each(c.phases) p
        WHERE c.host = ${name} AND c.at >= ${w.from} AND c.at < ${w.to} AND jsonb_typeof(p.value) = 'number'
        GROUP BY 1 ORDER BY total_ms DESC, phase`
      const offer = options.stepHostOffers?.get(name)
      stepHosts.push({
        name,
        ...row,
        medianStartMs: start.median,
        startRuns: start.runs,
        medianSlowerThanMiniMs: slower.median,
        slowerRuns: slower.runs,
        phases: phaseRows.map((raw) => {
          const p = PhaseRow.parse(raw)
          return { phase: p.phase, runs: p.runs, medianMs: p.median_ms, totalMs: p.total_ms }
        }),
        ...(offer === undefined ? {} : { serving: offer.serving, offered: offer.offered, why: offer.why }),
      })
    }
    const stepStandings = await standingsOf(tx, {
      now,
      from: w.from,
      projects: options.stepProjects ?? [],
      box: options.boxProjects ?? [],
    })
    return {
      ...(stepHosts.length === 0 ? {} : { stepHosts }),
      ...(stepStandings === null ? {} : { stepStandings }),
      throughput: { total: closed, perDay: perDay(closedDay, 0) },
      queueByReason,
      edges: await edgesOf(tx, w),
      minutesOverCeiling: { total: over, perDay: perDay(overDay, 0) },
      leadsRunning: perDay(leadsDay, null),
      slotAim,
      slotWait: {
        n: waitRow.n,
        p50Ms: waitRow.p50,
        p90Ms: waitRow.p90,
        perDayP50: perDay(waitDay, null),
        byReason: byReasonAll,
        byRepo: byRepoAll,
      },
      topSteps: steps.map((raw) => {
        const s = Step.parse(raw)
        return {
          name: s.name,
          runs: s.runs,
          maxPeakMib: s.max_peak,
          p80PeakMib: s.p80_peak,
          medianDurationMs: s.median_duration,
          medianWaitMs: s.median_wait,
        }
      }),
      reaped: {
        total: reaped,
        perDay: perDay(reapDay, 0),
        newest: newest.map((raw) => {
          const r = Reaped.parse(raw)
          return { comm: r.comm, session: r.session, reason: r.reason, at: r.at.toISOString() }
        }),
      },
    }
  })

  return {
    at: now.toISOString(),
    days,
    window: { from: w.from.toISOString(), to: w.to.toISOString() },
    epoch: epochNote(asked.from, epoch),
    ...body,
    leadCosts: [...leadCosts].sort((a, b) => b.peakMibP80 - a.peakMibP80 || a.repo.localeCompare(b.repo)).slice(0, TOP),
    constants: options.constants,
  }
}
