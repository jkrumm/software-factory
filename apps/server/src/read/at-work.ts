import {
  AT_WORK_STATIONS,
  type AtWork,
  type AtWorkAgent,
  type AtWorkSay,
  type AtWorkStation,
  type WaitKind,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { MergeStandings } from '../domains/improve/ports.ts'
import type { RemoteLine } from '../kernel/transcript-line.ts'
import { STATION_OF, visitsOf } from '../kernel/visits.ts'
import { reportLine, requestPart } from '../kernel/telemetry.ts'
import { leadKeyOf } from './sessions.ts'
import { boundedRead } from './bounded.ts'
import { readOpenIssueRows } from './flow.ts'
import {
  CiRow,
  ciSpans,
  mergeSpans,
  type Placed,
  placing,
  ranInWorktree,
  readWaitRows,
  visitBreaks,
  type Rows,
  StepRow,
  stationOf,
  stepSpans,
  turnSpans,
  WindowRow,
} from './issue-spans.ts'
import { readProductRows } from './product-rows.ts'
import { type OpenStep, sayLine, stationWords } from './say.ts'
import { lastSentences } from './sentences.ts'
import { type SeatTable, readLeadSeats } from './seats.ts'
import { percentile } from './stats.ts'
import { REDACTED_TITLE } from './work.ts'
import { namedChange } from './short-name.ts'
import { readWaitNames, startedCause } from './wait-cause.ts'

/**
 * Every change with an agent at work and the station it stands at (`GET /v1/at-work`): the station rule of
 * `issue-spans.ts`, over sources read once for all of them. Its rows are the open rows the now read counts, so the two
 * agree. A work repo's change carries no words. Read-only SQL; the host is asked outside the transaction.
 */

const TIMEOUT_MS = 5_000
const LINE_TIMEOUT_MS = 2_000
const DAY_MS = 86_400_000
/** How far back the finished changes are read for what a station usually takes, and how many it takes to say so. */
const SAMPLE_DAYS = 7
const SAMPLE_MIN = 10
/** Nothing is stuck at a station under this many seconds, whatever its usual: ten minutes. */
const STUCK_FLOOR_S = 600
/** The runs in a change's worktrees: a check, a step or a merge window run in its lead's directory. */
const WORKTREES = '%/.claude/worktrees/factory-%'

const date = z.coerce.date()
const nullDate = z.coerce.date().nullable()
const AttemptRow = z.object({
  issue_id: z.string(),
  attempt: z.coerce.number(),
  branch: z.string().nullable(),
  worktree: z.string().nullable(),
  started_at: nullDate,
  first_try_at: date,
  gone_at: nullDate,
})
const HookRow = z.object({
  issue_id: z.string(),
  session: z.string(),
  attempt: z.coerce.number(),
  kind: z.string(),
  at: date,
  /** on a turn's end: it left a command, a helper or a monitor running */
  background: z.boolean().nullable(),
})
const SlotRow = z.object({
  name: z.string(),
  requested_at: date,
  granted_at: nullDate,
  slot: z.coerce.number().nullable(),
  leased_until: nullDate,
  seen_at: date,
  host: z.string().nullable(),
  cwd: z.string().nullable(),
})
const PlanRow = z.object({ id: z.string(), plan: z.string().nullable() })
const WatchRow = z.object({ issue_id: z.string(), started_at: date, window_ms: z.coerce.number() })
const SaidRow = z.object({ session: z.string(), text: z.string(), at: date })
const CursorRow = z.object({ session: z.string(), state: z.unknown() })
const WayRow = z.object({ visits: z.partialRecord(z.enum(AT_WORK_STATIONS), z.array(z.coerce.number())) })
/**
 * One station's usual, in seconds: how many finished changes were at it, and the median and nine-in-ten of a change's
 * longest stay there. A change's stays are many and most are cut to seconds by a check or a review between them, so the
 * median of all of them would call ordinary work stuck.
 */
interface Sample {
  station: AtWorkStation
  n: number
  p50: number
  p90: number
}
type Attempt = z.infer<typeof AttemptRow>
type OpenRow = Awaited<ReturnType<typeof readOpenIssueRows>>[number]

/**
 * What a station's finished changes say, in minutes: the median of their longest stays and what nine in ten stayed under.
 * Both null under `SAMPLE_MIN` of them: one gate and one rounding for every read that shows the figures.
 */
export const stationFigures = (sample: Sample | undefined): { usual: number | null; stay: number | null } => {
  if (!sample || sample.n < SAMPLE_MIN) return { usual: null, stay: null }
  const minutes = (seconds: number) => Math.round(seconds / 6) / 10
  return { usual: minutes(sample.p50), stay: minutes(sample.p90) }
}

/** How long a change usually stays at each station at its longest, in seconds, from the finished changes of seven days. */
async function readSamples(tx: SQL, from: Date): Promise<Map<AtWorkStation, Sample>> {
  const rows: unknown[] =
    await tx`SELECT visits FROM factory.way_time WHERE closed_at >= ${from} AND visits IS NOT NULL`
  const all = rows.map((row) => WayRow.parse(row).visits)
  const samples = new Map<AtWorkStation, Sample>()
  for (const station of AT_WORK_STATIONS) {
    const taken = all.map((visits) => Math.max(0, ...(visits[station] ?? []))).filter((seconds) => seconds > 0)
    if (taken.length === 0) continue
    samples.set(station, {
      station,
      n: taken.length,
      p50: percentile(taken, 0.5) ?? 0,
      p90: percentile(taken, 0.9) ?? 0,
    })
  }
  return samples
}

async function readRows(tx: SQL) {
  const open = (await readOpenIssueRows(tx)).filter((row) => ['working', 'waiting', 'watching'].includes(row.state))
  const ids = open.map((row) => row.id)
  if (ids.length === 0)
    return {
      open,
      attempts: [],
      hooks: [],
      slots: [],
      plans: [],
      watches: [],
      events: [],
      queued: [],
      steps: [],
      windows: [],
      ci: [],
      said: [],
      cursors: [],
    }
  const attempts: unknown[] = await tx`
    SELECT issue_id, attempt, branch, worktree_path AS worktree, started_at, first_try_at, gone_at
    FROM factory.lead_attempts WHERE issue_id IN ${tx(ids)} ORDER BY issue_id, attempt`
  const working = open.filter((row) => row.state === 'working').map((row) => row.id)
  // by whole sessions: a turn ends at its session's next event
  const hooks: unknown[] =
    working.length === 0
      ? []
      : await tx`
          SELECT issue_id, session, attempt, kind, at, (payload->>'backgroundTasks')::boolean AS background
          FROM factory.lead_hook_events
          WHERE session IN (SELECT session FROM factory.lead_hook_events WHERE issue_id IN ${tx(working)})
            AND (kind IN ('turn_started', 'turn_ended', 'api_error', 'session_ended', 'pane_gone')
              OR (kind = 'session_started' AND coalesce(payload->>'source', '') <> 'compact'))
          ORDER BY session, at, seq`
  // of each working change's last lead: its newest sentence and what is open in its story
  const sessions = working.flatMap((id) => {
    const last = attempts.map((row) => AttemptRow.parse(row)).findLast((a) => a.issue_id === id)
    return last ? [leadKeyOf(id, last.attempt)] : []
  })
  const said = await lastSentences(tx, sessions)
  const cursors: unknown[] =
    sessions.length === 0
      ? []
      : await tx`SELECT session, state FROM factory.session_story_cursors WHERE session IN ${tx(sessions)}`
  const slots: unknown[] = await tx`
    SELECT name, requested_at, granted_at, slot, leased_until, seen_at, host, cwd FROM factory.capacity_slots`
  // the recorded waits of the working changes (`visitBreaks`): one ends the visit it falls in
  const waits = await readWaitRows(tx, working)
  const plans: unknown[] = await tx`SELECT id, plan FROM factory.issues WHERE id IN ${tx(ids)}`
  const watches: unknown[] = await tx`
    SELECT DISTINCT ON (issue_id) issue_id, started_at, window_ms FROM factory.quality_watches
    WHERE issue_id IN ${tx(ids)} AND answered_at IS NULL ORDER BY issue_id, watch DESC`
  // the finished steps and merge windows of the working changes since the oldest first try: their visits add up
  const parsedAttempts = attempts.map((row) => AttemptRow.parse(row))
  const firsts = parsedAttempts.filter((a) => working.includes(a.issue_id)).map((a) => a.first_try_at.getTime())
  const since = firsts.length === 0 ? null : new Date(Math.min(...firsts))
  const steps: unknown[] = since
    ? await tx`SELECT at, name, duration_ms, wait_ms, exit_code, host, cwd, NULL::text AS head, NULL::text AS placement, '[]'::json AS failed FROM factory.step_costs r
        WHERE r.at >= ${since} AND (r.cwd LIKE ${WORKTREES} OR r.name LIKE 'factory-%')`
    : []
  const windows: unknown[] = since
    ? await tx`SELECT project, cwd, requested_at, acquired_at, released_at, exit_code, NULL::text AS head, NULL::text AS step FROM factory.merge_windows r
        WHERE r.released_at >= ${since} AND r.cwd LIKE ${WORKTREES}`
    : []
  // the CI runs of the working changes' branches: a run's time at landing, once it has ended
  const branches = parsedAttempts
    .filter((a) => working.includes(a.issue_id))
    .flatMap((a) => (a.branch === null ? [] : [a.branch]))
  const ci: unknown[] =
    since && branches.length > 0
      ? await tx`SELECT repo, workflow, head_branch, queued_at, finished_at, conclusion, head_sha, self_hosted FROM factory.ci_runs r WHERE r.head_branch IN ${tx(branches)} AND r.finished_at >= ${since}`
      : []
  return {
    open,
    attempts: parsedAttempts,
    hooks: hooks.map((row) => HookRow.parse(row)),
    slots: slots.map((row) => SlotRow.parse(row)),
    plans: plans.map((row) => PlanRow.parse(row)),
    watches: watches.map((row) => WatchRow.parse(row)),
    ...waits,
    steps: steps.map((row) => StepRow.parse(row)),
    windows: windows.map((row) => WindowRow.parse(row)),
    ci: ci.map((row) => CiRow.parse(row)),
    said: said.map((row) => SaidRow.parse(row)),
    cursors: cursors.map((row) => CursorRow.parse(row)),
  }
}

type Standing = { askedAt: Date | null; heldSince: Date | null; deployingSince: Date | null; ciSince: Date | null }

async function standingsWithin(
  port: MergeStandings,
  worktrees: readonly string[],
  ms: number,
): Promise<ReadonlyMap<string, Standing> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  const answer = port.standings(worktrees).then((found) => {
    if (found.ok) return found.value
    reportLine('warn', `the at-work read has no merge line: ${found.error.detail}`, 'read.at_work_line_failed')
    return null
  })
  try {
    return await Promise.race([answer, late])
  } finally {
    clearTimeout(timer)
  }
}

