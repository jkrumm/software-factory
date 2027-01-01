import { type MachineUse, type MachineUseModel, MINI_CAUSES, type MiniCause } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { whileNoNewRow } from '../adapters/postgres/unchanged.ts'
import { MINI, WAITED_FOR_HOST } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'
import { stepProject } from './throughput-redact.ts'
import { isWorkRepo, type OpenProject, REDACTED_REPO } from './work.ts'
import { namedChange } from './short-name.ts'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const TOP_STEPS = 5
const TOP_LEAD_WORK = 10
const LEAD_WORK_MS = 24 * HOUR_MS

const LeadRow = z.object({ step: z.string().nullable(), repo: z.string().nullable(), cpu_seconds: z.number() })

const Run = z.object({
  name: z.string(),
  host: z.string(),
  at: z.date(),
  duration_ms: z.coerce.number(),
  cpu_seconds: z.number().nullable(),
  exit_code: z.number().nullable(),
  reason: z.string().nullable(),
  why: z.string().nullable(),
  box: z.boolean(),
  step_ms: z.number().nullable(),
})

interface Run {
  name: string
  host: string
  start: number
  end: number
  cpuSeconds: number | null
  /** null: it ended without an exit code (killed), neither red nor green */
  exit: number | null
  /** null: a run off the mini */
  cause: MiniCause | null
  /** it ran in a warm box */
  box: boolean
  /** the step's own time, without its start; null: the run recorded none */
  stepMs: number | null
}

const Sample = z.object({
  host: z.string(),
  at: z.date(),
  answered: z.boolean(),
  offering: z.boolean(),
  offered: z.number().nullable(),
})

const Seen = z.object({ host: z.string(), at: z.date() })

const Repair = z.object({
  issue_id: z.string(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  repo: z.string(),
  filed: z.string(),
})

/**
 * Each listed step with the open Issue the throughput loop filed to let it leave the mini: the one whose text lists the
 * step among those that stayed (`- <step>: `, the line `improvementText` writes).
 */
function withRepairs(
  causes: MachineUseModel['miniCauses'],
  repairs: readonly z.infer<typeof Repair>[],
): MachineUseModel['miniCauses'] {
  return causes.map((cause) => ({
    ...cause,
    topSteps: cause.topSteps.map((step) => {
      const named = repairs.find((repair) => repair.filed.includes(`- ${step.name}: `))
      if (!named) return { ...step, repair: null }
      const title = named.title ?? named.issue_id
      return { ...step, repair: { issue: named.issue_id, ...namedChange(named.name, title, named.repo) } }
    }),
  }))
}

/** The words `app/capacity-slots.ts` and `kernel/step-hosts.ts` write into `step_placements.why`. */
const NEEDS_MINI = [
  'an apple step runs on the mini only',
  'which only the mini has',
  'is declared remote: false',
  'stays on the mini: ',
  'writes node_modules',
]
export const NOT_RECOGNISED = [
  'is not named',
  'belongs to no project',
  'outside the worktree',
  'by its path on this host',
  'names no bun',
]

/**
 * The placement of a mini run `c`, as a `LEFT JOIN LATERAL`: the row written with it (the quick lane) or the newest of its
 * name written before it started.
 */
export const MINI_PLACEMENT_SQL = `LEFT JOIN LATERAL (
  SELECT reason, why FROM factory.step_placements p
  WHERE coalesce(c.host, '${MINI}') = '${MINI}' AND p.host = '${MINI}' AND p.name = c.name AND p.at <= c.at
    AND p.at >= c.at - c.duration_ms * interval '1 millisecond' - interval '10 minutes'
    AND (p.at = c.at OR p.at <= c.at - c.duration_ms * interval '1 millisecond' + interval '5 seconds')
  -- the one order of the index: a quick run's own row is written at its end, so it is the newest
  ORDER BY p.at DESC LIMIT 1
) p ON true`

/** The cause of a mini run from its placement row; null reason: no placement was stored for it. */
export function miniCause(reason: string | null, why: string | null): MiniCause {
  const says = (words: readonly string[]) => words.some((word) => why?.includes(word))
  if (why?.startsWith(WAITED_FOR_HOST)) return 'waited_for_host'
  if (reason === 'free' || reason === 'not_sooner') return 'mini_free'
  if (reason === 'no_room') return 'no_room_or_away'
  if (reason === 'held' || says(['was red on', 'after a red on'])) return 'held_after_red'
  if (says(['takes the quick lane'])) return 'quick_lane'
  if (says(NEEDS_MINI)) return 'needs_mini'
  if (says(NOT_RECOGNISED)) return 'not_recognised'
  if (says(['is not admitted to'])) return 'not_admitted'
  return 'other'
}

const round = (n: number, places = 1): number => Math.round(n * 10 ** places) / 10 ** places
const cpuHoursOf = (seconds: number): number => round(seconds / 3600, 2)

/** The count of values at or below `t` in an ascending list. */
function countUpTo(sorted: readonly number[], t: number): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const mid = (low + high) >> 1
    if ((sorted[mid] as number) <= t) low = mid + 1
    else high = mid
  }
  return low
}

