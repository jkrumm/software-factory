import type { SQL } from 'bun'
import * as z from 'zod'
import { checkName, SPAN_KINDS, type IssueSpans, type Span, type SpanKind } from '@software-factory/contract'
import type { LostFacts, LostRun, LostSpan } from '../domains/improve/lost.ts'
import type { MergeStanding } from '../domains/improve/ports.ts'
import { conclusionVerdict } from '../kernel/checks.ts'
import { CI_LEDGER_KEEP_DAYS } from '../kernel/ci-retention.ts'
import { OWNER_WAITS } from '../kernel/edge-need.ts'
import { WAITER_TTL_MS } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'
import { readLostRepairs } from './lost-repairs.ts'
import { MINI_PLACEMENT_SQL } from './machine-use.ts'

const TIMEOUT_MS = 5_000
/** How long the live merge line may take to answer: its `ps` and `lsof` have longer guards of their own. */
const MERGE_LINE_TIMEOUT_MS = 2_000

const NOTE = 'spans may overlap (a check runs while the agent works), so their lengths do not add up to the wall time'
const MERGE_NOT_ASKED = 'the live merge line did not answer'

const num = z.coerce.number()
const date = z.coerce.date()
const nullDate = z.coerce.date().nullable()
const text = z.string().nullable()

const IssueRow = z.object({ repo: z.string(), state: z.string(), wait: text })
const EventRow = z.object({ at: date, state: z.string(), reason: text })
const AttemptRow = z.object({
  attempt: num,
  branch: text,
  worktree: text,
  started_at: nullDate,
  first_try_at: date,
  gone_at: nullDate,
})
const QueueRow = z.object({ kind: z.string(), message: z.string(), from_at: date, to_at: nullDate })
const HookRow = z.object({ session: z.string(), attempt: num, kind: z.string(), at: date })
export const StepRow = z.object({
  at: date,
  name: z.string(),
  duration_ms: num,
  wait_ms: num,
  exit_code: num.nullable(),
  host: text,
  cwd: text,
  head: text,
  placement: text,
  /** the tests a red run stored as failed */
  failed: z.array(z.string()),
})
const SlotRow = z.object({
  name: z.string(),
  requested_at: date,
  granted_at: nullDate,
  slot: num.nullable(),
  leased_until: nullDate,
  seen_at: date,
  host: text,
  cwd: text,
})
export const CiRow = z.object({
  repo: z.string(),
  workflow: z.string(),
  head_branch: z.string(),
  queued_at: date,
  finished_at: date,
  conclusion: z.string(),
  head_sha: z.string(),
  self_hosted: z.boolean().nullable(),
})
export const WindowRow = z.object({
  project: z.string(),
  cwd: text,
  requested_at: date,
  acquired_at: nullDate,
  released_at: date,
  exit_code: num.nullable(),
  head: text,
  step: text,
})
const BudgetRow = z.object({ at: date, reset_at: date })
const SampleRow = z.object({ at: date })
const WayRow = z.object({ seconds: z.partialRecord(z.enum(SPAN_KINDS), num) })
/** How far back the closed changes of a product set its usual time. */
const USUAL_DAYS = 7
const ShipRow = z.object({ attempt: num, at: date, live_seen_at: nullDate, live_seen_by: text, live_commit: text })
const WatchRow = z.object({ attempt: num, watch: num, started_at: date, answer: text, answered_at: nullDate })
const ReviewRow = z.object({
  attempt: num,
  threads: z
    .array(
      z.object({
        thread: z.string(),
        job: z.string(),
        outcome: z.string().nullable(),
        startedAt: z.string().optional(),
        wallMs: z.number().nullable(),
      }),
    )
    .nullable(),
})

type Attempt = z.infer<typeof AttemptRow>

const IssueEventRow = z.object({ issue_id: z.string(), ...EventRow.shape })
const IssueQueueRow = z.object({ issue_id: z.string(), ...QueueRow.shape })