interface Found {
  station: AtWorkStation
  since: string | null
  on: string
  spans: readonly Placed[]
}

/** Each change's own hook events: by whole sessions, as `issue-spans.ts` reads them. */
function hooksByIssue(hooks: readonly z.infer<typeof HookRow>[]): (issue: string) => z.infer<typeof HookRow>[] {
  const bySession = Map.groupBy(hooks, (hook) => hook.session)
  const sessions = Map.groupBy(hooks, (hook) => hook.issue_id)
  return (issue) =>
    [...new Set(sessions.get(issue)?.map((hook) => hook.session))].flatMap((session) => bySession.get(session) ?? [])
}

/** The station of one change in work, and the spans its time there is counted from. */
function stationAt(
  row: OpenRow,
  attempts: readonly Attempt[],
  sources: {
    hooks: z.infer<typeof HookRow>[]
    slots: z.infer<typeof SlotRow>[]
    steps: z.infer<typeof StepRow>[]
    windows: z.infer<typeof WindowRow>[]
    ci: z.infer<typeof CiRow>[]
  },
  line: Standing | null | undefined,
  now: Date,
): Found {
  if (line?.deployingSince && !line.heldSince)
    return {
      station: 'going_live',
      since: line.deployingSince.toISOString(),
      on: 'its call holds a deploy lock',
      spans: [],
    }
  const number = row.id.slice('issue_'.length)
  const rows: Pick<Rows, 'issue' | 'attempts' | 'events' | 'hooks' | 'slots' | 'steps' | 'windows'> = {
    issue: { repo: row.repo, state: row.state, wait: row.wait_reason },
    attempts: [...attempts],
    events: [],
    hooks: sources.hooks,
    // its own slots, steps and windows, by the rule of `issue-spans.ts`: named after it, or run in one of its worktrees
    slots: sources.slots.filter(
      (slot) => slot.name.startsWith(`factory-${number}-`) || ranInWorktree(slot.cwd, attempts),
    ),
    steps: sources.steps.filter(
      (step) => step.name.startsWith(`factory-${number}-`) || ranInWorktree(step.cwd, attempts),
    ),
    windows: sources.windows.filter((w) => ranInWorktree(w.cwd, attempts)),
  }
  const place = placing(rows.attempts)
  const spans = [
    ...turnSpans(rows),
    ...stepSpans(rows, place, now),
    ...mergeSpans(rows, place, line ?? null),
    ...ciSpans({
      ci: sources.ci.filter((run) => run.repo === row.repo && attempts.some((a) => a.branch === run.head_branch)),
      attempts: rows.attempts,
    }),
  ]
  spans.sort((a, b) => a.from.getTime() - b.from.getTime())
  // no line asked (no worktree) is not one that failed to answer
  const found = stationOf(rows, spans, line !== null)
  if (!found) return { station: 'unknown', since: null, on: 'the Issue is closed', spans }
  const { kind, since, on } = found
  if (kind !== 'unknown') return { station: STATION_OF[kind] ?? 'unknown', since, on, spans }
  // a turn that ended by itself leaves CI or the merge; one cut by an error or a lost lead says nothing
  const last = spans.findLast((s) => s.kind === 'agent' && s.attempt === attempts.at(-1)?.attempt)
  if (last?.why === 'turn_ended')
    return {
      station: 'landing',
      since,
      on,
      // the CI run it waits for is stored only once it ends: the time since its turn ended is CI's
      spans: [...spans, { kind: 'ci', from: last.to ?? now, to: null, attempt: last.attempt, source: 'turn ended' }],
    }
  return {
    station: 'unknown',
    since,
    on: `no open turn, step or merge line${last?.why ? `, the last turn ended by ${last.why}` : ''}`,
    spans,
  }
}

