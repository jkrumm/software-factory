import type {
  MachineEntry,
  MachinesModel,
  Place,
  PlaceRun,
  PlacesModel,
  PlacesWindow,
} from '@software-factory/contract'
import { MACBOOK, OWNER_WORDS } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { GITHUB_SAMPLE_EVERY_MS } from '../kernel/github-cadence.ts'
import type { WaitKind } from '../domains/capacity/slots.ts'
import { MINI, STEP_LOAD_PER_CORE } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'
import { readGithubBudget, sameWindows } from './github-budget.ts'
import { MINI_PLACEMENT_SQL, miniCause } from './machine-use.ts'
import { slotRowsOn } from './machines.ts'
import { intervalEdges, levelsOf } from './now-means.ts'
import { machineOf, readAgentSpans, readMachineRows, SERIES_LEAD_MS, seriesPoints } from './now-series.ts'
import { overlapOf } from './throughput-account.ts'
import { stepProject } from './throughput-redact.ts'
import { isWorkRepo, type OpenProject } from './work.ts'

const HOUR_MS = 3_600_000
const WINDOW_HOURS: Record<PlacesWindow, number> = { '24h': 24, '7d': 168 }
/** A host that answered this recently and takes no work is off by its own word, not silent. */
const SILENT_MS = 10 * 60_000

const SlotRow = z.object({
  name: z.string(),
  host: z.string().nullable(),
  slot: z.number().nullable(),
  leased_until: z.date().nullable(),
  seen_at: z.date(),
  requested_at: z.date(),
  granted_at: z.date().nullable(),
  why_kind: z.string().nullable(),
  cwd: z.string().nullable(),
})
type SlotRow = z.infer<typeof SlotRow>

const HourRow = z.object({
  host: z.string(),
  hour: z.date(),
  share: z.number().nullable(),
  at_limit: z.coerce.number(),
})
const Reading = z.object({ at: z.date(), reset_at: z.date(), used: z.number().int(), limit_total: z.number().int() })
const Span = z.object({ s: z.coerce.date(), e: z.coerce.date() })
const Placement = z.object({ reason: z.string().nullable(), why: z.string().nullable() })

/** What holds a waiting step, in words, from the gate the grant named (`capacity_slots.why_kind`). */
const HOLDS: Partial<Record<string, string>> = {
  slots: 'for a free slot',
  memory: 'for memory',
  swap: 'for swap to fall',
  load: 'for the load to fall',
  unsized: 'to be measured first',
  line: 'behind the steps before them',
  cores: 'for free cores',
  class: 'for the Apple step ahead to end',
  host: 'for another machine',
  limit: 'for a place here, as others could run them',
} satisfies Record<WaitKind, string>

/** Why a waiting step is not sent to another machine, from the placement it was stored with. */
const ELSEWHERE: Partial<Record<ReturnType<typeof miniCause>, readonly [one: string, many: string]>> = {
  needs_mini: ['needs the mini', 'need the mini'],
  not_recognised: ['runs a command the others do not know', 'run a command the others do not know'],
  not_admitted: ['belongs to a project not set up for the others', 'belong to a project not set up for the others'],
  no_room_or_away: ['found the others full or away', 'found the others full or away'],
  held_after_red: ['is kept here after a red run', 'are kept here after a red run'],
  waited_for_host: ['waited for another machine first', 'waited for another machine first'],
  quick_lane: ['is too short to send away', 'are too short to send away'],
}

/** A machine's reasons less its load line; null: it had no other. */
const withoutLoad = (reason: string | null): string | null =>
  reason
    ?.split('; ')
    .filter((words) => !words.startsWith('load '))
    .join('; ') || null

const SENTENCE_NAMES: Partial<Record<string, string>> = { mini: 'the mini', VPS: 'the VPS', MacBook: 'the MacBook' }

const list = (words: readonly string[]): string =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
const count = <K>(keys: readonly K[]): [K, number][] => {
  const sums = new Map<K, number>()
  for (const key of keys) sums.set(key, (sums.get(key) ?? 0) + 1)
  return [...sums].toSorted((a, b) => b[1] - a[1])
}

/** The Issue a lead's worktree names (`…/factory-<issue>-<attempt>`). */
const issueOf = (cwd: string | null): number | null => {
  const found = /\/factory-(\d+)-\d+(?:\/|$)/.exec(cwd ?? '')?.[1]
  return found === undefined ? null : Number(found)
}

