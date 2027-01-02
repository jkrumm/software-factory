import type { CureLimit, LimitKind } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { changeDue, SECOND_READING_DAYS, secondReadingDue } from '../kernel/machine-change.ts'
import { CI_TARGET_HOURS, furthestOverTarget } from '../kernel/ci-target.ts'
import { isAppleStep } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'
import { readCiProducts } from './ci-products.ts'
import { CI_TARGET_ALL, readCiTargetFigures, readCiTargetJobs } from './ci-targets.ts'
import { readCi } from './ci-window.ts'
import { readLimitHours } from './limit-hours.ts'
import { readLimitNow } from './limit-now.ts'
import { readLandingMemberFigure, readLandingWatch } from './landing-watch.ts'
import type { LandingInput } from './landing-figures.ts'
import { LEAD_PREFIX, readMovableWork } from './movable-work.ts'
import type { PacketSection } from './packet.ts'
import { readFlakyTests } from './flaky-tests.ts'
import {
  namedIssues,
  type PacketTeamFacts,
  type Repos,
  reposOf,
  stamp,
  teamSections,
  wakeSection,
  WITHHELD,
  workNames,
} from './packet-team.ts'
import { loadOpenProjects } from './work.ts'

/**
 * The Throughput Manager's packet: ten sections, the landing rules first, each figure beside the one of the window before, from stored rows only
 * (no call to GitHub or to a step host). A source that cannot be read prints "unread", never 0. Read-only SQL.
 */

/** The caps in tokens, in section order; they add up to the packet's. */
const CAPS = [
  ['Landing rules', 900],
  ['Wakes, and what you wrote last', 500],
  ['The limit now and in the last 24 hours', 1_300],
  ['Flow', 500],
  ['Steps (the Apple slot apart)', 1_100],
  ['The mini', 650],
  ['Tests red, then green on one commit, 7 days', 500],
  ['CI by repo, 24 hours', 650],
  ['Changes due a judgement', 400],
  ['Team and your acts', 400],
] as const

type LandingSelf = LandingInput['self']

const TIMEOUT_MS = 4_000
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** Entries of a ranked list. */
const TOP = 5
const TOP_MOVABLE = 3
const MAX_TESTS = 10
const MAX_CI_REPOS = 8
const MAX_CHANGES = 10
/** A newest sample older than this says nothing about now. */
const SAMPLE_STALE_MS = 15 * 60_000

const ago = (now: Date, ms: number): Date => new Date(now.getTime() - ms)
const n0 = (value: number): string => String(Math.round(value))
const n1 = (value: number): string => String(Math.round(value * 10) / 10)
/** A figure that may be missing: no row is "none", never 0. */
const maybe = (value: number | null | undefined, format: (v: number) => string = n1): string =>
  value === null || value === undefined ? 'none' : format(value)

/** The lines of one source, or one line saying it was not read. */
async function source(label: string, read: () => Promise<string[]>): Promise<string[]> {
  try {
    return await read()
  } catch {
    return [`- ${label}: unread`]
  }
}

const rows = async <T extends z.ZodType>(
  sql: SQL,
  schema: T,
  query: (tx: SQL) => Promise<unknown>,
): Promise<z.infer<T>[]> => {
  const found = (await boundedRead(sql, TIMEOUT_MS, async (tx) => query(tx))) as unknown[]
  return found.map((row) => schema.parse(row))
}

interface Input {
  now: Date
  repos: Repos
  /** words that name a work repo */
  named: RegExp | null
}

const hidden = (input: Input, text: string): boolean => input.named?.test(text) === true

// 1. landing rules

const percent = (share: number): string => `${n1(100 * share)}%`

async function landingLines(
  sql: SQL,
  input: Input & { muted: () => Promise<string[]> },
  self: LandingSelf,
): Promise<string[]> {
  const { now, repos } = input
  const parts = await Promise.all([
    source('landing figure', async () => {
      const { before, ...current } = await readLandingMemberFigure(sql, now)
      return [
        `- CI min per landed change, 24 h: ${maybe(current.ciMinutesPerChange)} (before ${maybe(before.ciMinutesPerChange)}); default branch red, min: ${n0(current.redMinutes)} (${n0(before.redMinutes)})`,
      ]
    }),
    source('rules by repo', async () => {
      const watched = (await readLandingWatch(sql, now, self)).filter((one) => repos.open(one.repo))
      if (watched.length === 0) return ['- no repo with a batch or a cadence']
      const since = now.getTime() - DAY_MS
      const minutes = (stretches: readonly { from: number; to: number }[]): string =>
        n0(stretches.reduce((sum, one) => sum + Math.max(0, one.to - Math.max(one.from, since)), 0) / 60_000)
      return watched.map((one) => {
        const due = one.overdue.filter((at) => at.getTime() > since).length
        const days = (of: (day: (typeof one.days)[number]) => string): string => one.days.map(of).join('/') || 'none'
        return `- ${one.repo}: overdue in 24 h ${due}, batch red ${minutes(one.red)} min (unnamed ${minutes(one.unnamed)}); the last two days: red ${days((d) => n0(d.redMinutes))} min, over cadence ${days((d) => maybe(d.releasesOverCadence, n0))}, not own ${days((d) => maybe(d.redNotOwnShare, percent))}; let through in 7 days ${maybe(one.letThroughShare, percent)}`
      })
    }),
    source('muted finders', async () => {
      const names = await input.muted()
      return [`- muted finders: ${names.join('; ') || 'none'}`]
    }),
  ])
  return parts.flat()
}