/** When the change's last lead last began a turn; null where none is stored. */
function turnOf(hooks: readonly z.infer<typeof HookRow>[], issue: string, attempt: number | undefined): Date | null {
  const starts = hooks.filter((h) => h.issue_id === issue && h.attempt === attempt && h.kind === 'turn_started')
  return starts.length === 0 ? null : new Date(Math.max(...starts.map((h) => h.at.getTime())))
}

/** The latest sign of work of the change's last lead: a turn's start or end, a sentence, a heard call; else its start. */
function heardOf(
  hooks: readonly z.infer<typeof HookRow>[],
  attempt: Attempt | undefined,
  said: z.infer<typeof SaidRow> | undefined,
  call: Date | null,
): Date | null {
  const turns = hooks.filter(
    (h) => h.attempt === attempt?.attempt && (h.kind === 'turn_started' || h.kind === 'turn_ended'),
  )
  const signs = [...turns.map((h) => h.at), said?.at, call].flatMap((at) => (at ? [at.getTime()] : []))
  return signs.length === 0 ? (attempt?.started_at ?? null) : new Date(Math.max(...signs))
}

/**
 * How a change stands against what its station takes: `long` past nine of ten finished ones, `stuck` where nothing has
 * moved either: nothing of its runs, and its agent has not acted or written for that long. Time at a station alone says
 * nothing of that, as one stay holds many checks' and pull requests' worth of work.
 */