/** The rows the recorded waits of these Issues are read from: the one reader, for one Issue and for all at work. */
export async function readWaitRows(tx: SQL, issues: readonly string[]) {
  if (issues.length === 0) return { events: [], queued: [] }
  const events: unknown[] = await tx`
    SELECT issue_id, at, to_state AS state, wait->>'reason' AS reason FROM factory.issue_events
    WHERE issue_id IN ${tx(issues)} AND result = 'applied' ORDER BY issue_id, version`
  const queued: unknown[] = await tx`
    SELECT issue_id, kind, message, from_at, to_at FROM factory.queue_intervals
    WHERE issue_id IN ${tx(issues)} ORDER BY issue_id, from_at`
  return {
    events: events.map((row) => IssueEventRow.parse(row)),
    queued: queued.map((row) => IssueQueueRow.parse(row)),
  }
}

async function readRows(tx: SQL, issue: string, now: Date) {
  const issues: unknown[] = await tx`
    SELECT repo, state, wait_reason AS wait FROM factory.issues WHERE id = ${issue}`
  if (issues.length === 0) return null
  const parse = <T>(schema: z.ZodType<T>, rows: unknown[]): T[] => rows.map((row) => schema.parse(row))
  /** the row ran in one of the Issue's worktrees */
  const inWorktree = tx`EXISTS (SELECT 1 FROM factory.lead_attempts a WHERE a.issue_id = ${issue}
    AND (r.cwd = a.worktree_path OR starts_with(r.cwd, a.worktree_path || '/')))`
  const named = `factory-${issue.slice('issue_'.length)}-%`
  const attempts = parse(
    AttemptRow,
    await tx`SELECT attempt, branch, worktree_path AS worktree, started_at, first_try_at, gone_at
      FROM factory.lead_attempts WHERE issue_id = ${issue} ORDER BY attempt`,
  )
  const since = attempts[0]?.first_try_at ?? null
  return {
    issue: IssueRow.parse(issues[0]),
    attempts,
    ...(await readWaitRows(tx, [issue])),
    // by whole sessions: a turn ends at its session's next event
    hooks: parse(
      HookRow,
      await tx`SELECT session, attempt, kind, at FROM factory.lead_hook_events
        WHERE session IN (SELECT session FROM factory.lead_hook_events WHERE issue_id = ${issue})
          AND (kind IN ('turn_started', 'turn_ended', 'api_error', 'session_ended', 'pane_gone')
            OR (kind = 'session_started' AND coalesce(payload->>'source', '') <> 'compact'))
        ORDER BY session, at, seq`,
    ),
    steps: since
      ? parse(
          StepRow,
          await tx`SELECT c.at, c.name, c.duration_ms, c.wait_ms, c.exit_code, c.host, c.cwd, c.head, p.reason AS placement,
              coalesce((SELECT json_agg(t.test_suite_name || ' ' || t.test_case_name) FROM factory.test_result_rows t
                WHERE c.exit_code <> 0 AND t.step_cost_id = c.id AND t.test_case_result_status = 'fail'), '[]') AS failed
            FROM (SELECT r.id, r.at, r.name, r.duration_ms, r.wait_ms, r.exit_code, r.host, r.cwd,
              -- uncommitted files make the commit say nothing: a rerun after an edit is another tree
              CASE WHEN r.dirty = false THEN r.vcs_ref_head_revision END AS head
              FROM factory.step_costs r WHERE r.at >= ${since} AND (r.name LIKE ${named} OR ${inWorktree})) c
            ${tx.unsafe(MINI_PLACEMENT_SQL)}`,
        )
      : [],
    // the hour's reads used up, and the step hosts that offered slots: the facts only the lost minutes need
    budget: since
      ? parse(
          BudgetRow,
          await tx`SELECT at, reset_at FROM factory.github_budget WHERE at >= ${since} AND used >= limit_total`,
        )
      : [],
    hostsFree: since
      ? parse(
          SampleRow,
          await tx`SELECT at FROM factory.step_host_samples
            WHERE at >= ${since} AND answered AND offering AND coalesce(offered, 1) > 0`,
        )
      : [],
    repairs: await readLostRepairs(tx),
    way: parse(
      WayRow,
      await tx`SELECT seconds FROM factory.way_time WHERE project = ${IssueRow.parse(issues[0]).repo}
        AND closed_at >= ${new Date(now.getTime() - USUAL_DAYS * 86_400_000)}`,
    ),
    slots: parse(
      SlotRow,
      await tx`SELECT name, requested_at, granted_at, slot, leased_until, seen_at, host, cwd
        FROM factory.capacity_slots r WHERE r.name LIKE ${named} OR ${inWorktree}`,
    ),
    ci: parse(
      CiRow,
      await tx`SELECT repo, workflow, head_branch, queued_at, finished_at, conclusion, head_sha, self_hosted FROM factory.ci_runs r
        WHERE repo = ${IssueRow.parse(issues[0]).repo}
          AND head_branch IN (SELECT branch FROM factory.lead_attempts WHERE issue_id = ${issue})`,
    ),
    windows: since
      ? parse(
          WindowRow,
          await tx`SELECT project, cwd, requested_at, acquired_at, released_at, exit_code, head, step FROM factory.merge_windows r
            WHERE released_at >= ${since} AND ${inWorktree}`,
        )
      : [],
    ships: parse(
      ShipRow,
      await tx`SELECT attempt, at, live_seen_at, live_seen_by, live_commit FROM factory.quality_ships
        WHERE issue_id = ${issue} AND result = 'accepted' ORDER BY at`,
    ),
    watches: parse(
      WatchRow,
      await tx`SELECT attempt, watch, started_at, answer, answered_at FROM factory.quality_watches
        WHERE issue_id = ${issue} ORDER BY watch`,
    ),
    reviews: parse(
      ReviewRow,
      await tx`SELECT attempt, payload->'threads' AS threads FROM factory.quality_evidence
        WHERE issue_id = ${issue} AND kind = 'review' ORDER BY at`,
    ),
  }
}

