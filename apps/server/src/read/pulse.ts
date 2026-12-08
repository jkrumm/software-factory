import type { SQL } from 'bun'
import * as z from 'zod'
import {
  type HoldKind,
  type MachineModel,
  type OpenIssueState,
  PULSE_HOLD_EXCEPTION_DAYS,
  PULSE_STALE_MS,
  type PulseEvidence,
  type PulseException,
  type PulseHold,
  type PulseModel,
  type PulseState,
  pulseReasonOf,
  pulseStateOf,
  type QueueStatesView,
  QUEUE_REASONS,
  reasonOf,
} from '@software-factory/contract'
import { liveQueueRows, QueueRow, type QueueReasons, readOpenIssueRows, readShippedHourly, switchesOf } from './flow.ts'
import { projectOf } from '../kernel/project-of.ts'
import { isWorkRepo, loadOpenProjects, REDACTED_REPO } from './work.ts'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** A rise needs this ratio of the recent figure to the one before. */
const RISING = 1.5
/** The test wait is a rising reason only above this median (ms); the load only above this share of its ceiling. */
const WAIT_FLOOR_MS = 30_000
const LOAD_FLOOR = 0.5
/** The recent window of both trends, hours; the figure before is the 24 hours ahead of it. */
const RECENT_HOURS = 2

/** One open Issue as the Pulse needs it; the queue reason is the one the capacity use case gave it while it is queued. */
export interface PulseIssue {
  id: string
  repo: string
  state: OpenIssueState
  waitReason: string | null
  since: Date
  /** `gate` and `ref`: a gate reason's kind and what it names */
  queue: { kind: string; message: string; opensAt: string | null; gate?: string; ref?: string } | null
}

/** The test line as the slots show it now. */
export interface SlotsReading {
  total: number
  busy: number
  waiting: number
  /** the median of how long the waiters have waited so far */
  medianWaitMs: number
}

export interface TestsReading {
  slots: SlotsReading | null
  /** the median step of the last day; null: none ran */
  medianStepMs: number | null
  /** the median wait for a slot of the steps that ended in the last 2 hours, and of the 24 hours before */
  waitRecentMs: number | null
  waitBeforeMs: number | null
}

export interface HostReading {
  load: number | null
  loadCeiling: number
  /** the mean load of the last 2 hours, and of the 24 hours before */
  loadRecent: number | null
  loadBefore: number | null
  memory: { swapoutMbPer300s: number; swapUsedPct: number } | null
  memoryCeilings: { swapoutMbPer300s: number; swapUsedPct: number }
}

export interface PulseFacts {
  now: Date
  issues: readonly PulseIssue[]
  /** false: the capacity use case gave no queue reasons, so a queued Issue's hold or limit is unknown and the answer is stale */
  queueRead: boolean
  switches: QueueStatesView['switches']
  /** per Issue the open Issue it waits for (an `after` edge not yet satisfied; a broken one counts though its blocker is closed) */
  blockers: ReadonlyMap<string, string>
  /** Issues closed done or healed in 168 hourly windows ending at `now`, oldest first */
  shippedHourly: readonly number[]
  /** Issues filed in 7 daily windows ending at `now`, oldest first */
  filedPerDay: readonly number[]
  /** when the newest host reading was taken; null: none */
  readingAt: Date | null
  /** projects with an open incident: red in production */
  production: readonly { project: string; incidents: number; incidentAt: Date }[]
  tests: TestsReading | null
  host: HostReading | null
  /** the project an Issue's repo text (a name, a path, a worktree) belongs to; the repo itself when none does */
  projectOf: (repo: string) => string
  /** a project the reader may not read: its name, its drain's command and reason go */
  hidden: (project: string) => boolean
  /** a project's name as the reader may see it */
  nameOf: (project: string) => string
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)
const iso = (date: Date): string => date.toISOString()
const round1 = (value: number): number => Math.round(value * 10) / 10