// 2. the limit

/** What a limit's line ends with: the open Issues that cure it, or that there is none (`app/next-cure.ts`). */
export type CureLines = (limit: { kind: string; project: string | null }) => string

const tally = (kinds: readonly LimitKind[]): string => {
  const counts = new Map<string, number>()
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1)
  return [...counts]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([kind, n]) => `${kind} ${n}`)
    .join(', ')
}

async function limitSection(sql: SQL, input: Input, cureLines: () => Promise<CureLines>): Promise<string[]> {
  const { now, repos } = input
  let cure: CureLines
  try {
    cure = await cureLines()
  } catch {
    cure = () => ', repair unread'
  }
  const of = (project: string | null): string => (project === null ? '' : ` of ${repos.name(project)}`)
  const [present, hours] = await Promise.all([
    source('limit now', async () => {
      const limit = await readLimitNow(sql, now, { productOf: (p) => (repos.open(p) ? p : null) })
      if (!limit) return ['- now: unread (no look stored)']
      if (limit.kind === 'unknown') return ['- now: unread (the last look is too old)']
      return [`- now: ${limit.kind}${of(limit.project)} since ${stamp(limit.since)}${cure(limit)}`]
    }),
    source('limit by hour', async () => {
      const all = await readLimitHours(sql, { now, hours: 48 })
      const judged = (list: typeof all) => list.flatMap((h) => h.corrected?.kind ?? h.kind ?? [])
      const before = judged(all.slice(24))
      return [
        `- 24 h: ${tally(judged(all.slice(0, 24))) || 'no judged hour'}; the 24 h before: ${before.length > 0 ? tally(before) : 'no judged hour'}`,
        ...all.slice(0, 24).map((h) => {
          const hour = `${stamp(h.hour).slice(0, 8)}h`
          const kind = h.corrected?.kind ?? h.kind
          if (kind === null) return `- ${hour}: not judged`
          const project = kind === 'merge' ? (h.parts?.merge?.project ?? null) : null
          const figure = h.figure === null || h.corrected ? '' : ` ${n1(h.figure)}${h.unit ? ` ${h.unit}` : ''}`
          return `- ${hour}: ${kind}${of(project)}${figure}${cure({ kind, project })}`
        }),
      ]
    }),
  ])
  return [...present, ...hours]
}

// 3. flow

const Closed = z.object({ at: z.date(), done: z.boolean() })
const Shadow = z.object({ at: z.date(), leads_running: z.number().nullable(), lead_aim: z.number().nullable() })
const Waiting = z.object({ at: z.date(), kind: z.string(), first: z.coerce.number() })
const Cpu = z.object({ now: z.number().nullable(), before: z.number().nullable() })

const closedRows = (sql: SQL, now: Date) =>
  rows(
    sql,
    Closed,
    (tx) => tx`
    SELECT c.at, i.outcome IN ('done', 'healed') AS done FROM factory.issues i
    JOIN LATERAL (SELECT max(e.at) AS at FROM factory.issue_events e
      WHERE e.issue_id = i.id AND e.result = 'applied' AND e.to_state = 'closed') c ON true
    WHERE i.state = 'closed' AND c.at > ${ago(now, 2 * DAY_MS)} AND c.at <= ${now}`,
  )

/** The rows whose age in ms is in (from, to]. */
const between = <T extends { at: Date }>(list: readonly T[], now: Date, from: number, to: number): T[] =>
  list.filter((row) => now.getTime() - row.at.getTime() >= from && now.getTime() - row.at.getTime() < to)