export type Rows = NonNullable<Awaited<ReturnType<typeof readRows>>>
type Line = { askedAt: Date | null; heldSince: Date | null; ciSince?: Date | null }

/** A span with its ends still dates, and the attempt it belongs to. */
export interface Placed {
  kind: SpanKind
  from: Date
  to: Date | null
  attempt: number
  why?: string | null
  name?: string | null
  machine?: string | null
  source: string
}

const later = (a: Date, b: Date): Date => (a.getTime() > b.getTime() ? a : b)
const before = (end: number, duration: number): Date => new Date(end - duration)

/** A run is one of a change's when its directory is one of the worktrees of its attempts or inside one: the EXISTS of `readRows`, in JS. */
export function ranInWorktree(cwd: string | null, attempts: readonly { worktree: string | null }[]): boolean {
  return attempts.some(
    (a) => a.worktree !== null && cwd !== null && (cwd === a.worktree || cwd.startsWith(`${a.worktree}/`)),
  )
}

/** Which attempt a time or a row belongs to. */
export function placing(attempts: readonly Attempt[]) {
  const first = attempts[0]?.attempt ?? 1
  const last = attempts.at(-1)
  /** the last attempt whose lead had started by then */
  const byTime = (at: Date): number =>
    attempts.findLast((a) => (a.started_at ?? a.first_try_at).getTime() <= at.getTime())?.attempt ?? first
  /** the attempt a wait for a start ended with; one past the last while no lead has ended it */
  const byNextStart = (at: Date): number =>
    attempts.find((a) => a.started_at !== null && a.started_at.getTime() >= at.getTime())?.attempt ??
    (last ? last.attempt + 1 : 1)
  /** by the directory it ran in, else by the worktree's name in front of the step's */
  const byRun = (cwd: string | null, name: string | null, at: Date): number =>
    attempts.findLast((a) => a.worktree && cwd && (cwd === a.worktree || cwd.startsWith(`${a.worktree}/`)))?.attempt ??
    (Number(/^factory-[0-9]+-([0-9]+) /.exec(name ?? '')?.[1]) || byTime(at))
  return { byTime, byNextStart, byRun }
}