function standingAt(stay: number | null, hereMinutes: number | null, silentMs: number | null, runs: boolean) {
  if (stay === null) return { long: false, stuck: false }
  const limit = Math.max(stay * 60, STUCK_FLOOR_S)
  const long = hereMinutes !== null && hereMinutes * 60 > limit
  // a silence nobody knows is no evidence of one
  return { long, stuck: long && !runs && silentMs !== null && silentMs > limit * 1000 }
}

/** Where the lead's last one stands by its hooks: in a turn, or after one. */
function lastHook(hooks: readonly z.infer<typeof HookRow>[], attempt: number | undefined) {
  // one session's rows are in order; `session_started` of a new session is later than the last turn of the old one
  return hooks
    .filter((h) => h.attempt === attempt)
    .toSorted((a, b) => a.at.getTime() - b.at.getTime())
    .at(-1)
}

/** The check or merge wait that runs now, by name (without its repo's). */
function openSpan(spans: readonly Placed[], repo: string): Parameters<typeof stationWords>[1] {
  const span = spans.findLast(
    // of the CI spans only the live land's is open work: the one read from an ended turn says less than that
    (s) =>
      s.to === null &&
      (['check', 'slot_wait', 'merge_line', 'merge_window'].includes(s.kind) ||
        (s.kind === 'ci' && s.source === 'merge line')),
  )
  if (!span) return null
  const name = span.name?.startsWith(`${repo} `) ? span.name.slice(repo.length + 1) : (span.name ?? null)
  return { kind: span.kind as 'check' | 'slot_wait' | 'merge_line' | 'merge_window' | 'ci', name }
}