/** The median of a list; 0 for none. */
function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length / 2
  return sorted.length % 2 === 1 ? (sorted[Math.floor(mid)] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

const minutes = (ms: number): string => `${round1(ms / 60_000)} min`
const hoursWords = (ms: number): string => `${Math.floor(ms / HOUR_MS)} h`

const stateInput = (issue: PulseIssue) => ({
  state: issue.state,
  waitReason: issue.waitReason,
  queueKind: issue.queue?.kind ?? null,
})

const wordOf = (issue: PulseIssue): string =>
  reasonOf({ state: issue.state, waitReason: issue.waitReason, queueKind: issue.queue?.kind ?? null })?.word ??
  'unknown'

/** The drain that holds an Issue: its project's own, else the whole queue's. */
function drainOf(issue: Pick<PulseIssue, 'repo'>, facts: Pick<PulseFacts, 'projectOf' | 'switches'>) {
  const project = facts.projectOf(issue.repo)
  const own = facts.switches.projects[project]
  if (own?.state === 'drain') return { project: project as string | null, switch: own }
  return facts.switches.queue?.state === 'drain' ? { project: null, switch: facts.switches.queue } : null
}

export function holdOf(
  issue: PulseIssue,
  facts: Pick<PulseFacts, 'projectOf' | 'switches' | 'blockers' | 'hidden' | 'nameOf'>,
): PulseHold {
  const kind = (issue.queue?.kind ?? 'spec') as HoldKind
  const base: PulseHold = {
    issue: issue.id,
    kind,
    since: iso(issue.since),
    setBy: null,
    reason: null,
    project: null,
    release: null,
    until: null,
    after: null,
  }
  // an owner gate is lifted by its answer; `opensAt` is its default's date, null with none
  if (kind === 'gate' && issue.queue?.gate === 'owner')
    return { ...base, release: `factory gate answer ${issue.queue.ref} --answer "..."`, until: issue.queue.opensAt }
  // a date's `opensAt` is its time, a gate's the next time the planning pass reads it
  if (kind === 'date' || kind === 'gate') return { ...base, until: issue.queue?.opensAt ?? null }
  if (kind === 'chain') return { ...base, after: facts.blockers.get(issue.id) ?? null }
  if (kind === 'plan_paused' || kind === 'plan_shelved') {
    // the plan hold's own fields beside the reason (`ChainReason`)
    const held = (issue.queue ?? {}) as { ref?: string; by?: string; since?: string }
    // a plan is `<project>/<plan>`: a hidden project's is never named
    const named = held.ref && !facts.hidden(held.ref.split('/')[0] ?? '') && !facts.hidden(facts.projectOf(issue.repo))
    return {
      ...base,
      since: held.since ?? base.since,
      setBy: held.by === 'owner' || held.by === 'orchestrator' ? held.by : null,
      release: named ? `factory plan resume ${held.ref} --reason "..."` : null,
    }
  }
  if (kind !== 'drain') return base
  const drain = drainOf(issue, facts)
  const hidden = drain?.project != null && facts.hidden(drain.project)
  const release = hidden ? null : `factory queue set run${drain?.project ? ` --project ${drain.project}` : ''}`
  if (!drain) return { ...base, release }
  return {
    ...base,
    since: drain.switch.setAt,
    setBy: drain.switch.setBy,
    reason: hidden ? null : drain.switch.reason,
    project: drain.project === null ? null : facts.nameOf(drain.project),
    release,
    until: drain.switch.until,
  }
}

/** The rising queue reason with the highest ratio: the test wait or the load. */
function trendOf(facts: PulseFacts): PulseModel['flow']['trend'] {
  const rises: NonNullable<PulseModel['flow']['trend']>[] = []
  const tests = facts.tests
  if (tests?.waitRecentMs != null && tests.waitBeforeMs != null && tests.waitBeforeMs > 0) {
    const ratio = tests.waitRecentMs / tests.waitBeforeMs
    if (ratio >= RISING && tests.waitRecentMs >= WAIT_FLOOR_MS)
      rises.push({
        reason: 'tests',
        ratio: round1(ratio),
        words: `rising test wait: median ${minutes(tests.waitRecentMs)} over the last ${RECENT_HOURS} h against ${minutes(tests.waitBeforeMs)} before`,
      })
  }
  const host = facts.host
  if (host?.loadRecent != null && host.loadBefore != null && host.loadBefore > 0) {
    const ratio = host.loadRecent / host.loadBefore
    if (ratio >= RISING && host.loadRecent >= LOAD_FLOOR * host.loadCeiling)
      rises.push({
        reason: 'load',
        ratio: round1(ratio),
        words: `rising load: ${round1(host.loadRecent)} over the last ${RECENT_HOURS} h against ${round1(host.loadBefore)} before (ceiling ${host.loadCeiling})`,
      })
  }
  return rises.sort((a, b) => b.ratio - a.ratio)[0] ?? null
}

/** The test line is long by the admission's own rule: more steps wait than run, for longer than a step takes. */
const lineLong = (tests: TestsReading | null): boolean =>
  tests?.slots != null &&
  tests.medianStepMs !== null &&
  tests.slots.waiting > tests.slots.busy &&
  tests.slots.medianWaitMs > tests.medianStepMs

function evidenceOf(reason: string, facts: PulseFacts, firstMessage: string | null, holding: number): PulseEvidence {
  const { tests, host } = facts
  if (reason === 'tests' && tests?.slots) {
    const { slots } = tests
    const step = tests.medianStepMs === null ? 'no step ran in the last day' : `a ${minutes(tests.medianStepMs)} step`
    return {
      reason,
      words: `${slots.busy > slots.total ? `${slots.busy} test slots busy, over the aim of ${slots.total}` : `${slots.busy} of ${slots.total} test slots busy`}, ${slots.waiting} steps waiting, median wait ${minutes(slots.medianWaitMs)} against ${step}`,
      figures: {
        slotsBusy: slots.busy,
        slotsTotal: slots.total,
        stepsWaiting: slots.waiting,
        medianWaitMs: Math.round(slots.medianWaitMs),
        medianStepMs: tests.medianStepMs,
      },
    }
  }
  if (reason === 'load' && host?.load != null)
    return {
      reason,
      words: `load ${round1(host.load)} against a ceiling of ${host.loadCeiling}`,
      figures: { load: round1(host.load), loadCeiling: host.loadCeiling },
    }
  if (reason === 'memory' && host?.memory)
    return {
      reason,
      words: `swapouts ${Math.round(host.memory.swapoutMbPer300s)} MiB/300 s (ceiling ${host.memoryCeilings.swapoutMbPer300s}), swap in use ${round1(host.memory.swapUsedPct)} % (ceiling ${host.memoryCeilings.swapUsedPct})`,
      figures: {
        swapoutMbPer300s: host.memory.swapoutMbPer300s,
        swapUsedPct: host.memory.swapUsedPct,
        swapoutCeiling: host.memoryCeilings.swapoutMbPer300s,
        swapUsedCeiling: host.memoryCeilings.swapUsedPct,
      },
    }
  return {
    reason,
    words: firstMessage ?? `${holding} ready Issues wait on it`,
    figures: { issues: holding, ...(reason === 'aim' ? aimFigures(firstMessage) : {}) },
  }
}

/** The two figures of the lead aim's refusal (`aimRefusal`, which writes the message), so a screen can draw them. */
function aimFigures(message: string | null): Record<string, number> {
  const [, aim, running] = /takes (\d+) leads .*, (\d+) run$/.exec(message ?? '') ?? []
  return aim && running ? { leadsAim: Number(aim), leadsRunning: Number(running) } : {}
}

/** The resources with a reading that are within their line: not the limit, and nothing says otherwise. */
function notLimitsOf(facts: PulseFacts, limiting: ReadonlySet<string>): PulseModel['notLimits'] {
  const out: PulseModel['notLimits'] = []
  const { host, tests } = facts
  if (host?.load != null && host.load <= host.loadCeiling && !limiting.has('load'))
    out.push(evidenceOf('load', facts, null, 0))
  if (
    host?.memory &&
    host.memory.swapoutMbPer300s <= host.memoryCeilings.swapoutMbPer300s &&
    host.memory.swapUsedPct <= host.memoryCeilings.swapUsedPct &&
    !limiting.has('memory')
  )
    out.push(evidenceOf('memory', facts, null, 0))
  if (tests?.slots && !lineLong(tests) && !limiting.has('tests')) out.push(evidenceOf('tests', facts, null, 0))
  return out
}

/** The ready reason that holds the most ready Issues; `none` and `settling` are Issues nothing keeps out, not a limit. */
function limitOf(
  ready: readonly PulseIssue[],
  facts: PulseFacts,
): { limit: PulseModel['limit']; limiting: Set<string> } {
  const counts = new Map<string, { count: number; message: string | null }>()
  for (const issue of ready) {
    const kind = issue.queue?.kind
    if (!kind) continue
    const seen = counts.get(kind)
    counts.set(kind, { count: (seen?.count ?? 0) + 1, message: seen?.message ?? issue.queue?.message ?? null })
  }
  const order = (reason: string): number => (QUEUE_REASONS as readonly string[]).indexOf(reason)
  const ranked = [...counts].sort((a, b) => b[1].count - a[1].count || order(a[0]) - order(b[0]))
  const top = ranked[0]
  if (!top) return { limit: null, limiting: new Set() }
  const reasons = ranked.filter(([, seen]) => seen.count === top[1].count).map(([reason]) => reason)
  // the lead aim is what the test line and the load allow: when it holds the Issues, those two hold them with it
  if (reasons.includes('aim')) {
    if (lineLong(facts.tests) && !reasons.includes('tests')) reasons.push('tests')
    const host = facts.host
    if (host?.load != null && host.load >= host.loadCeiling && !reasons.includes('load')) reasons.push('load')
  }
  return {
    limit: {
      reasons,
      issues: top[1].count,
      ready: ready.length,
      evidence: reasons.map((reason) =>
        evidenceOf(reason, facts, counts.get(reason)?.message ?? null, counts.get(reason)?.count ?? top[1].count),
      ),
    },
    limiting: new Set(reasons),
  }
}

function flowOf(facts: PulseFacts, ready: number): PulseModel['flow'] {
  const hourly = facts.shippedHourly
  const last = hourly.at(-1) ?? 0
  const median = medianOf(hourly)
  const shipped24 = sum(hourly.slice(-24))
  let quiet = 0
  while (quiet < hourly.length && hourly[hourly.length - 1 - quiet] === 0) quiet++
  const hoursSinceShip = quiet >= hourly.length ? null : quiet
  const figures = `${last} shipped in the last hour, median hour ${round1(median)}`
  const idle = last === 0 && ready > 0
  const pace = idle ? 'idle' : last > median ? 'above' : last < median ? 'under' : 'level'
  const against = last > median ? 'above' : last < median ? 'under' : 'at'
  const line = idle
    ? hoursSinceShip === null
      ? 'nothing shipped in 7 days while ready work waits'
      : `nothing shipped for ${hoursSinceShip} h while ready work waits`
    : `${figures}: ${against} recent pace`
  return {
    shippedLastHour: last,
    medianHour: round1(median),
    shippedLast24h: shipped24,
    hoursSinceShip,
    pace,
    line,
    trend: trendOf(facts),
  }
}

function exceptionsOf(
  facts: PulseFacts,
  holds: readonly PulseHold[],
  scopes: ReadonlyMap<string, string>,
): PulseException[] {
  const out: PulseException[] = []
  const nowMs = facts.now.getTime()
  for (const issue of facts.issues) {
    if (issue.state !== 'waiting' || wordOf(issue) !== 'stalled') continue
    out.push({
      kind: 'stalled',
      issue: issue.id,
      project: facts.nameOf(facts.projectOf(issue.repo)),
      words: `the lead has ${wordOf(issue)} for ${hoursWords(nowMs - issue.since.getTime())}`,
    })
  }
  for (const row of facts.production)
    out.push({
      kind: 'red',
      issue: null,
      project: row.project,
      words: `${row.project} has ${row.incidents} open incident${row.incidents === 1 ? '' : 's'} in production`,
    })
  // a drain is one switch for many Issues: one exception per switch, grouped by the project as it is (never its redacted name)
  const drains = new Map<string, PulseHold[]>()
  for (const hold of holds) {
    if (hold.kind !== 'drain') continue
    const scope = scopes.get(hold.issue) ?? ''
    drains.set(scope, [...(drains.get(scope) ?? []), hold])
  }
  const old = (hold: PulseHold): boolean => nowMs - Date.parse(hold.since) > PULSE_HOLD_EXCEPTION_DAYS * DAY_MS
  for (const [scope, held] of drains) {
    const first = held[0]
    if (!first || (first.setBy !== null && !old(first))) continue
    const name = scope === '' ? null : facts.nameOf(scope)
    const why = first.setBy === null ? 'no setter recorded' : `set by the ${first.setBy}`
    out.push({
      kind: 'hold',
      issue: null,
      project: name,
      words: `${name ?? 'the whole queue'} drains ${held.length} Issue${held.length === 1 ? '' : 's'} since ${first.since.slice(0, 10)}, ${why}`,
    })
  }
  // a date hold ends by the clock; the others are exceptions once older than the week
  for (const hold of holds)
    if ((hold.kind === 'chain' || hold.kind === 'spec') && old(hold))
      out.push({
        kind: 'hold',
        issue: hold.issue,
        project: null,
        words: `held by a ${hold.kind === 'chain' ? 'chain' : 'Spec'} since ${hold.since.slice(0, 10)}`,
      })
  return out
}

/** The Pulse without its headline and horizon: `GET /v1/pulse` attaches them (`pulse-headline.ts`). */
export type PulseReading = Omit<PulseModel, 'headline' | 'horizon'>

/** The Pulse from its facts: pure, so a fixture answers it. */
export function pulseOf(facts: PulseFacts): PulseReading {
  const by: Record<PulseState, PulseIssue[]> = { running: [], waiting: [], ready: [], held: [] }
  for (const issue of facts.issues) by[pulseStateOf(stateInput(issue))].push(issue)
  const states = Object.fromEntries(
    (Object.keys(by) as PulseState[]).map((state) => {
      const reasons: Record<string, number> = {}
      for (const issue of by[state]) {
        const key = pulseReasonOf(stateInput(issue))
        reasons[key] = (reasons[key] ?? 0) + 1
      }
      return [
        state,
        {
          count: by[state].length,
          issues: by[state].map((issue) => issue.id),
          reasons: state === 'running' ? {} : reasons,
        },
      ]
    }),
  ) as PulseModel['states']

  const holds = by.held.map((issue) => holdOf(issue, facts))
  const waits = by.waiting.map((issue) => ({
    issue: issue.id,
    state: 'waiting' as const,
    reason: issue.waitReason ?? 'unknown',
    word: wordOf(issue),
    since: iso(issue.since),
  }))
  const held = by.held.map((issue, i) => ({
    issue: issue.id,
    state: 'held' as const,
    reason: issue.queue?.kind ?? 'unknown',
    word: wordOf(issue),
    since: holds[i]?.since ?? iso(issue.since),
  }))
  const oldest = [...waits, ...held]
    .sort((a, b) => a.since.localeCompare(b.since) || a.issue.localeCompare(b.issue))
    .slice(0, 3)

  const { limit, limiting } = limitOf(by.ready, facts)
  const shipped24 = sum(facts.shippedHourly.slice(-24))
  const perDay = Array.from({ length: 7 }, (_, day) => sum(facts.shippedHourly.slice(day * 24, day * 24 + 24)))
  const readingAgeMs = facts.readingAt ? facts.now.getTime() - facts.readingAt.getTime() : null
  return {
    at: iso(facts.now),
    stale: !facts.queueRead || readingAgeMs === null || readingAgeMs > PULSE_STALE_MS,
    readingAt: facts.readingAt ? iso(facts.readingAt) : null,
    flow: flowOf(facts, by.ready.length),
    exceptions: exceptionsOf(
      facts,
      holds,
      new Map(by.held.map((issue) => [issue.id, drainOf(issue, facts)?.project ?? ''])),
    ),
    states,
    oldest,
    holds,
    limit,
    notLimits: notLimitsOf(facts, limiting),
    runway: {
      ready: by.ready.length,
      shippedLast24h: shipped24,
      hours: shipped24 === 0 ? null : round1((by.ready.length / shipped24) * 24),
      basis: 'before new arrivals',
      filedPerDay: [...facts.filedPerDay],
      shippedPerDay: perDay,
    },
  }
}

const Edge = z.object({ issue_id: z.string(), after_issue: z.string() })
const Production = z.object({ repo: z.string(), incidents: z.number().int(), incident_at: z.date() })
const Filed = z.object({ bucket: z.number().int(), count: z.number().int() })
const Num = z.object({ value: z.number().nullable() })
const At = z.object({ at: z.date().nullable() })
const ProjectRow = z.object({ name: z.string(), repo: z.string() })
const Aim = z.object({ target: z.number().int() })

/** What the Pulse reads of the host: its load and the ceilings (`GET /v1/machine`). */
export type PulseHost = Omit<MachineModel, 'at'>

/** The Pulse over the database, the capacity use case's queue reasons, the host and the test slots. Read-only SQL. */
export async function readPulse(
  sql: SQL,
  options: {
    now: Date
    queue?: QueueReasons | null
    host?: PulseHost | null
    slots?: SlotsReading | null
    /** the read token: a work repo's name goes */ redact?: boolean
  },
): Promise<PulseReading> {
  const { now } = options
  const t = now.getTime()
  const openProjects = options.redact ? await loadOpenProjects(sql) : []
  const hidden = (project: string): boolean => options.redact === true && isWorkRepo(project, openProjects)
  const nameOf = (project: string): string => (hidden(project) ? REDACTED_REPO : project)
  const projects = ((await sql`SELECT name, repo FROM factory.planning_projects`) as unknown[]).map((raw) =>
    ProjectRow.parse(raw),
  )
  const projectName = (repo: string): string => projectOf(projects, repo)?.name ?? repo
  const median = async (column: 'wait' | 'duration', from: Date, to: Date): Promise<number | null> => {
    const [raw] =
      column === 'wait'
        ? await sql`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_ms)::float8 AS value FROM factory.step_costs WHERE at >= ${from} AND at < ${to}`
        : await sql`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::float8 AS value FROM factory.step_costs WHERE at >= ${from} AND at < ${to}`
    return Num.parse(raw ?? { value: null }).value
  }
  const mean = async (from: Date, to: Date): Promise<number | null> => {
    const [raw] =
      await sql`SELECT avg(load)::float8 AS value FROM factory.host_samples WHERE at >= ${from} AND at < ${to}`
    return Num.parse(raw ?? { value: null }).value
  }
  const recent = new Date(t - RECENT_HOURS * HOUR_MS)
  const before = new Date(t - (RECENT_HOURS + 24) * HOUR_MS)
  const [open, shippedHourly, filedRows, edgeRows, productionRows, newest] = await Promise.all([
    readOpenIssueRows(sql),
    readShippedHourly(sql, now),
    sql`
      SELECT (6 - floor(extract(epoch FROM ${now}::timestamptz - e.at) / 86400))::int AS bucket, count(*)::int AS count
      FROM factory.issue_events e
      WHERE e.kind = 'filed' AND e.version = 1 AND e.at > ${now}::timestamptz - interval '7 days' AND e.at <= ${now}
      GROUP BY bucket` as Promise<unknown[]>,
    sql`
      SELECT e.issue_id, e.after_issue FROM factory.planning_edges e
      JOIN factory.issues i ON i.id = e.issue_id AND i.state <> 'closed'
      JOIN factory.issues b ON b.id = e.after_issue
      WHERE e.satisfied_at IS NULL AND e.kind IN ('after', 'needs') AND (b.state <> 'closed' OR e.held_at IS NOT NULL) ORDER BY e.issue_id, e.after_issue` as Promise<
      unknown[]
    >,
    // red in production: an incident whose Issue is open (a regression is a stalled lead of its own)
    sql`
      SELECT i.repo, count(*)::int AS incidents, min(n.opened_at) AS incident_at
      FROM factory.intake_incidents n JOIN factory.issues i ON i.id = n.issue_id WHERE i.state <> 'closed'
      GROUP BY i.repo` as Promise<unknown[]>,
    sql`SELECT max(at) AS at FROM factory.host_samples WHERE at <= ${now}` as Promise<unknown[]>,
  ])
  const filedPerDay = Array<number>(7).fill(0)
  for (const raw of filedRows) {
    const row = Filed.parse(raw)
    if (row.bucket >= 0 && row.bucket < 7) filedPerDay[row.bucket] = row.count
  }
  const [waitRecent, waitBefore, medianStep, loadRecent, loadBefore, states, aims] = await Promise.all([
    median('wait', recent, now),
    median('wait', before, recent),
    median('duration', new Date(t - DAY_MS), now),
    mean(recent, now),
    mean(before, recent),
    sql`SELECT project, state, prio, set_at, set_by, reason, until FROM factory.capacity_queue_states` as Promise<
      unknown[]
    >,
    sql`SELECT target FROM factory.slot_aim` as Promise<unknown[]>,
  ])
  // the aim caps what the mini runs at once, as the grant and `read/machines.ts` read it
  const aim = aims[0] === undefined ? null : Aim.parse(aims[0]).target
  const slots = options.slots ? { ...options.slots, total: Math.max(1, aim ?? options.slots.total) } : null
  const queue = options.queue ?? null
  const switches = switchesOf(
    liveQueueRows(
      states.map((raw) => QueueRow.parse(raw)),
      now,
    ),
  )
  const host = options.host
  return pulseOf({
    now,
    queueRead: queue !== null,
    issues: open.map((row) => ({
      id: row.id,
      repo: row.repo,
      state: row.state,
      waitReason: row.wait_reason,
      since: row.since,
      queue: row.state === 'queued' || row.state === 'settling' ? (queue?.get(row.id) ?? null) : null,
    })),
    switches,
    blockers: new Map(edgeRows.map((raw) => Edge.parse(raw)).map((row) => [row.issue_id, row.after_issue] as const)),
    shippedHourly,
    filedPerDay,
    readingAt: At.parse(newest[0] ?? { at: null }).at,
    production: productionOf(
      productionRows.map((raw) => Production.parse(raw)).map((row) => ({ ...row, project: projectName(row.repo) })),
    ).map((row) => ({ ...row, project: nameOf(row.project) })),
    tests: {
      slots,
      medianStepMs: medianStep,
      waitRecentMs: waitRecent,
      waitBeforeMs: waitBefore,
    },
    host: host
      ? {
          load: host.load,
          loadCeiling: host.loadCeiling,
          loadRecent,
          loadBefore,
          memory: host.memory,
          memoryCeilings: host.memoryCeilings,
        }
      : null,
    projectOf: projectName,
    hidden,
    nameOf,
  })
}

/** The incident rows per project: a project's repo texts (its name and its paths) are one project. */
function productionOf(
  rows: readonly { project: string; incidents: number; incident_at: Date }[],
): PulseFacts['production'] {
  const byProject = new Map<string, PulseFacts['production'][number]>()
  for (const row of rows) {
    const seen = byProject.get(row.project)
    byProject.set(row.project, {
      project: row.project,
      incidents: (seen?.incidents ?? 0) + row.incidents,
      incidentAt: seen && seen.incidentAt < row.incident_at ? seen.incidentAt : row.incident_at,
    })
  }
  return [...byProject.values()]
}