type Placing = ReturnType<typeof placing>

const stepName = (name: string): string => name.replace(/^factory-[0-9]+-[0-9]+ /, '')
const hostName = (host: string | null): string => host ?? 'mini'

/** The waits the Issue's events say: for the owner, or for someone else's review. Waits that follow each other are one. */
function waitSpans(events: Rows['events'], place: Placing): Placed[] {
  const spans: Placed[] = []
  for (const [i, event] of events.entries()) {
    const reason = event.state === 'waiting' ? event.reason : null
    const kind = reason && OWNER_WAITS.has(reason) ? 'owner' : reason === 'external' ? 'external' : null
    if (!kind) continue
    const to = events[i + 1]?.at ?? null
    const last = spans.at(-1)
    if (last?.kind === kind && last.why === reason && last.to?.getTime() === event.at.getTime()) last.to = to
    else spans.push({ kind, from: event.at, to, why: reason, attempt: place.byTime(event.at), source: 'issue_events' })
  }
  return spans
}

/**
 * The recorded waits of an Issue a span names: queued, for the owner, or for someone else's review.
 */
function recordedWaits(rows: Pick<Rows, 'queued' | 'events'>, place: Placing): Placed[] {
  return [
    ...rows.queued.map((q): Placed => ({
      kind: 'wait_start',
      from: q.from_at,
      to: q.to_at,
      why: q.kind,
      name: q.message,
      attempt: place.byNextStart(q.from_at),
      source: 'queue_intervals',
    })),
    ...waitSpans(rows.events, place),
  ]
}

/**
 * What ends a visit to a station (`kernel/visits.ts`): every recorded wait, whatever its reason, and every stretch queued.
 * The one rule for the stored usual and for the live read alike.
 */
export function visitBreaks(rows: {
  queued: readonly { from_at: Date; to_at: Date | null }[]
  events: readonly { at: Date; state: string }[]
}) {
  return [
    ...rows.queued.map((q) => ({ kind: 'wait_start' as const, from: q.from_at, to: q.to_at })),
    ...rows.events.flatMap((event, i) =>
      event.state === 'waiting'
        ? [{ kind: 'wait_start' as const, from: event.at, to: rows.events[i + 1]?.at ?? null }]
        : [],
    ),
  ]
}

/** One span per turn: from `turn_started` to its session's next event. */
export function turnSpans(rows: Pick<Rows, 'attempts' | 'events' | 'hooks'>): Placed[] {
  const closes = rows.events.filter((event) => event.state === 'closed').map((event) => event.at)
  return rows.hooks.flatMap((hook, i): Placed[] => {
    if (hook.kind !== 'turn_started') return []
    const next = rows.hooks[i + 1]
    const ended = next?.session === hook.session ? next : null
    // a turn no event ended: over with the next close, or when its lead was found gone
    const cut =
      closes.find((at) => at.getTime() >= hook.at.getTime()) ??
      rows.attempts.find((a) => a.attempt === hook.attempt)?.gone_at ??
      null
    return [
      {
        kind: 'agent',
        from: hook.at,
        to: ended ? ended.at : cut && later(cut, hook.at),
        why: ended?.kind ?? null,
        attempt: hook.attempt,
        source: 'lead_hook_events',
      },
    ]
  })
}