function mostAtOnce(runs: readonly Run[]): number {
  // an end at the same instant as a start goes first: the two runs did not overlap
  const edges = runs
    .flatMap((run) => [
      { t: run.start, step: 1 },
      { t: run.end, step: -1 },
    ])
    .sort((a, b) => a.t - b.t || a.step - b.step)
  let running = 0
  let most = 0
  for (const edge of edges) {
    running += edge.step
    most = Math.max(most, running)
  }
  return most
}

const median = (values: number[]): number | null => {
  if (values.length === 0) return null
  values.sort((a, b) => a - b)
  const mid = (values.length - 1) / 2
  return ((values[Math.floor(mid)] as number) + (values[Math.ceil(mid)] as number)) / 2
}

/**
 * The runs of the window with why each mini run stayed, kept while the ledger has no new row.
 */
function runsReader() {
  const kept = whileNoNewRow<Run[]>('factory.step_costs')
  return (tx: SQL, now: Date, hours: number): Promise<Run[]> =>
    // the window slides with the clock, so a kept answer is at most a minute old
    kept(tx, String(hours), String(Math.floor(now.getTime() / MINUTE_MS)), async () => {
      const rows: unknown[] = await tx`
        SELECT c.name, coalesce(c.host, ${MINI}) AS host, c.at, c.duration_ms, c.cpu_seconds, c.exit_code, p.reason, p.why,
          coalesce(c.phases ? 'box', false) AS box,
          CASE WHEN jsonb_typeof(c.phases -> 'stepMs') = 'number' THEN (c.phases ->> 'stepMs')::float8 END AS step_ms
        FROM factory.step_costs c
        ${tx.unsafe(MINI_PLACEMENT_SQL)}
        WHERE c.at >= ${new Date(now.getTime() - hours * HOUR_MS)} AND c.at <= ${now}`
      return rows.map((raw) => {
        const row = Run.parse(raw)
        return {
          name: row.name,
          host: row.host,
          start: row.at.getTime() - row.duration_ms,
          end: row.at.getTime(),
          cpuSeconds: row.cpu_seconds,
          exit: row.exit_code,
          cause: row.host === MINI ? miniCause(row.reason, row.why) : null,
          box: row.box,
          stepMs: row.step_ms,
        }
      })
    })
}

/**
 * How much of the test work each machine took over the window, and what kept work on the mini. The mini's offered slots
 * are each minute's slot aim (`slot_shadow`), a step host's its minute sample; a minute with none is unrecorded, never
 * unused. One reader per server: it keeps the ledger's runs between calls.
 */