/**
 * What the agent says: its own sentence of this turn, else its open step in the words of the station. A change with no
 * words (`quiet`) says the station alone.
 */
function sayOf(options: {
  found: Found
  repo: string
  quiet: boolean
  turn: Date | null
  said: z.infer<typeof SaidRow> | undefined
  step: OpenStep | null
  now: Date
}): AtWorkSay {
  const { found, repo, quiet, turn, said, step, now } = options
  // a lead inside a waiting land says nothing new: its last sentence is from before the wait
  const waits = found.spans.some((s) => s.kind === 'ci' && s.to === null && s.source === 'merge line')
  const own = !quiet && !waits && said && (!turn || said.at >= turn) ? sayLine(said.text) : null
  if (own && said) return { words: own, at: said.at.toISOString() }
  // a step last heard before this turn began says nothing of it
  const fresh = !quiet && step && (!turn || step.to >= turn) ? step : null
  const open = quiet ? null : openSpan(found.spans, repo)
  const usesStep = fresh !== null && (found.station === 'building' || found.station === 'unknown')
  const since = usesStep ? fresh.since : found.since ? new Date(found.since) : (turn ?? now)
  return {
    words: stationWords(found.station, open, fresh),
    at: (turn && turn > since ? turn : since).toISOString(),
  }
}

interface Here {
  since: string | null
  minutes: number | null
  worked: number | null
  waited: number | null
}

/** How long a change has been at its station since it last arrived there, with the time it worked and waited apart. */
function hereOf(found: Found, waits: ReturnType<typeof visitBreaks>, now: Date): Here {
  const last = visitsOf(
    [...found.spans, ...waits].map(({ kind, from, to }) => ({ kind, from, to })),
    now,
  ).at(-1)
  if (last?.station !== found.station) {
    const minutes = found.since === null ? null : Math.max(0, (now.getTime() - Date.parse(found.since)) / 60_000)
    return { since: found.since, minutes, worked: null, waited: null }
  }
  const minutes = Math.max(0, (now.getTime() - last.from) / 60_000)
  const worked = Math.min(minutes, last.worked / 60)
  return { since: new Date(last.from).toISOString(), minutes, worked, waited: minutes - worked }
}