async function flowSection(sql: SQL, { now }: Input): Promise<string[]> {
  const closed = closedRows(sql, now)
  closed.catch(() => {})
  const done = (list: readonly z.infer<typeof Closed>[]) => `${list.length}(${list.filter((r) => r.done).length})`
  const parts = await Promise.all([
    source('closed', async () => {
      const all = await closed
      const hourly = (offset: number) =>
        [0, 1, 2, 3].map((h) => done(between(all, now, offset + h * HOUR_MS, offset + (h + 1) * HOUR_MS))).join(' ')
      return [
        `- closed(done) by hour, newest first: ${hourly(0)}; a day before: ${hourly(DAY_MS)}`,
        `- closed(done) 24 h: ${done(between(all, now, 0, DAY_MS))}; before: ${done(between(all, now, DAY_MS, 2 * DAY_MS))}`,
      ]
    }),
    source('leads against the aim', async () => {
      const all = await rows(
        sql,
        Shadow,
        (tx) => tx`
        SELECT at, leads_running, lead_aim FROM factory.slot_shadow
        WHERE (at > ${ago(now, HOUR_MS)} AND at <= ${now}) OR (at > ${ago(now, DAY_MS + HOUR_MS)} AND at <= ${ago(now, DAY_MS)})
        ORDER BY at`,
      )
      const avg = (list: readonly z.infer<typeof Shadow>[]) => {
        const found = list.flatMap((r) => r.leads_running ?? [])
        return found.length === 0 ? null : found.reduce((a, b) => a + b, 0) / found.length
      }
      const newest = all.at(-1)
      const current = newest && now.getTime() - newest.at.getTime() <= SAMPLE_STALE_MS ? newest : null
      return [
        `- leads running/aim now: ${current ? `${maybe(current.leads_running)}/${maybe(current.lead_aim)}` : 'unread'}; 1 h average ${maybe(avg(between(all, now, 0, HOUR_MS)))}, a day before ${maybe(avg(between(all, now, DAY_MS, DAY_MS + HOUR_MS)))}`,
      ]
    }),
    source('queued by reason', async () => {
      const at = async (end: Date) => {
        const set = await rows(
          sql,
          Waiting,
          (tx) => tx`
          SELECT at, kind, sum(first_count) AS first FROM factory.wait_samples
          WHERE at = (SELECT max(at) FROM factory.wait_samples WHERE at <= ${end} AND at > ${ago(end, SAMPLE_STALE_MS)})
          GROUP BY at, kind`,
        )
        if (set.length === 0) return 'unread'
        const total = set.find((r) => r.kind === 'total')?.first
        const reasons = set
          .filter((r) => r.kind !== 'total' && r.kind !== 'quiet' && r.first > 0)
          .sort((a, b) => b.first - a.first || a.kind.localeCompare(b.kind))
          .map((r) => `${r.kind} ${r.first}`)
        return `${maybe(total, n0)}${reasons.length > 0 ? `: ${reasons.join(', ')}` : ''}`
      }
      const [current, before] = await Promise.all([at(now), at(ago(now, DAY_MS))])
      return [`- queued by reason: ${current}; a day before: ${before}`]
    }),
    source('step CPU for each closed Issue', async () => {
      const [cpu] = await rows(
        sql,
        Cpu,
        (tx) => tx`
        SELECT (sum(cpu_seconds) FILTER (WHERE at > ${ago(now, DAY_MS)}))::float8 AS now,
          (sum(cpu_seconds) FILTER (WHERE at <= ${ago(now, DAY_MS)}))::float8 AS before
        FROM factory.step_costs WHERE at > ${ago(now, 2 * DAY_MS)} AND at <= ${now}`,
      )
      const all = await closed
      const per = (seconds: number | null | undefined, count: number) =>
        seconds === null || seconds === undefined || count === 0 ? 'none' : (seconds / 3600 / count).toFixed(2)
      return [
        `- step CPU h for each closed Issue, 24 h: ${per(cpu?.now, between(all, now, 0, DAY_MS).length)}; before: ${per(cpu?.before, between(all, now, DAY_MS, 2 * DAY_MS).length)}`,
      ]
    }),
  ])
  return parts.flat()
}

// 4. steps

const Wait = z.object({ at: z.date(), name: z.string(), split: z.unknown() })
const Split = z.record(z.string(), z.number())
const Step = z.object({
  repo: z.string().nullable(),
  name: z.string(),
  wait_now: z.coerce.number(),
  wait_before: z.coerce.number(),
  cpu_now: z.coerce.number(),
  cpu_before: z.coerce.number(),
})
const HostRun = z.object({ at: z.date(), host: z.string().nullable(), cpu_seconds: z.number().nullable() })
const HostName = z.object({ host: z.string() })

/** The step waits on the mini that ended in the `sinceMs` before `now`, the Apple slot apart: the wake counts them too. */
export async function readMiniWaits(sql: SQL, now: Date, sinceMs: number) {
  const found = await rows(
    sql,
    Wait,
    (tx) => tx`
    SELECT at, name, split FROM factory.slot_waits
    WHERE at > ${ago(now, sinceMs)} AND at <= ${now} AND coalesce(host, 'mini') = 'mini'`,
  )
  return found
    .filter((row) => !isAppleStep(row.name))
    .map((row) => ({
      at: row.at,
      split: Split.parse(typeof row.split === 'string' ? JSON.parse(row.split) : row.split),
    }))
}