export function machineUseReader() {
  const runsOf = runsReader()
  return (
    sql: SQL,
    input: { now: Date; hours: number; hosts: readonly string[]; open: readonly OpenProject[] | null; step?: string },
  ): Promise<MachineUseModel> =>
    boundedRead(sql, 5_000, async (tx) => {
      const { now, hours } = input
      const from = new Date(now.getTime() - hours * HOUR_MS)
      const runs = await runsOf(tx, now, hours)
      const rows: unknown[] = await tx`
        SELECT ${MINI} AS host, at, true AS answered, true AS offering, coalesce(aim_slots, live_slots) AS offered
        FROM factory.slot_shadow WHERE at > ${from} AND at <= ${now}
        UNION ALL
        SELECT host, at, answered, offering, offered FROM factory.step_host_samples WHERE at > ${from} AND at <= ${now}`
      const samples = rows.map((raw) => Sample.parse(raw))
      const contacts: unknown[] = await tx`
        SELECT host, max(at) AS at FROM (
          SELECT host, at FROM factory.remote_samples
          UNION ALL SELECT host, at FROM factory.step_host_samples WHERE answered
        ) heard GROUP BY host`
      const lastSeen = new Map(contacts.map((raw) => Seen.parse(raw)).map((row) => [row.host, row.at]))

      const names = [...new Set([MINI, ...input.hosts, ...runs.map((r) => r.host), ...samples.map((s) => s.host)])]
      const totalCpu = runs.reduce((sum, run) => sum + (run.cpuSeconds ?? 0), 0)
      const miniGreen = new Map<string, number[]>()
      for (const run of runs)
        // the green baseline and both figures of `read/capacity-loop.ts`: the two reads must agree
        if (run.host === MINI && run.exit === 0) {
          const list = miniGreen.get(run.name)
          if (list) list.push(run.end - run.start)
          else miniGreen.set(run.name, [run.end - run.start])
        }
      const miniMedian = new Map([...miniGreen].map(([name, list]) => [name, median(list) as number]))

      const machines: MachineUse[] = names.map((name) => {
        const own = runs.filter((run) => run.host === name)
        const cpu = own.reduce((sum, run) => sum + (run.cpuSeconds ?? 0), 0)
        const green = name === MINI ? [] : own.filter((run) => run.exit === 0)
        const slower = median(
          green.flatMap((run) => {
            const base = miniMedian.get(run.name)
            return base === undefined ? [] : [run.end - run.start - base]
          }),
        )
        const startCost = median(
          green.flatMap((run) => (run.stepMs === null ? [] : [run.end - run.start - run.stepMs])),
        )
        // a quick run takes no slot
        const slotted = own.filter((run) => run.cause !== 'quick_lane')
        const starts = slotted.map((run) => run.start).sort((a, b) => a - b)
        const ends = slotted.map((run) => run.end).sort((a, b) => a - b)
        const mine = samples.filter((sample) => sample.host === name)
        let used = 0
        let slots = 0
        for (const sample of mine) {
          if (!sample.offering || sample.offered === null) continue
          const t = sample.at.getTime()
          used += Math.min(countUpTo(starts, t) - countUpTo(ends, t), sample.offered)
          slots += sample.offered
        }
        const minutes = (keep: (s: (typeof mine)[number]) => boolean) => mine.filter(keep).length
        const offering = minutes((s) => s.offering)
        const away = minutes((s) => !s.offering && s.answered)
        const off = minutes((s) => !s.offering && !s.answered)
        const last = name === MINI ? now : lastSeen.get(name)
        return {
          name,
          runs: own.length,
          unmeasuredRuns: own.filter((run) => run.cpuSeconds === null).length,
          cpuHours: cpuHoursOf(cpu),
          runHours: round(own.reduce((sum, run) => sum + run.end - run.start, 0) / HOUR_MS, 2),
          cpuSharePct: totalCpu > 0 ? round((cpu / totalCpu) * 100) : null,
          redRuns: own.filter((run) => run.exit !== null && run.exit !== 0).length,
          medianStartMs: startCost === null ? null : Math.round(startCost),
          medianSlowerThanMiniMs: slower === null ? null : Math.round(slower),
          maxStepsAtOnce: mostAtOnce(own),
          hoursOffered: round(offering / 60),
          hoursAway: round(away / 60),
          hoursOff: round(off / 60),
          hoursUnrecorded: round(Math.max(0, hours * 60 - mine.length) / 60),
          offeredSlotUsePct: slots > 0 ? round((used / slots) * 100) : null,
          lastContactAt: last?.toISOString() ?? null,
          boxRuns: boxRunsOf(own, input.open),
        }
      })

      const repairs: unknown[] = await tx`
        SELECT lf.issue_id, f.payload->>'title' AS title, i.name, i.repo, s.text AS filed
        FROM factory.loop_findings lf
        JOIN factory.intake_signals s ON s.id = lf.signal_id
        JOIN factory.issues i ON i.id = lf.issue_id AND i.state <> 'closed'
        JOIN factory.issue_events f ON f.issue_id = lf.issue_id AND f.kind = 'filed' AND f.version = 1
        WHERE lf.loop = 'throughput' AND lf.class = 'kept_home_minutes'
        ORDER BY lf.filed_at DESC`

      const leadRows: unknown[] = await tx`
        SELECT step, repo, coalesce(sum(cpu_ms), 0)::float8 / 1000 AS cpu_seconds FROM factory.host_class_samples
        WHERE class = 'lead' AND at > ${new Date(now.getTime() - LEAD_WORK_MS)} AND at <= ${now}
        GROUP BY step, repo`

      return {
        at: now.toISOString(),
        hours,
        from: from.toISOString(),
        ...(input.step === undefined ? {} : { step: stepOf(runs, names, input.step, input.open) }),
        machines,
        series: seriesOf(runs, samples, names, from, now, hours),
        miniCauses: withRepairs(
          causesOf(runs, input.open),
          repairs.map((raw) => Repair.parse(raw)),
        ),
        leadWork: leadWorkOf(
          leadRows.map((raw) => LeadRow.parse(raw)),
          input.open,
        ),
      }
    })
}