/** The session key of the last attempt's lead, the address of its own page. */
const agentOf = (issue: string, attempt: Attempt | undefined): string | null =>
  attempt ? leadKeyOf(issue, attempt.attempt) : null

/** What the stations usually take: the finished changes of seven days, none counted before the counting epoch. */
export function readStationSamples(
  sql: SQL,
  { now, epoch }: { now: Date; epoch?: Date | null | undefined },
): Promise<Map<AtWorkStation, Sample>> {
  const since = new Date(now.getTime() - SAMPLE_DAYS * DAY_MS)
  return boundedRead(sql, TIMEOUT_MS, (tx) => readSamples(tx, epoch && epoch > since ? epoch : since))
}

export interface AtWorkOptions {
  /** the samples as a caller keeps them; absent, they are read with this answer */
  samples?: (() => ReturnType<typeof readStationSamples>) | undefined
  now: Date
  productsFile: string
  seatTable?: SeatTable | undefined
  /** the counting epoch: no sample before it is read */
  epoch?: Date | null | undefined
  /** the live merge line; absent, it did not answer */
  mergeLine?: MergeStandings | undefined
  lineTimeoutMs?: number
  /** the open step of a session from its stored story state; absent, an agent with no sentence says its station */
  openStep?: ((state: unknown, now: Date) => OpenStep | null) | undefined
  /** when a session's stored story state last heard its agent */
  heard?: ((state: unknown, now: Date) => Date | null) | undefined
  /** what a remote lead's transcript copy ends on */
  remoteLine?: ((session: string) => RemoteLine | undefined) | undefined
}