/** The minutes of the waits that ended `from` to `to` ms before `now`, by reason and in all. */
function waitMinutes(waits: Awaited<ReturnType<typeof readMiniWaits>>, now: Date, from: number, to: number) {
  const by = new Map<string, number>()
  for (const { split } of between(waits, now, from, to))
    for (const [reason, ms] of Object.entries(split)) by.set(reason, (by.get(reason) ?? 0) + ms / 60_000)
  return { by, total: [...by.values()].reduce((a, b) => a + b, 0) }
}

/** The Throughput Manager's figure (team/throughput-manager.md): the packet's 24 h and the 24 h before, as it prints them. */
export async function readMiniWaitFigure(sql: SQL, now: Date): Promise<{ minutes: number; before: number }> {
  const waits = await readMiniWaits(sql, now, 2 * DAY_MS)
  return {
    minutes: Math.round(waitMinutes(waits, now, 0, DAY_MS).total),
    before: Math.round(waitMinutes(waits, now, DAY_MS, 2 * DAY_MS).total),
  }
}

async function waitLines(sql: SQL, now: Date): Promise<string[]> {
  const waits = await readMiniWaits(sql, now, 2 * DAY_MS)
  const minutes = (from: number, to: number) => {
    const { by, total } = waitMinutes(waits, now, from, to)
    const named = [...by]
      .filter(([, m]) => m >= 0.5)
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .map(([r, m]) => `${r} ${n0(m)}`)
    return `${n0(total)} min${named.length > 0 ? ` (${named.join(', ')})` : ''}`
  }
  return [
    `- wait on the mini 24 h: ${minutes(0, DAY_MS)}; before: ${minutes(DAY_MS, 2 * DAY_MS)}`,
    `- wait on the mini 1 h: ${minutes(0, HOUR_MS)}; before: ${minutes(HOUR_MS, 2 * HOUR_MS)}`,
  ]
}

async function stepRanks(sql: SQL, input: Input): Promise<string[]> {
  const { now, repos } = input
  const day = ago(now, DAY_MS)
  const steps = await rows(
    sql,
    Step,
    (tx) => tx`
    SELECT p.name AS repo,
      regexp_replace(regexp_replace(s.name, ${LEAD_PREFIX}, ''), '^' || coalesce(p.name, '') || ' ', '') AS name,
      coalesce(sum(s.wait_ms) FILTER (WHERE s.at > ${day}), 0) AS wait_now,
      coalesce(sum(s.wait_ms) FILTER (WHERE s.at <= ${day}), 0) AS wait_before,
      coalesce(sum(s.cpu_seconds) FILTER (WHERE s.at > ${day}), 0) AS cpu_now,
      coalesce(sum(s.cpu_seconds) FILTER (WHERE s.at <= ${day}), 0) AS cpu_before
    FROM factory.step_costs s LEFT JOIN factory.planning_projects p ON p.repo = s.repo
    WHERE s.at > ${ago(now, 2 * DAY_MS)} AND s.at <= ${now}
    GROUP BY 1, 2`,
  )
  const open = steps.filter((s) => repos.open(s.repo) && !hidden(input, s.name))
  const top = (
    label: string,
    of: (s: z.infer<typeof Step>) => number,
    before: typeof of,
    unit: number,
    name: string,
  ) => {
    const ranked = open
      .filter((s) => of(s) > 0)
      .sort((a, b) => of(b) - of(a) || a.name.localeCompare(b.name))
      .slice(0, TOP)
    return ranked.length === 0
      ? [`- ${label}: none`]
      : [
          `- ${label}, 24 h (before), ${name}: ${ranked.map((s) => `${s.repo} ${s.name} ${n1(of(s) / unit)} (${n1(before(s) / unit)})`).join('; ')}`,
        ]
  }
  const apple = (s: z.infer<typeof Step>) => isAppleStep(s.name)
  return [
    ...top(
      'most wait',
      (s) => (apple(s) ? 0 : s.wait_now),
      (s) => s.wait_before,
      60_000,
      'min',
    ),
    ...top(
      'most CPU',
      (s) => s.cpu_now,
      (s) => s.cpu_before,
      3600,
      'CPU h',
    ),
  ]
}