function seriesOf(
  runs: readonly Run[],
  samples: readonly z.infer<typeof Sample>[],
  names: readonly string[],
  from: Date,
  now: Date,
  hours: number,
): MachineUseModel['series'] {
  const bucket = hours <= 24 ? 'hour' : 'day'
  const size = bucket === 'hour' ? HOUR_MS : 24 * HOUR_MS
  const sums = new Map<number, Map<string, number>>()
  for (let t = Math.floor(from.getTime() / size) * size; t <= now.getTime(); t += size) sums.set(t, new Map())
  for (const run of runs) {
    const point = sums.get(Math.floor(run.end / size) * size)
    point?.set(run.host, (point.get(run.host) ?? 0) + (run.cpuSeconds ?? 0))
  }
  // recorded and offering minutes of each machine in each bucket
  const minutes = new Map<string, { all: number; offering: number }>()
  for (const sample of samples) {
    const key = `${Math.floor(sample.at.getTime() / size) * size} ${sample.host}`
    const sum = minutes.get(key) ?? { all: 0, offering: 0 }
    sum.all++
    if (sample.offering) sum.offering++
    minutes.set(key, sum)
  }
  const stateOf = (t: number, name: string) => {
    const sum = minutes.get(`${t} ${name}`)
    if (!sum) return 'unrecorded' as const
    return sum.offering * 2 >= sum.all ? ('there' as const) : ('away' as const)
  }
  return {
    bucket,
    points: [...sums].map(([t, sum]) => ({
      at: new Date(t).toISOString(),
      cpuHours: Object.fromEntries(names.map((name) => [name, cpuHoursOf(sum.get(name) ?? 0)])),
      states: Object.fromEntries(names.map((name) => [name, stateOf(t, name)])),
    })),
  }
}

/** A make target is the repo's word: with `open`, a work repo's rows and those of no known repo are `a work step`. */
function leadWorkOf(
  rows: readonly z.infer<typeof LeadRow>[],
  open: readonly OpenProject[] | null,
): NonNullable<MachineUseModel['leadWork']> {
  const sums = new Map<string, number>()
  for (const row of rows) {
    const work = open !== null && (row.repo === null || isWorkRepo(row.repo, open))
    // a sample stored before the leads' work was named
    const name = work ? 'a work step' : (row.step ?? 'unnamed')
    sums.set(name, (sums.get(name) ?? 0) + row.cpu_seconds)
  }
  const sorted = [...sums].sort(([an, a], [bn, b]) => b - a || an.localeCompare(bn))
  const rest = sorted.slice(TOP_LEAD_WORK).reduce((sum, [, seconds]) => sum + seconds, 0)
  return [
    ...sorted.slice(0, TOP_LEAD_WORK).map(([name, seconds]) => ({ name, cpuHours: cpuHoursOf(seconds) })),
    ...(sorted.length > TOP_LEAD_WORK ? [{ name: 'the rest', cpuHours: cpuHoursOf(rest) }] : []),
  ]
}