/** Finished steps and the slots held or waited for now: the run is a `check`, the time before it a `slot_wait`. */
export function stepSpans(rows: Pick<Rows, 'steps' | 'slots'>, place: Placing, now: Date): Placed[] {
  const spans: Placed[] = []
  for (const step of rows.steps) {
    const end = step.at.getTime()
    const start = before(end, step.duration_ms)
    const shared = {
      attempt: place.byRun(step.cwd, step.name, start),
      name: stepName(step.name),
      machine: hostName(step.host),
      source: 'step_costs',
    }
    const why = step.exit_code === null ? null : step.exit_code === 0 ? 'passed' : `failed (exit ${step.exit_code})`
    spans.push({ ...shared, kind: 'check', from: start, to: step.at, why })
    if (step.wait_ms > 0)
      spans.push({ ...shared, kind: 'slot_wait', from: before(start.getTime(), step.wait_ms), to: start })
  }
  for (const slot of rows.slots) {
    const shared = {
      attempt: place.byRun(slot.cwd, slot.name, slot.requested_at),
      name: stepName(slot.name),
      machine: hostName(slot.host),
      source: 'capacity_slots',
    }
    if (slot.slot !== null) {
      // a lease nobody renews is a step that died
      if (!slot.granted_at || (slot.leased_until?.getTime() ?? 0) < now.getTime()) continue
      spans.push({ ...shared, kind: 'check', from: slot.granted_at, to: null, why: 'running' })
      if (slot.granted_at > slot.requested_at)
        spans.push({ ...shared, kind: 'slot_wait', from: slot.requested_at, to: slot.granted_at })
    } else if (slot.seen_at.getTime() >= now.getTime() - WAITER_TTL_MS) {
      spans.push({ ...shared, kind: 'slot_wait', from: slot.requested_at, to: null, why: 'waiting' })
    }
  }
  return spans
}

export function ciSpans(rows: Pick<Rows, 'ci' | 'attempts'>): Placed[] {
  return rows.ci.map((run) => ({
    kind: 'ci',
    from: run.queued_at,
    to: run.finished_at,
    why: run.conclusion,
    name: run.workflow,
    machine: run.self_hosted === null ? null : run.self_hosted ? 'self-hosted' : 'github',
    attempt: rows.attempts.findLast((a) => a.branch === run.head_branch)?.attempt ?? 1,
    source: 'ci_runs',
  }))
}

/** The released windows, and what the line says of a call that is in it now. */
export function mergeSpans(rows: Pick<Rows, 'attempts' | 'windows'>, place: Placing, line: Line | null): Placed[] {
  const spans: Placed[] = rows.windows.flatMap((window): Placed[] => {
    const shared = {
      attempt: place.byRun(window.cwd, null, window.requested_at),
      name: window.project,
      source: 'merge_windows',
    }
    const waited: Placed = {
      ...shared,
      kind: 'merge_line',
      from: window.requested_at,
      to: window.acquired_at ?? window.released_at,
      why: window.acquired_at ? 'got the window' : 'gave up',
    }
    if (!window.acquired_at) return [waited]
    const why = window.exit_code === null || window.exit_code === 0 ? 'released' : `released (exit ${window.exit_code})`
    return [waited, { ...shared, kind: 'merge_window', from: window.acquired_at, to: window.released_at, why }]
  })
  const latest = rows.attempts.at(-1)
  if (!line || !latest) return spans
  const live = { attempt: latest.attempt, source: 'merge line' }
  const { askedAt, heldSince } = line
  if (askedAt) spans.push({ ...live, kind: 'merge_line', from: askedAt, to: heldSince && later(heldSince, askedAt) })
  if (heldSince) spans.push({ ...live, kind: 'merge_window', from: heldSince, to: null })
  // a land waits for CI before the line and again inside the window: there the window says where it is
  if (line.ciSince && !askedAt && !heldSince) spans.push({ ...live, kind: 'ci', from: line.ciSince, to: null })
  return spans
}