async function hostLines(sql: SQL, now: Date): Promise<string[]> {
  const runs = await rows(
    sql,
    HostRun,
    (tx) => tx`
    SELECT at, host, cpu_seconds FROM factory.step_costs WHERE at > ${ago(now, 2 * DAY_MS)} AND at <= ${now}`,
  )
  const share = (from: number, to: number) => {
    const own = between(runs, now, from, to)
    const total = own.reduce((sum, r) => sum + (r.cpu_seconds ?? 0), 0)
    const off = own.filter((r) => (r.host ?? 'mini') !== 'mini').reduce((sum, r) => sum + (r.cpu_seconds ?? 0), 0)
    return total === 0 ? 'none' : `${n0((100 * off) / total)}%`
  }
  const hosts = await rows(
    sql,
    HostName,
    (tx) => tx`
    SELECT DISTINCT host FROM factory.step_host_samples
    WHERE at > ${ago(now, 2 * DAY_MS)} AND at <= ${now} AND host <> 'mini' ORDER BY host`,
  )
  const empty = (host: string, offset: number) => {
    const ran = new Set(
      between(runs, now, offset, offset + DAY_MS)
        .filter((r) => r.host === host)
        .map((r) => Math.floor((now.getTime() - r.at.getTime()) / HOUR_MS)),
    )
    return 24 - ran.size
  }
  return [
    `- step CPU off the mini 24 h: ${share(0, DAY_MS)}; before: ${share(DAY_MS, 2 * DAY_MS)}`,
    `- hours of 24 with no step (before): ${hosts.map(({ host }) => `${host} ${empty(host, 0)} (${empty(host, DAY_MS)})`).join(', ') || 'no step host'}`,
  ]
}

async function stepSection(sql: SQL, input: Input): Promise<string[]> {
  const parts = await Promise.all([
    source('wait on the mini', () => waitLines(sql, input.now)),
    source('step CPU by host', () => hostLines(sql, input.now)),
    source('steps by wait and CPU', () => stepRanks(sql, input)),
  ])
  return parts.flat()
}

// 5. the mini

const Host = z.object({
  now: z.boolean(),
  samples: z.number(),
  idle: z.number().nullable(),
  load: z.number().nullable(),
  pressure: z.number().nullable(),
  swap: z.number().nullable(),
})
const Pressure = z.object({ now: z.number().nullable(), before: z.number().nullable() })
const Class = z.object({ now: z.boolean(), class: z.string(), mib: z.coerce.number() })
const Process = z.object({
  name: z.string(),
  class: z.string(),
  repo: z.string().nullable(),
  mib: z.number(),
  before: z.number().nullable(),
})

async function miniSection(sql: SQL, input: Input): Promise<string[]> {
  const { now, repos } = input
  const hour = ago(now, HOUR_MS)
  const two = ago(now, 2 * HOUR_MS)
  const parts = await Promise.all([
    source('movable work', () => movableLines(sql, input)),
    source('host figures', async () => {
      const found = await rows(
        sql,
        Host,
        (tx) => tx`
        SELECT at > ${hour} AS now, count(*)::int AS samples, avg(cpu_idle_pct)::float8 AS idle, avg(load)::float8 AS load,
          (count(*) FILTER (WHERE pressure_level > 1))::float8 AS pressure, (max(swap_used_bytes) / 1e9)::float8 AS swap
        FROM factory.host_samples WHERE at > ${two} AND at <= ${now} GROUP BY 1`,
      )
      const line = (current: boolean) => {
        const h = found.find((row) => row.now === current)
        if (!h) return 'unread'
        return `idle ${maybe(h.idle, n0)}%, load ${maybe(h.load)}, memory pressure ${maybe(h.pressure, n0)} min, swap ${maybe(h.swap)} GB`
      }
      return [`- 1 h: ${line(true)}; the hour before: ${line(false)}`]
    }),
    source('memory pressure over a day', async () => {
      const [day] = await rows(
        sql,
        Pressure,
        (tx) => tx`
        SELECT (count(*) FILTER (WHERE pressure_level > 1 AND at > ${ago(now, DAY_MS)}))::float8 AS now,
          CASE WHEN count(*) FILTER (WHERE at <= ${ago(now, DAY_MS)}) > 0
            THEN (count(*) FILTER (WHERE pressure_level > 1 AND at <= ${ago(now, DAY_MS)}))::float8 END AS before
        FROM factory.host_samples WHERE at > ${ago(now, 2 * DAY_MS)} AND at <= ${now} HAVING count(*) FILTER (WHERE at > ${ago(now, DAY_MS)}) > 0`,
      )
      return [
        `- memory pressure minutes 24 h: ${day ? `${maybe(day.now, n0)}; before: ${maybe(day.before, n0)}` : 'unread'}`,
      ]
    }),
    source('memory by class', async () => {
      const found = await rows(
        sql,
        Class,
        (tx) => tx`
        SELECT at > ${hour} AS now, class, max(mib) AS mib FROM (
          SELECT at, class, sum(footprint_mib) AS mib FROM factory.host_class_samples
          WHERE at > ${two} AND at <= ${now} GROUP BY 1, 2) x GROUP BY 1, 2`,
      )
      const current = found.filter((row) => row.now).sort((a, b) => b.mib - a.mib || a.class.localeCompare(b.class))
      if (current.length === 0) return ['- memory by class: unread']
      const before = (name: string) => found.find((row) => !row.now && row.class === name)?.mib
      return [
        `- memory peak by class, GB, 1 h (hour before): ${current.map((r) => `${r.class} ${n1(r.mib / 1024)} (${maybe(before(r.class), (v) => n1(v / 1024))})`).join(', ')}`,
      ]
    }),
    source('largest processes', async () => {
      const found = await rows(
        sql,
        Process,
        (tx) => tx`
        SELECT name, class, max(repo) AS repo, max(footprint_mib) FILTER (WHERE at > ${hour}) AS mib,
          max(footprint_mib) FILTER (WHERE at <= ${hour}) AS before
        FROM factory.host_process_samples WHERE at > ${two} AND at <= ${now}
        GROUP BY name, class HAVING max(footprint_mib) FILTER (WHERE at > ${hour}) IS NOT NULL
        ORDER BY mib DESC, name LIMIT ${TOP}`,
      )
      if (found.length === 0) return ['- largest processes: unread']
      const named = found.map((p) => {
        const name = (p.repo !== null && !repos.open(p.repo)) || hidden(input, p.name) ? 'a private process' : p.name
        return `${name} [${p.class}] ${n1(p.mib / 1024)} (${maybe(p.before, (v) => n1(v / 1024))})`
      })
      return [
        `- largest processes, GB, 1 h (hour before); a virtual machine counts as class system: ${named.join('; ')}`,
      ]
    }),
  ])
  return parts.flat()
}