function runsOf(rows: readonly SlotRow[], open: readonly OpenProject[], since: (row: SlotRow) => Date | null) {
  const runs: PlaceRun[] = []
  let work = 0
  for (const row of rows) {
    const product = stepProject(row.name)
    if (isWorkRepo(product, open)) work++
    else
      runs.push({
        product,
        step: row.name.slice(product.length + 1) || row.name,
        since: since(row)?.toISOString() ?? null,
        issue: issueOf(row.cwd),
      })
  }
  return { runs: runs.toSorted((a, b) => (a.since ?? '').localeCompare(b.since ?? '')), work }
}

/** The starts of the window's hours, oldest first, the running hour last. */
function hourStarts(now: Date, window: PlacesWindow): Date[] {
  const last = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS
  const n = WINDOW_HOURS[window]
  return Array.from({ length: n }, (_, i) => new Date(last - (n - 1 - i) * HOUR_MS))
}

const round = (n: number, places = 2): number => Math.round(n * 10 ** places) / 10 ** places

/** A machine's hours out of its minute samples; no sample at all: nothing was read. */
function sampled(starts: readonly Date[], rows: readonly z.infer<typeof HourRow>[]) {
  const by = new Map(rows.map((row) => [row.hour.getTime(), row]))
  const read = rows.some((row) => row.share !== null)
  return {
    hours: starts.map((start) => {
      const share = by.get(start.getTime())?.share ?? null
      return { at: start.toISOString(), share: share === null ? null : round(share) }
    }),
    minutesAtLimit: read ? rows.reduce((sum, row) => sum + row.at_limit, 0) : null,
  }
}

/**
 * GitHub's reads per hour, from the stored readings sorted by reset time: the highest share, and the minutes at the limit.
 * A reading stands until the next of its window, at most one sampling step, and time two windows both cover counts once.
 */
function readHours(rows: readonly z.infer<typeof Reading>[], now: Date): z.infer<typeof HourRow>[] {
  const hourOf = (ms: number) => Math.floor(ms / HOUR_MS) * HOUR_MS
  const shares = new Map<number, number>()
  const spent: [from: number, to: number][] = []
  for (const window of sameWindows(rows)) {
    const readings = window.toSorted((a, b) => a.at.getTime() - b.at.getTime())
    for (const [i, row] of readings.entries()) {
      const at = row.at.getTime()
      if (row.limit_total > 0) shares.set(hourOf(at), Math.max(shares.get(hourOf(at)) ?? 0, row.used / row.limit_total))
      const next = readings[i + 1]?.at.getTime() ?? Infinity
      const to = Math.min(next, window[0].reset_at.getTime(), now.getTime(), at + GITHUB_SAMPLE_EVERY_MS)
      if (row.used >= row.limit_total && to > at) spent.push([at, to])
    }
  }
  const held = new Map<number, number>()
  let covered = 0
  for (const [from, to] of spent.toSorted((a, b) => a[0] - b[0])) {
    for (let at = Math.max(from, covered); at < to; at = Math.min(to, hourOf(at) + HOUR_MS))
      held.set(hourOf(at), (held.get(hourOf(at)) ?? 0) + Math.min(to, hourOf(at) + HOUR_MS) - at)
    covered = Math.max(covered, to)
  }
  return [...shares].map(([hour, share]) => ({
    host: 'github-reads',
    hour: new Date(hour),
    share,
    at_limit: Math.round((held.get(hour) ?? 0) / 60_000),
  }))
}

/**
 * A machine's running checks and agents at work per point, each the mean of the hour around it, with the products whose
 * checks ran in that hour. The checks and the gaps are the Overview's (`machineOf`).
 */
function lanesOf(
  points: ReturnType<typeof seriesPoints>,
  key: string,
  rows: Awaited<ReturnType<typeof readMachineRows>>,
  agents: Awaited<ReturnType<typeof readAgentSpans>>,
  open: readonly OpenProject[],
): NonNullable<Place['lane']> {
  const machine = machineOf(points, rows, { key, name: key })
  const held = rows.holds.get(key)
  const working = levelsOf(points, intervalEdges(agents.get(key) ?? []))
  return points.map(({ at, from, to }, i) => {
    const read = machine.load[i] !== null
    const names = new Set<string>()
    let work = false
    for (const [n, name] of (read ? (held?.name ?? []) : []).entries()) {
      if ((held?.from[n] ?? to) >= to || (held?.to[n] ?? from) <= from) continue
      const product = stepProject(name)
      if (isWorkRepo(product, open)) work = true
      else names.add(product)
    }
    return {
      at: new Date(at).toISOString(),
      checks: machine.checks[i] ?? null,
      agents: read ? (working[i]?.mean ?? 0) : null,
      products: [...[...names].toSorted(), ...(work ? ['other work'] : [])],
    }
  })
}