/** After the ship: from the ship to its version seen live, and each watch. */
function shipSpans(rows: Rows): { spans: Placed[]; unseen: boolean } {
  const watching = rows.issue.state === 'watching'
  let unseen = false
  const spans: Placed[] = rows.ships.flatMap((ship, i): Placed[] => {
    const shared = { kind: 'live' as const, from: ship.at, attempt: ship.attempt, source: 'quality_ships' }
    if (ship.live_seen_at)
      return [{ ...shared, to: later(ship.live_seen_at, ship.at), why: ship.live_seen_by, name: ship.live_commit }]
    if (watching && i === rows.ships.length - 1) return [{ ...shared, to: null, why: 'not seen live yet' }]
    unseen = true
    return []
  })
  for (const watch of rows.watches)
    spans.push({
      kind: 'watch',
      from: watch.started_at,
      to: watch.answered_at,
      why: watch.answer,
      name: `watch ${watch.watch}`,
      attempt: watch.attempt,
      source: 'quality_watches',
    })
  return { spans, unseen }
}

/** The covering round of each review the ships recorded, once. */
function reviewSpans(rows: Rows): { spans: Placed[]; unstarted: boolean } {
  const jobs = new Map<string, Placed>()
  let unstarted = false
  for (const review of rows.reviews)
    for (const thread of review.threads ?? []) {
      if (!thread.startedAt || thread.wallMs === null) {
        unstarted = true
        continue
      }
      const from = new Date(thread.startedAt)
      jobs.set(thread.job, {
        kind: 'review',
        from,
        to: new Date(from.getTime() + thread.wallMs),
        why: thread.outcome,
        name: thread.thread,
        attempt: review.attempt,
        source: 'quality_evidence',
      })
    }
  return { spans: [...jobs.values()], unstarted }
}

/** Where an open change stands: the first of owner, merge window, merge line, slot, review, turn and the Issue's state. */
export function stationOf(
  rows: Pick<Rows, 'issue' | 'attempts' | 'events'>,
  spans: readonly Placed[],
  lineAnswered: boolean,
): IssueSpans['station'] {
  const { state, wait } = rows.issue
  if (state === 'closed') return null
  const latest = rows.attempts.at(-1)?.attempt
  const running = (kind: SpanKind, source?: string) =>
    spans.findLast((s) => s.kind === kind && s.to === null && (!source || s.source === source))
  const at = (kind: SpanKind | 'unknown', since: Date | null | undefined, on: string) => ({
    kind,
    since: since?.toISOString() ?? null,
    on: lineAnswered ? on : `${on}; ${MERGE_NOT_ASKED}`,
  })
  const owner = state === 'waiting' ? running('owner') : undefined
  if (owner) return at('owner', owner.from, `the Issue waits: ${wait}`)
  const held = running('merge_window', 'merge line')
  if (held) return at('merge_window', held.from, 'its call holds the merge window')
  const lined = running('merge_line', 'merge line')
  if (lined) return at('merge_line', lined.from, 'its call waits to land')
  const step = running('check') ?? running('slot_wait')
  if (step) return at(step.kind, step.from, `the test slot of ${checkName(step.name ?? 'checks')}`)
  const landing = running('ci', 'merge line')
  if (landing) return at('ci', landing.from, 'the live land: its call waits for CI')
  const review = state === 'waiting' ? running('external') : undefined
  if (review) return at('external', review.from, 'the Issue waits for a review by someone else')
  const turn = spans.findLast((s) => s.kind === 'agent' && s.to === null && s.attempt === latest)
  if (turn && state === 'working') return at('agent', turn.from, 'an open turn of the lead')
  if (state === 'watching') return at('watch', running('watch')?.from, 'the Issue is in the watch')
  if (state === 'queued') {
    const queued = running('wait_start')
    return at('wait_start', queued?.from, queued ? `queued: ${queued.why}` : 'the Issue is queued')
  }
  if (state === 'working') {
    const ended = spans.findLast((s) => s.kind === 'agent' && s.attempt === latest)?.to
    return at('unknown', ended, 'no open turn, step or merge line: CI or merge, not known which')
  }
  const since = rows.events.at(-1)?.at
  return at('unknown', since, state === 'waiting' ? `the Issue waits: ${wait}` : `the Issue is ${state}`)
}