/** The work another machine could have taken, work repos as one sum, and how busy each step host was meanwhile. */
async function movableLines(sql: SQL, input: Input): Promise<string[]> {
  const { repos } = input
  const { hours, steps, hosts } = await readMovableWork(sql, input.now)
  const open = steps.filter((s) => repos.open(s.repo) && !hidden(input, s.step))
  const withheld = hours - open.reduce((sum, s) => sum + s.cpuHours, 0)
  const named = open.slice(0, TOP_MOVABLE).map((s) => `${s.repo} ${s.step} ${n1(s.cpuHours)}`)
  const busy = hosts.map((h) =>
    h.busyPct === null ? `${h.host} none` : `${h.host} ${n0(h.busyPct)}% (${n0(h.servingMinutes / 60)} h)`,
  )
  return [
    `- movable off the mini, 24 h: ${n1(hours)} CPU h (work repos ${n1(Math.max(0, withheld))}); largest: ${named.join('; ') || 'none'}; busy share while serving: ${busy.join(', ') || 'no step host served'}`,
  ]
}

// 6. flaky tests

async function testSection(sql: SQL, input: Input): Promise<string[]> {
  const { now, repos } = input
  const found = await readFlakyTests(sql, now, 2)
  if (found.length === 0) return ['- none']
  const open = found.filter((t) => repos.open(t.repo) && !hidden(input, `${t.file} ${t.name}`))
  const other = found.length - open.length
  return [
    ...open.slice(0, MAX_TESTS).map((t) => `- ${t.repo}: ${t.file} > ${t.name}: on ${t.commits} commits`),
    ...(open.length > MAX_TESTS ? [`- ${open.length - MAX_TESTS} more`] : []),
    ...(other > 0 ? [`- ${other} more in private repositories`] : []),
  ]
}

// 7. CI

const RunnerWait = z.object({ repo: z.string(), now: z.boolean(), median: z.number(), most: z.number() })

/** Per repo and day, the longest wait of one job for a runner, over the runs: the median run's and the worst. */
const runnerWaits = (sql: SQL, now: Date) =>
  rows(
    sql,
    RunnerWait,
    (tx) => tx`
    SELECT repo, finished_at > ${ago(now, DAY_MS)} AS now,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY runner_wait_seconds)::float8 AS median,
      max(runner_wait_seconds)::float8 AS most
    FROM factory.ci_runs
    WHERE finished_at > ${ago(now, 2 * DAY_MS)} AND finished_at <= ${now} AND runner_wait_seconds IS NOT NULL
    GROUP BY 1, 2`,
  )