/** GitHub's jobs per hour: the job seconds of each hour over an hour of the limit. */
function jobHours(
  starts: readonly Date[],
  now: Date,
  jobs: readonly z.infer<typeof Span>[],
  limit: number,
  read: boolean,
) {
  const from = starts[0] as Date
  const held = starts.map(() => 0)
  for (const job of jobs) {
    const s = Math.max(job.s.getTime(), from.getTime())
    const e = Math.min(job.e.getTime(), now.getTime())
    for (let i = Math.floor((s - from.getTime()) / HOUR_MS); i < starts.length; i++) {
      const start = (starts[i] as Date).getTime()
      if (start >= e) break
      held[i] = (held[i] as number) + Math.max(0, Math.min(e, start + HOUR_MS) - Math.max(s, start))
    }
  }
  return {
    hours: starts.map((start, i) => ({
      at: start.toISOString(),
      share: read
        ? round((held[i] as number) / (Math.min(HOUR_MS, now.getTime() - start.getTime()) || 1) / limit)
        : null,
    })),
    minutesAtLimit: read ? Math.round(overlapOf(jobs, { from, to: now }, limit).minutesAtCap) : null,
    peak: read ? overlapOf(jobs, { from, to: now }, limit).peak : null,
  }
}

function stateOf(input: { off: boolean; used: number | null; limit: number | null; blocked: boolean }): Place['state'] {
  if (input.off) return 'off'
  if (input.blocked) return 'full'
  if (input.used === null || input.limit === null) return 'unread'
  return input.used >= input.limit ? 'full' : 'room'
}

/** The sentence about the machines, built from their states. */
function headOf(machines: readonly Place[]): PlacesModel['head'] {
  const named = (places: readonly Place[]) => places.map((p) => SENTENCE_NAMES[p.name] ?? p.name)
  const clause = (places: readonly Place[], one: string, many: string) =>
    places.length === 0 ? null : `${list(named(places))} ${places.length === 1 ? one : many}`
  const full = machines.filter((p) => p.state === 'full')
  const room = machines.filter((p) => p.state === 'room')
  const silent = machines.filter((p) => p.silent)
  const resting = machines.filter((p) => p.resting && !p.silent)
  const off = machines.filter((p) => p.state === 'off' && !p.silent && !p.resting)
  const unread = machines.filter((p) => p.state === 'unread')
  const clauses = [
    clause(full, 'is full', 'are full'),
    clause(room, 'has room', 'have room'),
    clause(silent, 'does not answer', 'do not answer'),
    clause(resting, 'is resting', 'are resting'),
    clause(off, 'takes no work', 'take no work'),
    clause(unread, 'is not read', 'are not read'),
  ].filter((c) => c !== null)
  const words = room.length === machines.length ? 'Every machine has room' : clauses.join(', ')
  const title = words.charAt(0).toUpperCase() + words.slice(1)
  const lines = full
    .filter((p) => p.waiting.length + p.workWaiting > 0)
    .map((p) => {
      const n = p.waiting.length + p.workWaiting
      const waits = `${n} ${n === 1 ? 'check waits' : 'checks wait'} for ${SENTENCE_NAMES[p.name] ?? p.name}`
      return { waits: `${waits}.`, line: `${waits}${p.waitingWhy ? `, ${p.waitingWhy}` : ''}.` }
    })
  const all = (key: 'waits' | 'line') => (lines.length === 0 ? null : lines.map((one) => one[key]).join(' '))
  return { title, line: all('line'), waits: all('waits') }
}

/**
 * Where work runs, as the Machines room draws it: each machine with what `read machines` says of it now, its hours, what runs
 * there and who waits; then GitHub's hosted jobs and API reads. A work repo's steps are counted, never named.
 */