export async function readAtWork(sql: SQL, options: AtWorkOptions): Promise<AtWork> {
  const { now, mergeLine, lineTimeoutMs = LINE_TIMEOUT_MS } = options
  // the samples are the slowest part and need nothing of the rows: read beside them
  const [products, rows, samples] = await Promise.all([
    readProductRows(sql, options.productsFile),
    requestPart('at-work.rows', () => boundedRead(sql, TIMEOUT_MS, readRows)),
    requestPart('at-work.samples', () => (options.samples ? options.samples() : readStationSamples(sql, options))),
  ])
  const attemptsOf = Map.groupBy(rows.attempts, (a) => a.issue_id)
  const worktreeOf = (id: string) => attemptsOf.get(id)?.at(-1)?.worktree ?? null
  const working = rows.open.filter((row) => row.state === 'working')
  const worktrees = working.flatMap((row) => worktreeOf(row.id) ?? [])
  // outside the transaction: the line is asked of the host, and the seats call the role table's port
  const seats = await requestPart('at-work.seats', () =>
    readLeadSeats(
      sql,
      working.map((row) => row.id),
      options.seatTable,
    ),
  )
  const lines = mergeLine
    ? await requestPart('at-work.merge_line', () => standingsWithin(mergeLine, worktrees, lineTimeoutMs))
    : null
  const plans = new Map(rows.plans.map((p) => [p.id, p.plan]))
  const watches = new Map(rows.watches.map((w) => [w.issue_id, w]))

  const change = (row: OpenRow) => {
    const product = products.rowOf(row.repo)
    // the now read's rule: a work repo, or one of no known project, is in other, without words
    const other = !product
    return {
      issue: row.id,
      ...(other ? { title: REDACTED_TITLE, short: REDACTED_TITLE } : namedChange(row.name, row.title, row.repo)),
      product: other ? null : product,
      plan: other ? null : (plans.get(row.id) ?? null),
      startedAt: attemptsOf.get(row.id)?.at(-1)?.started_at?.toISOString() ?? null,
    }
  }

  const hooksOf = hooksByIssue(rows.hooks)
  const saidBy = new Map(rows.said.map((row) => [row.session, row]))
  const stateOf = new Map(rows.cursors.map((row) => [row.session, row.state]))
  const agents = working.map((row): AtWorkAgent => {
    const worktree = worktreeOf(row.id)
    const line = worktree ? (lines ? lines.get(worktree) : null) : undefined
    const found = stationAt(
      row,
      attemptsOf.get(row.id) ?? [],
      { hooks: hooksOf(row.id), slots: rows.slots, steps: rows.steps, windows: rows.windows, ci: rows.ci },
      line,
      now,
    )
    const sample = samples.get(found.station)
    const figures = stationFigures(sample)
    const own = {
      events: rows.events.filter((event) => event.issue_id === row.id),
      queued: rows.queued.filter((q) => q.issue_id === row.id),
    }
    const here = hereOf(found, visitBreaks(own), now)
    const at = change(row)
    const attempt = attemptsOf.get(row.id)?.at(-1)
    const agent = agentOf(row.id, attempt)
    const state = agent === null ? undefined : stateOf.get(agent)
    const hooks = hooksOf(row.id)
    const said = agent === null ? undefined : saidBy.get(agent)
    // a lead on another machine has no story: its lines come with the copy of its transcript
    const copy = state === undefined && agent !== null ? options.remoteLine?.(agent) : undefined
    const call = state === undefined ? (copy?.at ?? null) : (options.heard?.(state, now) ?? null)
    const heard = heardOf(hooks, attempt, said, call)
    // a command of its own runs while its story's call is open (`heard` is now); these run without one
    const last = lastHook(hooks, attempt?.attempt)
    const midTurn = state === undefined && last?.kind === 'turn_started'
    const runs =
      (midTurn && copy?.callOpen === true) ||
      openSpan(found.spans, row.repo) !== null ||
      Boolean(line?.deployingSince && !line.heldSince) ||
      // its turn ended and left something running (an hour-long measurement, a land) that will wake it
      (last?.kind === 'turn_ended' && last.background === true)
    // mid-turn without a story, a silence is known only up to the copy, and not at all without one (another program)
    const knownTo = midTurn ? copy?.copiedAt : now
    const silentMs = heard && knownTo ? knownTo.getTime() - heard.getTime() : null
    const standing = standingAt(figures.stay, here.minutes, silentMs, runs)
    return {
      ...at,
      station: found.station,
      since: here.since,
      hereMinutes: here.minutes,
      workedMinutes: here.worked,
      waitedMinutes: here.waited,
      usualMinutes: figures.usual,
      ...standing,
      stayMinutes: figures.stay,
      heardAt: heard?.toISOString() ?? null,
      // a step's name is the repo's own words
      on: at.product === null && found.station === 'checking' ? 'a test slot' : found.on,
      say: sayOf({
        found,
        repo: row.repo,
        quiet: at.product === null,
        turn: turnOf(hooks, row.id, attempt?.attempt),
        said,
        step: state === undefined ? null : (options.openStep?.(state, now) ?? null),
        now,
      }),
      agent,
      seat: seats.get(row.id) ?? null,
    }
  })

  const aside = rows.open.filter((row) => row.state === 'waiting')
  const waitNames = await readWaitNames(sql, {
    productsFile: options.productsFile,
    ids: aside.flatMap((row) => row.wait?.after ?? []),
    names: false,
  })

  return {
    at: now.toISOString(),
    agents,
    proving: rows.open
      .filter((row) => row.state === 'watching')
      .map((row) => {
        const watch = watches.get(row.id)
        return {
          ...change(row),
          since: row.since.toISOString(),
          until: watch ? new Date(watch.started_at.getTime() + watch.window_ms).toISOString() : null,
        }
      }),
    aside: aside.map((row) => ({
      ...change(row),
      since: row.since.toISOString(),
      reason: row.wait_reason ?? 'unknown',
      ...(row.wait_reason === null
        ? {}
        : {
            waitCause: waitNames.mask(
              startedCause({
                reason: row.wait_reason as WaitKind,
                ...row.wait,
                product: waitNames.productOf(row.repo),
                change: waitNames.change,
                closed: waitNames.closed,
              }),
            ),
          }),
    })),
  }
}