/** Each repo's figure beside its target, and of the one furthest over with no repair the jobs that cost the most. */
async function ciTargetLines(
  sql: SQL,
  input: Input,
  open: Awaited<ReturnType<typeof loadOpenProjects>>,
  cures: () => Promise<readonly CureLimit[]>,
): Promise<string[]> {
  const { now, repos } = input
  const figures = await readCiTargetFigures(sql, now, open)
  const shown = figures.repos.filter((r) => repos.open(r.repo))
  const list = shown.map((r) => `${r.repo} ${maybe(r.perChange)} (${n1(r.target)}) on ${r.changes}`)
  const lines = [
    `- CI min per landed change, ${CI_TARGET_HOURS} h, all repos: ${maybe(figures.all)} (target ${n1(CI_TARGET_ALL)}); by repo (target) on changes: ${list.join('; ') || 'none'}`,
  ]
  const over = furthestOverTarget(shown, await cures())
  if (!over) return [...lines, '- no repo is over its CI target without a repair']
  const { jobs, landedNothing } = await readCiTargetJobs(sql, now, over.repo)
  const named = jobs.map((job) => `${job.name} ${n0(job.minutes)} min (${job.runs} runs)`)
  return [
    ...lines,
    `- furthest over its target with no repair: ${over.repo}, ${maybe(over.perChange)} against ${n1(over.target)}; most runner minutes: ${named.join(', ') || 'no job stored'}; runs that landed nothing (ended without green): ${landedNothing}`,
  ]
}

async function ciSection(
  sql: SQL,
  input: Input,
  open: Awaited<ReturnType<typeof loadOpenProjects>>,
  cures: () => Promise<readonly CureLimit[]>,
): Promise<string[]> {
  const { now, repos } = input
  const byProduct = source('CI by product', async () => {
    const { rows } = await readCiProducts(sql, { now, open })
    const shown = rows.filter((row) => row.medianMinutes !== null && repos.open(row.repo)).slice(0, MAX_CI_REPOS)
    const line = shown
      .map((row) => `${row.repo} ${n1(row.medianMinutes as number)} (${maybe(row.usualMinutes, n1)})`)
      .join('; ')
    return [
      `- green run by product (pull requests, else pushes to the default branch), min, 24 h (3 days before), slowest change first: ${line || 'none'}`,
    ]
  })
  const [targets, products, ci, wait] = await Promise.all([
    source('CI targets', () => ciTargetLines(sql, input, open, cures)),
    byProduct,
    readCi(sql, { now, from: ago(now, DAY_MS), to: now, before: 7, open }),
    runnerWaits(sql, now).catch(() => null),
  ])
  const shown = ci.repos.filter((repo) => repos.open(repo.repo) && (repo.windows[0]?.runs ?? 0) > 0)
  if (shown.length === 0) return [...targets, ...products, '- no run stored in 24 h']
  return [
    ...targets,
    ...products,
    "- per repo, 24 h (day before): runs, job minutes, a job's wait for a runner (median run, worst, s); the usual slowest job of green pull requests (7 days before)",
    ...shown.slice(0, MAX_CI_REPOS).map(({ repo, windows }) => {
      const [current, before] = windows
      const week = windows[7]
      const job = (w: typeof week) => {
        const found = w?.greenPr.usualSlowestJob
        return found ? `${found.name} ${n1(found.medianMinutes)} min` : 'none'
      }
      const queued = (current: boolean) => {
        if (wait === null) return 'unread'
        const found = wait.find((w) => w.repo === repo && w.now === current)
        return found ? `${n0(found.median)}/${n0(found.most)}` : 'none'
      }
      return `- ${repo}: ${current?.runs} runs (${before?.runs}), ${maybe(current?.runnerMinutes, n0)} min (${maybe(before?.runnerMinutes, n0)}), wait ${queued(true)} (${queued(false)}); ${job(current)} (${job(week)})`
    }),
    ...(shown.length > MAX_CI_REPOS ? [`- ${shown.length - MAX_CI_REPOS} more repos`] : []),
  ]
}

// 8. changes

const Change = z.object({
  id: z.coerce.number(),
  at: z.date(),
  what: z.string(),
  project: z.string().nullable(),
  issue_id: z.string().nullable(),
  figure: z.string(),
  before: z.unknown(),
  kind: z.string(),
  verdict: z.string().nullable(),
  after: z.unknown(),
  judged_at: z.date().nullable(),
  first_after: z.unknown(),
  first_judged_at: z.date().nullable(),
  source: z.string().nullable(),
})
const Figure = z.object({ text: z.string() }).nullable()

const figureText = (stored: unknown): string =>
  Figure.parse(typeof stored === 'string' ? JSON.parse(stored) : stored)?.text ?? 'not recorded'

/**
 * The changes due a judgement, first or second reading, oldest first: what the packet lists and the daily look is taken
 * for. A reading left undone for 30 days drops out.
 */