/** The runs, greens, used-up hours and waits the lost minutes are read from. */
function lostFacts(rows: Rows, now: Date): LostFacts {
  const runs: LostRun[] = [
    ...rows.steps.flatMap((step): LostRun[] =>
      step.exit_code === null
        ? []
        : [
            {
              from: before(step.at.getTime(), step.duration_ms),
              to: step.at,
              head: step.head,
              cause: null,
              window: false,
              step: true,
              red: step.exit_code !== 0,
              what: `step:${step.name}`,
              host: step.host === 'mini' ? null : step.host,
              failed: step.failed,
            },
          ],
    ),
    ...rows.ci.map((run) => ({
      from: run.queued_at,
      to: run.finished_at,
      head: run.head_sha,
      // the step name a land refuses a red CI with
      cause: 'ci',
      window: false,
      step: false,
      red: conclusionVerdict(run.conclusion) === 'red',
      what: `ci:${run.workflow}`,
      host: null,
      failed: [],
    })),
    ...rows.windows.flatMap((window): LostRun[] =>
      window.acquired_at && window.exit_code !== null
        ? [
            {
              from: window.acquired_at,
              to: window.released_at,
              head: window.head,
              cause: window.step,
              window: true,
              step: false,
              red: window.exit_code !== 0,
              what: `window:${window.step}`,
              host: null,
              failed: [],
            },
          ]
        : [],
    ),
  ]
  return {
    now,
    runs,
    checks: rows.ci.flatMap((run) => {
      const verdict = conclusionVerdict(run.conclusion)
      return verdict
        ? [{ head: run.head_sha, workflow: run.workflow, at: run.finished_at, passed: verdict === 'green' }]
        : []
    }),
    exhausted: rows.budget.map((reading) => ({ from: reading.at, to: reading.reset_at })),
    waits: rows.steps.flatMap((step) => {
      if (step.host !== null && step.host !== 'mini') return []
      if (step.wait_ms <= 0) return []
      const start = before(step.at.getTime(), step.duration_ms)
      return [{ from: before(start.getTime(), step.wait_ms), to: start, placement: step.placement }]
    }),
    hostsFree: rows.hostsFree.map((sample) => sample.at),
  }
}

async function standingWithin(port: MergeStanding, worktree: string, ms: number): Promise<Line | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  const answer = port.standing(worktree).then((found) => (found.ok ? found.value : null))
  try {
    return await Promise.race([answer, late])
  } finally {
    clearTimeout(timer)
  }
}

export interface IssueSpansOptions {
  now: Date
  /** the live merge line; absent, it did not answer */
  mergeLine?: MergeStanding | undefined
  mergeTimeoutMs?: number
}

/** The newest repair filed against a lost cause, by its ledger key: open, or live since. */
export type Repairs = ReadonlyMap<string, NonNullable<IssueSpans['lost'][number]['repair']>>

/** What the store says of one change: the answer without its lost minutes, and what they are worked out from. */
export interface IssueTimes {
  view: Omit<IssueSpans, 'lost' | 'lostMinutes' | 'lostSentence' | 'split' | 'usual'>
  /** the splits of the product's changes closed in the last seven days */
  usual: Partial<Record<SpanKind, number>>[]
  spans: LostSpan[]
  facts: LostFacts
  repairs: Repairs
}

function repairsOf(rows: Rows): Repairs {
  return new Map(
    [...rows.repairs].map(([key, { issue, state, liveAt }]) => [
      key,
      state === 'closed'
        ? { issue, state: 'live' as const, since: liveAt?.toISOString() ?? null }
        : { issue, state: 'open' as const, since: null },
    ]),
  )
}