export async function readPlaces(
  sql: SQL,
  input: {
    now: Date
    window: PlacesWindow
    machines: MachinesModel
    ciCapJobs: number
    open: readonly OpenProject[]
  },
): Promise<PlacesModel> {
  const { now, window, open } = input
  const starts = hourStarts(now, window)
  const from = starts[0] as Date
  // the lanes under the load bars are the last day's alone, as the Overview's series
  const points = window === '24h' ? seriesPoints(now, window, WINDOW_HOURS[window] * HOUR_MS) : []
  const origin = new Date(now.getTime() - WINDOW_HOURS[window] * HOUR_MS - SERIES_LEAD_MS)
  const [lanes, found, github] = await Promise.all([
    points.length === 0
      ? null
      : Promise.all([readMachineRows(sql, { now, origin }), readAgentSpans(sql, { now, origin })]),
    boundedRead(sql, 5_000, async (tx) => {
      const slots: unknown[] = await tx`
        SELECT name, host, slot, leased_until, seen_at, requested_at, granted_at, why_kind, cwd
        FROM factory.capacity_slots ORDER BY requested_at, name`
      const hours: unknown[] = await tx`
        SELECT ${MINI} AS host, date_trunc('hour', at, 'UTC') AS hour, avg(load / nullif(load_ceiling, 0))::float8 AS share,
          count(*) FILTER (WHERE load >= load_ceiling) AS at_limit
        FROM factory.host_samples WHERE at >= ${from} AND at <= ${now} GROUP BY 1, 2
        UNION ALL
        SELECT host, date_trunc('hour', at, 'UTC'), avg(load / nullif(cores * ${STEP_LOAD_PER_CORE}::int, 0))::float8,
          count(*) FILTER (WHERE load >= cores * ${STEP_LOAD_PER_CORE}::int)
        FROM factory.step_host_samples WHERE at >= ${from} AND at <= ${now} GROUP BY 1, 2`
      const spans: unknown[] = await tx`
        SELECT (span ->> 0)::timestamptz AS s, (span ->> 1)::timestamptz AS e
        FROM factory.ci_runs r, jsonb_array_elements(r.job_spans) AS span
        WHERE r.finished_at > ${from} AND NOT coalesce(r.self_hosted, false)
          AND (span ->> 0)::timestamptz < ${now} AND (span ->> 1)::timestamptz > ${from}`
      const ledger: unknown[] = await tx`SELECT 1 FROM factory.ci_runs WHERE finished_at > ${from} LIMIT 1`
      const reads: unknown[] = await tx`
        SELECT at, reset_at, used, limit_total FROM factory.github_budget
        WHERE at >= ${from} AND at <= ${now} ORDER BY reset_at, at LIMIT 20000`
      // why a step in the mini's line was not sent elsewhere: the placement written when it asked
      // live waiters only: a killed one's row lingers until a later slot call prunes it
      const { waiting } = slotRowsOn(
        slots.map((raw) => SlotRow.parse(raw)),
        MINI,
        now,
      )
      const placements: unknown[] = []
      for (const row of waiting.slice(0, 40)) {
        const [placed]: unknown[] = await tx`
          SELECT p.reason, p.why FROM (SELECT ${row.name}::text AS name, ${MINI}::text AS host, ${now}::timestamptz AS at,
            ${now.getTime() - row.requested_at.getTime()}::bigint AS duration_ms) c
          ${tx.unsafe(MINI_PLACEMENT_SQL)} WHERE p.reason IS NOT NULL`
        if (placed) placements.push(placed)
      }
      return { slots, hours, reads, spans, ledger: ledger.length > 0, placements }
    }),
    readGithubBudget(sql, now),
  ])
  const slots = found.slots.map((raw) => SlotRow.parse(raw))
  const hourRows = [
    ...found.hours.map((raw) => HourRow.parse(raw)),
    ...readHours(
      found.reads.map((raw) => Reading.parse(raw)),
      now,
    ),
  ]
  const spans = found.spans.map((raw) => Span.parse(raw))
  const causes = count(
    found.placements.flatMap((raw) => {
      const row = Placement.parse(raw)
      const words = ELSEWHERE[miniCause(row.reason, row.why)]
      return words ? [words] : []
    }),
  )

  const machine = (entry: MachineEntry): Place => {
    const on = slotRowsOn(slots, entry.name, now)
    const running = runsOf(on.running, open, (row) => row.granted_at)
    const waiting = runsOf(on.waiting, open, (row) => row.requested_at)
    // a host that offers no step slot takes no work, however low its load: a draining MacBook
    const off = entry.state === 'off' || entry.steps.slots === 0
    const silent =
      entry.state === 'off' &&
      (entry.lastContactAt === null || now.getTime() - Date.parse(entry.lastContactAt) > SILENT_MS)
    const used = off ? null : entry.load
    const limit = off ? null : entry.loadCeiling
    const holds = count(on.waiting.flatMap((row) => HOLDS[row.why_kind ?? ''] ?? []))
    const why = [
      holds[0]?.[0] ?? null,
      ...(entry.name === MINI && causes[0]
        ? [`${causes[0][1]} of them ${causes[0][0][causes[0][1] === 1 ? 0 : 1]}`]
        : []),
    ].filter((words) => words !== null)
    const slotCount = entry.steps.slots
    const blocked = entry.state === 'constrained' || on.waiting.length > 0
    const state = stateOf({ off, used, limit, blocked })
    return {
      key: entry.name,
      kind: 'machine',
      name: entry.presence !== null ? MACBOOK : (OWNER_WORDS[entry.name] ?? entry.name),
      state,
      reason:
        // over its limit the figure already says "41 of 36 load"
        (used !== null && limit !== null && used > limit ? withoutLoad(entry.reason) : entry.reason) ??
        (on.waiting.length > 0 && !(slotCount !== null && running.runs.length + running.work >= slotCount)
          ? 'work stands in line'
          : null) ??
        (state === 'full' && slotCount !== null && running.runs.length + running.work >= slotCount
          ? slotCount === 1
            ? 'its one slot is busy'
            : `all ${slotCount} slots are busy`
          : null),
      ...(entry.resting && !silent ? { resting: true } : {}),
      silent,
      since: silent ? entry.lastContactAt : null,
      used,
      limit,
      unit: 'load',
      memoryUsedPct: entry.usage.memoryUsedPct,
      memoryPressure: entry.usage.memoryPressure,
      running: running.runs,
      waiting: waiting.runs,
      workRunning: running.work,
      workWaiting: waiting.work,
      waitingWhy: why.length === 0 ? null : why.join('; '),
      ...sampled(
        starts,
        hourRows.filter((row) => row.host === entry.name),
      ),
      peak: null,
      ...(lanes === null ? {} : { lane: lanesOf(points, entry.name, lanes[0], lanes[1], open) }),
    }
  }

  const gh = (
    over: Pick<Place, 'key' | 'name' | 'state' | 'reason' | 'used' | 'limit' | 'unit' | 'hours' | 'minutesAtLimit'> & {
      peak?: number | null
    },
  ): Place => ({
    peak: null,
    kind: 'github',
    silent: false,
    since: null,
    memoryUsedPct: null,
    memoryPressure: null,
    running: [],
    waiting: [],
    workRunning: 0,
    workWaiting: 0,
    waitingWhy: null,
    ...over,
  })
  const jobs = (held: readonly z.infer<typeof Span>[], limit: number) =>
    gh({
      key: 'github-jobs',
      name: "GitHub's jobs",
      state: 'unread',
      // the ledger holds finished runs alone: how many jobs run this minute is in none of the factory's records
      reason: 'a job is counted once its run has finished',
      used: null,
      limit,
      unit: 'jobs',
      ...jobHours(starts, now, held, limit, found.ledger),
    })
  const open_ = github.findLast((hour) => Date.parse(hour.resetAt) > now.getTime() && hour.limit > 0)
  const places = [
    ...input.machines.machines.map(machine),
    // a macOS job holds a place of both limits: the account's counts every hosted job
    jobs(spans, input.ciCapJobs),
    gh({
      key: 'github-reads',
      name: "GitHub's reads",
      state: stateOf({ off: false, used: open_?.used ?? null, limit: open_?.limit ?? null, blocked: false }),
      reason: open_ ? null : 'not read this hour',
      used: open_?.used ?? null,
      limit: open_?.limit ?? null,
      unit: 'reads',
      ...sampled(
        starts,
        hourRows.filter((row) => row.host === 'github-reads'),
      ),
    }),
  ]
  return { at: now.toISOString(), window, head: headOf(places.filter((p) => p.kind === 'machine')), places }
}