/** The warm box runs by project, most runs first. A work repo is named only as one to a caller with `open`. */
function boxRunsOf(runs: readonly Run[], open: readonly OpenProject[] | null): MachineUse['boxRuns'] {
  const projects = new Map<string, { runs: number; redRuns: number }>()
  for (const run of runs) {
    if (!run.box) continue
    const own = stepProject(run.name)
    const project = open !== null && isWorkRepo(own, open) ? REDACTED_REPO : own
    const sum = projects.get(project) ?? { runs: 0, redRuns: 0 }
    sum.runs++
    if (run.exit !== null && run.exit !== 0) sum.redRuns++
    projects.set(project, sum)
  }
  return [...projects]
    .map(([project, sum]) => ({ project, ...sum }))
    .sort((a, b) => b.runs - a.runs || a.project.localeCompare(b.project))
}

/** `open` null: the caller reads every step's name; else a work repo's step is named only as one. */
const shownName = (run: Run, open: readonly OpenProject[] | null): string =>
  open !== null && isWorkRepo(stepProject(run.name), open) ? 'a work step' : run.name

/** One step's runs. Matched on the shown name, so a caller without work names cannot ask for a work step by its own. */
function stepOf(
  runs: readonly Run[],
  names: readonly string[],
  name: string,
  open: readonly OpenProject[] | null,
): NonNullable<MachineUseModel['step']> {
  const own = runs.filter((run) => shownName(run, open) === name)
  return {
    name,
    machines: names.flatMap((host) => {
      const there = own.filter((run) => run.host === host)
      if (there.length === 0) return []
      return [
        {
          name: host,
          runs: there.length,
          unmeasuredRuns: there.filter((run) => run.cpuSeconds === null).length,
          cpuHours: cpuHoursOf(there.reduce((sum, run) => sum + (run.cpuSeconds ?? 0), 0)),
        },
      ]
    }),
    miniCauses: causesOf(own, open).map(({ cause, runs, unmeasuredRuns, cpuHours }) => ({
      cause,
      runs,
      unmeasuredRuns,
      cpuHours,
    })),
  }
}

function causesOf(runs: readonly Run[], open: readonly OpenProject[] | null): MachineUseModel['miniCauses'] {
  interface Sum {
    runs: number
    unmeasured: number
    cpu: number
  }
  const add = <K>(map: Map<K, Sum>, key: K, run: Run) => {
    const sum = map.get(key) ?? { runs: 0, unmeasured: 0, cpu: 0 }
    sum.runs++
    if (run.cpuSeconds === null) sum.unmeasured++
    sum.cpu += run.cpuSeconds ?? 0
    map.set(key, sum)
  }
  const causes = new Map<MiniCause, Sum>()
  const steps = new Map<MiniCause, Map<string, Sum>>()
  for (const run of runs) {
    if (run.cause === null) continue
    const name = shownName(run, open)
    add(causes, run.cause, run)
    const own = steps.get(run.cause) ?? new Map<string, Sum>()
    add(own, name, run)
    steps.set(run.cause, own)
  }
  return MINI_CAUSES.flatMap((cause) => {
    const sum = causes.get(cause)
    if (!sum) return []
    return [
      {
        cause,
        runs: sum.runs,
        unmeasuredRuns: sum.unmeasured,
        cpuHours: cpuHoursOf(sum.cpu),
        topSteps: [...(steps.get(cause) ?? [])]
          .sort(([an, a], [bn, b]) => b.cpu - a.cpu || an.localeCompare(bn))
          .slice(0, TOP_STEPS)
          .map(([name, step]) => ({ name, runs: step.runs, cpuHours: cpuHoursOf(step.cpu) })),
      },
    ]
  }).sort((a, b) => b.cpuHours - a.cpuHours)
}