/**
 * The life of one change as spans on a clock, every one read from a stored row or the live merge line; null where there is
 * no such Issue. A kind with no source is listed under `unknown`, never guessed.
 */
export async function readIssueSpans(
  sql: SQL,
  issue: string,
  { now, mergeLine, mergeTimeoutMs = MERGE_LINE_TIMEOUT_MS }: IssueSpansOptions,
): Promise<IssueTimes | null> {
  const rows = await boundedRead(sql, TIMEOUT_MS, (tx) => readRows(tx, issue, now))
  if (!rows) return null
  const open = rows.issue.state !== 'closed'
  const worktree = rows.attempts.at(-1)?.worktree
  // outside the transaction: the line is asked of the host
  const asked = open && worktree
  const line = asked && mergeLine ? await standingWithin(mergeLine, worktree, mergeTimeoutMs) : null
  const lineAnswered = !asked || line !== null

  const place = placing(rows.attempts)
  const ships = shipSpans(rows)
  const reviews = reviewSpans(rows)
  const spans: Placed[] = [
    ...recordedWaits(rows, place),
    ...turnSpans(rows),
    ...stepSpans(rows, place, now),
    ...ciSpans(rows),
    ...mergeSpans(rows, place, line),
    ...reviews.spans,
    ...ships.spans,
  ].sort((a, b) => a.from.getTime() - b.from.getTime() || SPAN_KINDS.indexOf(a.kind) - SPAN_KINDS.indexOf(b.kind))

  const unknown: IssueSpans['unknown'] = []
  const lacks = (kind: SpanKind, why: string) => unknown.push({ kind, why })
  if (rows.attempts.some((a) => a.started_at && !rows.hooks.some((h) => h.attempt === a.attempt)))
    lacks('agent', 'a lead reported no hook event, so its turns are not stored')
  if (reviews.unstarted) lacks('review', 'a review was recorded without its start')
  if (open) lacks('review', 'a review is recorded at the ship: a running one is not stored')
  const ciCut = now.getTime() - CI_LEDGER_KEEP_DAYS * 86_400_000
  if (rows.attempts.some((a) => a.first_try_at.getTime() < ciCut))
    lacks('ci', `CI runs are kept ${CI_LEDGER_KEEP_DAYS} days, so earlier runs of this change may be missing`)
  if (open) lacks('ci', 'a running CI run is not stored')
  if (!lineAnswered) {
    lacks('merge_line', MERGE_NOT_ASKED)
    lacks('merge_window', MERGE_NOT_ASKED)
  }
  if (ships.unseen) lacks('live', 'a ship was never seen live')

  const numbers = [...new Set([...rows.attempts.map((a) => a.attempt), ...spans.map((s) => s.attempt)])]
  const view: IssueTimes['view'] = {
    issue,
    repo: rows.issue.repo,
    state: rows.issue.state,
    at: now.toISOString(),
    note: NOTE,
    attempts: numbers
      .sort((a, b) => a - b)
      .map((attempt) => {
        const own = rows.attempts.find((a) => a.attempt === attempt)
        return {
          attempt,
          branch: own?.branch ?? null,
          startedAt: own?.started_at?.toISOString() ?? null,
          spans: spans
            .filter((s) => s.attempt === attempt)
            .map((s): Span => ({
              kind: s.kind,
              from: s.from.toISOString(),
              to: s.to?.toISOString() ?? null,
              why: s.why ?? null,
              name: s.name ?? null,
              machine: s.machine ?? null,
              source: s.source,
            })),
        }
      }),
    station: stationOf(rows, spans, lineAnswered),
    unknown,
  }
  return { view, spans, facts: lostFacts(rows, now), repairs: repairsOf(rows), usual: rows.way.map((w) => w.seconds) }
}