export async function readDueChanges(sql: SQL, now: Date) {
  const found = await rows(
    sql,
    Change,
    (tx) => tx`
    SELECT id, at, what, project, issue_id, figure, before, kind, verdict, after, judged_at, first_after,
      first_judged_at, source
    FROM factory.machine_changes
    WHERE at <= ${now} AND (
      (verdict IS NULL AND at > ${ago(now, 30 * DAY_MS)})
      OR (verdict = 'worked' AND first_judged_at IS NULL AND judged_at > ${ago(now, (30 + SECOND_READING_DAYS) * DAY_MS)})
    )
    ORDER BY at`,
  )
  return found.filter(
    (change) =>
      changeDue(change, now) ||
      secondReadingDue({ ...change, judgedAt: change.judged_at, firstJudgedAt: change.first_judged_at }, now),
  )
}

/** The second readings of the last seven days that found the gain gone. */
const readLostChanges = (sql: SQL, now: Date) =>
  rows(
    sql,
    Change,
    (tx) => tx`
    SELECT id, at, what, project, issue_id, figure, before, kind, verdict, after, judged_at, first_after,
      first_judged_at, source
    FROM factory.machine_changes
    WHERE first_judged_at IS NOT NULL AND verdict IN ('no effect', 'worse')
      AND judged_at > ${ago(now, SECOND_READING_DAYS * DAY_MS)} AND judged_at <= ${now}
    ORDER BY judged_at DESC`,
  )

async function changeSection(sql: SQL, input: Input): Promise<string[]> {
  const { now, repos } = input
  const [lost, due] = await Promise.all([readLostChanges(sql, now), readDueChanges(sql, now)])
  if (lost.length + due.length === 0) return ['- none']
  const head = (c: z.infer<typeof Change>): string =>
    `- change ${c.id}, ${stamp(c.at)}${c.issue_id ? ` ${c.issue_id}` : ''}`
  const said = (c: z.infer<typeof Change>, figures: string): string => {
    const words = `${c.what} ${c.figure} ${figures}`
    const private_ = (c.project !== null && !repos.open(c.project)) || hidden(input, words)
    return private_ ? WITHHELD : `${c.what}; ${c.figure}, ${figures}`
  }
  const lines = [
    ...lost.map((c) => {
      const figures = `worked at ${figureText(c.first_after)}, now ${figureText(c.after)}`
      return `${head(c)}: read again, ${c.verdict}: ${said(c, figures)}`
    }),
    ...due.map((c) => {
      if (c.verdict === null) return `${head(c)}: ${said(c, `before ${figureText(c.before)}`)}`
      const figures = `before ${figureText(c.before)}, worked at ${figureText(c.after)}`
      return `${head(c)}: judge again, is it still so: ${said(c, figures)}`
    }),
  ]
  return [
    ...lines.slice(0, MAX_CHANGES),
    ...(lines.length > MAX_CHANGES ? [`- ${lines.length - MAX_CHANGES} more`] : []),
  ]
}

export async function readThroughputManagerPacket(
  sql: SQL,
  input: {
    now: Date
    team: PacketTeamFacts
    cures: () => Promise<CureLines>
    /** what cures a CI target: the open Issues and the repairs that wait for their verdict */
    ciCures: () => Promise<readonly CureLimit[]>
    /** the muted finders, as lines of the landing rules */
    muted: () => Promise<string[]>
    self?: LandingSelf
  },
): Promise<PacketSection[]> {
  const { now, team } = input
  const projects = await loadOpenProjects(sql)
  const repos = reposOf(projects)
  const [named, issues] = await Promise.all([workNames(sql, repos), namedIssues(sql, team)])
  const shared: Input = { now, repos, named }
  const hide = (text: string): string => (named?.test(text) ? WITHHELD : text)
  const own = teamSections({ ...team, referrals: [], others: [] }, issues, repos, named).team
  const rest = teamSections({ ...team, own: [] }, issues, repos, named)
  const entries = await Promise.all([
    source('landing rules', () => landingLines(sql, { ...shared, muted: input.muted }, input.self)),
    Promise.resolve([
      ...wakeSection({ ...team, wakes: team.wakes.map((w) => ({ ...w, reason: hide(w.reason) })) }),
      ...own,
    ]),
    source('limit', () => limitSection(sql, shared, input.cures)),
    source('flow', () => flowSection(sql, shared)),
    source('steps', () => stepSection(sql, shared)),
    source('mini', () => miniSection(sql, shared)),
    source('red tests', () => testSection(sql, shared)),
    source('CI', () => ciSection(sql, shared, projects, input.ciCures)),
    source('changes', () => changeSection(sql, shared)),
    Promise.resolve([...rest.team, ...rest.acts]),
  ])
  return CAPS.map(([title, cap], index) => ({ n: index + 1, title, cap, entries: entries[index] ?? [] }))
}
