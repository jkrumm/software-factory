import {
  DEFAULT_CI_WORKFLOW,
  FULL_CI_WORKFLOW,
  type LandingFigures,
  LANDING_MAX_DAYS,
  type LandingModel,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { CI_LEDGER_KEEP_DAYS } from '../kernel/ci-retention.ts'
import { MINI } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'
import { isPr } from './ci-green.ts'
import { readDeployLog, releasesIn } from './deploy-log.ts'
import { REPO_OF_STEP } from './retro-build.ts'
import { shippedSince } from './ship-split.ts'
import { percentile } from './stats.ts'
import { isWorkRepo, type OpenProject } from './work.ts'

/**
 * The landing rules' figures per repo and UTC day, from stored rows alone: the shipped Issues, the CI ledger
 * (`factory.ci_runs`, `factory.ci_failed_tests`), the slot costs (`factory.step_costs`), the lead samples and this
 * server's `deploys.log`. Every figure falls in the span its moment lies in; a CI run's moment for minutes and reds is
 * when its first attempt was queued, as `read ci` counts it.
 */

const TIMEOUT_MS = 10_000
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** How far before the first span a red default branch is looked for. */
const RED_LOOKBACK_MS = 7 * DAY_MS
/** A test that failed on another branch this close to a red run was not that change's own. */
const ELSEWHERE_MS = DAY_MS

const RED = new Set(['failure', 'timed_out'])
const DEFAULT_BRANCHES = new Set(['master', 'main'])
/** A workflow that releases or deploys, by its file: `release.yml`, `deploy-web.yml`; `publish.yml` is a release's own step. */
const RELEASE_FILE = /(^|-)(release|deploy)(-|\.)/
const FULL_TITLE = /^CI full run of /

const num = z.coerce.number()
const Run = z.object({
  repo: z.string(),
  run_id: num,
  run_attempt: num,
  workflow: z.string(),
  workflow_file: z.string().nullable(),
  event: z.string(),
  head_branch: z.string().nullable(),
  head_sha: z.string(),
  conclusion: z.string(),
  created_at: z.date(),
  started_at: z.date(),
  finished_at: z.date(),
  job_minutes: num.nullable(),
  stood_in: z.boolean(),
})
type Run = z.infer<typeof Run>

const FailedTest = z.object({ repo: z.string(), run_id: num, run_attempt: num, test: z.string() })
/** `day`: whole days since the epoch. */
const Sum = z.object({ repo: z.string(), day: z.number().int(), inside: z.boolean(), value: num })
const Workflow = z.object({ name: z.string(), workflow: z.string().nullable() })

export interface LandingInput {
  now: Date
  from?: Date | undefined
  to?: Date | undefined
  /** days before the window to compare it with; default: as many as the window spans */
  before?: number | undefined
  repo?: string | undefined
  /** null: the caller hears every repo's name; else only these projects' */
  open: readonly OpenProject[] | null
  /** the repo this server deploys itself, and where its `deploys.log` is; absent: no releases from it */
  self?: { repo: string; dataDir: string } | undefined
}

/** One UTC day's part of the window, or of the days before it. */
interface Span {
  day: string
  inside: boolean
  from: number
  to: number
}

/** What one repo counted in one span; figures are read from these, never from other figures. */
interface Tally {
  changes: number
  ciMinutes: number
  quick: number[]
  redMinutes: number
  redRuns: number
  redNotOwn: number
  releases: number
  miniTestMinutes: number
  agentHours: number
}

const emptyTally = (): Tally => ({
  changes: 0,
  ciMinutes: 0,
  quick: [],
  redMinutes: 0,
  redRuns: 0,
  redNotOwn: 0,
  releases: 0,
  miniTestMinutes: 0,
  agentHours: 0,
})

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)
const keyOf = (day: string, inside: boolean): string => `${inside ? 'w' : 'b'} ${day}`
const round = (value: number): number => Math.round(value * 100) / 100

function spansOf(first: number, from: number, to: number): Span[] {
  const spans: Span[] = []
  for (let at = first; at < to;) {
    const midnight = (Math.floor(at / DAY_MS) + 1) * DAY_MS
    const inside = at >= from
    const end = Math.min(midnight, to, inside ? to : from)
    spans.push({ day: dayOf(at), inside, from: at, to: end })
    at = end
  }
  return spans
}

/** `percentile` to two decimals. */
function roundedPercentile(values: readonly number[], share: number): number | null {
  const value = percentile(values, share)
  return value === null ? null : round(value)
}

function figuresOf(tallies: readonly Tally[]): LandingFigures {
  const sum = (pick: (t: Tally) => number): number => tallies.reduce((total, t) => total + pick(t), 0)
  const quick = tallies.flatMap((t) => t.quick)
  const changes = sum((t) => t.changes)
  const ciMinutes = sum((t) => t.ciMinutes)
  const redRuns = sum((t) => t.redRuns)
  const redNotOwn = sum((t) => t.redNotOwn)
  const agentHours = sum((t) => t.agentHours)
  return {
    changes,
    ciMinutes: round(ciMinutes),
    ciMinutesPerChange: changes > 0 ? round(ciMinutes / changes) : null,
    quickRuns: quick.length,
    quickMedianMinutes: roundedPercentile(quick, 0.5),
    quickP90Minutes: roundedPercentile(quick, 0.9),
    redMinutes: round(sum((t) => t.redMinutes)),
    redRuns,
    redNotOwn,
    redNotOwnShare: redRuns > 0 ? round(redNotOwn / redRuns) : null,
    releases: sum((t) => t.releases),
    miniTestMinutes: round(sum((t) => t.miniTestMinutes)),
    agentHours: round(agentHours),
    changesPerAgentHour: agentHours > 0 ? round(changes / agentHours) : null,
  }
}

/** A run that runs every test of one commit of the default branch. */
const isFull = (run: Run): boolean => run.workflow_file === FULL_CI_WORKFLOW || FULL_TITLE.test(run.workflow)

interface Red {
  from: number
  to: number
}

/**
 * When one repo's default branch was red. A push run's red ends with any later green run of it; a full run's red ends
 * with a later green full run alone, as a push run tests less. A verdict on an older run than the last green says nothing.
 */
function redStretches(runs: readonly Run[], until: number): Red[] {
  const verdicts = runs
    .filter(
      (run) =>
        !isPr(run.event) &&
        run.head_branch !== null &&
        DEFAULT_BRANCHES.has(run.head_branch) &&
        (run.conclusion === 'success' || RED.has(run.conclusion)),
    )
    .toSorted((a, b) => a.finished_at.getTime() - b.finished_at.getTime())
  const track = () => ({ since: null as number | null, red: 0, green: 0 })
  const push = track()
  const full = track()
  const stretches: Red[] = []
  for (const run of verdicts) {
    const created = run.created_at.getTime()
    const at = run.finished_at.getTime()
    if (run.conclusion === 'success') {
      for (const own of isFull(run) ? [push, full] : [push]) {
        own.green = Math.max(own.green, created)
        if (own.since === null || created < own.red) continue
        stretches.push({ from: own.since, to: at })
        own.since = null
      }
      continue
    }
    const own = isFull(run) ? full : push
    if (created < own.green) continue
    own.since ??= at
    own.red = Math.max(own.red, created)
  }
  for (const own of [push, full]) if (own.since !== null) stretches.push({ from: own.since, to: until })
  // the two tracks overlap: a minute counts once
  const merged: Red[] = []
  for (const next of stretches.toSorted((a, b) => a.from - b.from)) {
    const last = merged.at(-1)
    if (last && next.from <= last.to) last.to = Math.max(last.to, next.to)
    else merged.push({ ...next })
  }
  return merged
}

/** Of one repo's red pull request runs, those whose red was not the change's own. */
function notOwnOf(reds: readonly Run[], runs: readonly Run[], failed: ReadonlyMap<string, string[]>): Set<Run> {
  const attempt = (run: Run) => `${run.run_id} ${run.run_attempt}`
  const commit = (run: Run) => `${run.workflow_file ?? run.workflow} ${run.head_sha}`
  const passed = new Set(runs.filter((run) => run.conclusion === 'success' && !run.stood_in).map(commit))
  const redOn = new Map<string, { branch: string | null; at: number }[]>()
  for (const run of runs) {
    if (!RED.has(run.conclusion)) continue
    for (const test of failed.get(attempt(run)) ?? []) {
      const on = redOn.get(test) ?? []
      on.push({ branch: run.head_branch, at: run.finished_at.getTime() })
      redOn.set(test, on)
    }
  }
  const elsewhere = (run: Run, test: string): boolean =>
    (redOn.get(test) ?? []).some(
      (other) => other.branch !== run.head_branch && Math.abs(other.at - run.finished_at.getTime()) <= ELSEWHERE_MS,
    )
  return new Set(
    reds.filter((run) => {
      if (passed.has(commit(run))) return true
      const tests = failed.get(attempt(run)) ?? []
      return tests.length > 0 && tests.every((test) => elsewhere(run, test))
    }),
  )
}

export async function readLandingFigures(sql: SQL, input: LandingInput): Promise<LandingModel> {
  const now = input.now.getTime()
  const to = (input.to ?? input.now).getTime()
  // yesterday and today unless asked
  const from = input.from?.getTime() ?? (Math.floor(to / DAY_MS) - 1) * DAY_MS
  const before = input.before ?? Math.min(LANDING_MAX_DAYS, Math.ceil((to - from) / DAY_MS))
  const first = from - before * DAY_MS
  const spans = spansOf(first, from, to)
  const [start, end, split] = [new Date(first), new Date(to), new Date(from)]
  const since = new Date(first - RED_LOOKBACK_MS)
  // runs a day past the window still say whether a red in it was the change's own
  const runsUntil = new Date(to + ELSEWHERE_MS)

  const [shipped, deploys, stored] = await Promise.all([
    shippedSince(sql, start),
    input.self ? readDeployLog(input.self.dataDir) : '',
    boundedRead(sql, TIMEOUT_MS, async (tx) => {
      const runs: unknown[] = await tx`
        SELECT repo, run_id, run_attempt, workflow, workflow_file, event, head_branch, head_sha, conclusion,
          coalesce((SELECT f.queued_at FROM factory.ci_runs f
            WHERE f.repo = ci_runs.repo AND f.run_id = ci_runs.run_id AND f.run_attempt = 1), queued_at) AS created_at,
          started_at, finished_at, job_minutes, coalesce(stood_in, false) AS stood_in
        FROM factory.ci_runs WHERE finished_at >= ${since} AND queued_at < ${runsUntil}`
      const failed: unknown[] = await tx`
        SELECT f.repo, f.run_id, f.run_attempt, concat_ws(' ', f.file, f.name) AS test
        FROM factory.ci_failed_tests f JOIN factory.ci_runs r USING (repo, run_id, run_attempt)
        WHERE r.finished_at >= ${since} AND r.queued_at < ${runsUntil}`
      const minutes: unknown[] = await tx`
        SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, floor(extract(epoch FROM at) / 86400)::int AS day,
          at >= ${split} AS inside, sum(duration_ms)::float8 / 60000 AS value
        FROM factory.step_costs
        WHERE repo IS NOT NULL AND at >= ${start} AND at < ${end} AND coalesce(host, ${MINI}) = ${MINI}
        GROUP BY 1, 2, 3`
      // one sample a minute and worktree
      const hours: unknown[] = await tx`
        SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, floor(extract(epoch FROM at) / 86400)::int AS day,
          at >= ${split} AS inside, count(DISTINCT (date_trunc('minute', at), worktree))::float8 / 60 AS value
        FROM factory.lead_samples WHERE at >= ${start} AND at < ${end}
        GROUP BY 1, 2, 3`
      const workflows: unknown[] = await tx`
        SELECT name, project->>'ciWorkflow' AS workflow FROM factory.planning_projects`
      return {
        runs: runs.map((raw) => Run.parse(raw)),
        failed: failed.map((raw) => FailedTest.parse(raw)),
        minutes: minutes.map((raw) => Sum.parse(raw)),
        hours: hours.map((raw) => Sum.parse(raw)),
        workflows: workflows.map((raw) => Workflow.parse(raw)),
      }
    }),
  ])

  const heard = (repo: string) =>
    (input.repo === undefined || repo === input.repo) && (input.open === null || !isWorkRepo(repo, input.open))
  const tallies = new Map<string, Map<string, Tally>>()
  const tallyAt = (repo: string, at: number): Tally | null => {
    if (!heard(repo) || at < first || at >= to) return null
    return tallyOf(repo, keyOf(dayOf(at), at >= from))
  }
  const tallyOf = (repo: string, key: string): Tally => {
    const own = tallies.get(repo) ?? new Map<string, Tally>()
    tallies.set(repo, own)
    const tally = own.get(key) ?? emptyTally()
    own.set(key, tally)
    return tally
  }

  for (const change of shipped) {
    const tally = tallyAt(change.repo, change.at.getTime())
    if (tally) tally.changes += 1
  }
  for (const row of stored.minutes)
    if (heard(row.repo)) tallyOf(row.repo, keyOf(dayOf(row.day * DAY_MS), row.inside)).miniTestMinutes += row.value
  for (const row of stored.hours)
    if (heard(row.repo)) tallyOf(row.repo, keyOf(dayOf(row.day * DAY_MS), row.inside)).agentHours += row.value
  if (input.self)
    for (const at of releasesIn(deploys, { from: start, to: end })) {
      const tally = tallyAt(input.self.repo, at.getTime())
      if (tally) tally.releases += 1
    }

  const named = new Map(stored.workflows.map((row) => [row.name, row.workflow ?? DEFAULT_CI_WORKFLOW]))
  const isCi = (run: Run): boolean =>
    isFull(run) ||
    (run.workflow_file === null
      ? run.workflow.toLowerCase() === 'ci'
      : run.workflow_file === (named.get(run.repo) ?? DEFAULT_CI_WORKFLOW))
  const failed = Map.groupBy(stored.failed, (row) => row.repo)

  for (const [repo, runs] of Map.groupBy(
    stored.runs.filter((run) => heard(run.repo)),
    (run) => run.repo,
  )) {
    const newest = new Map<number, number>()
    for (const run of runs) newest.set(run.run_id, Math.max(newest.get(run.run_id) ?? 0, run.run_attempt))
    const ci = runs.filter(isCi)
    for (const run of runs) {
      const created = tallyAt(repo, run.created_at.getTime())
      if (created) created.ciMinutes += run.job_minutes ?? 0
      if (
        run.conclusion === 'success' &&
        !isPr(run.event) &&
        run.workflow_file !== null &&
        RELEASE_FILE.test(run.workflow_file)
      ) {
        const done = tallyAt(repo, run.finished_at.getTime())
        if (done) done.releases += 1
      }
    }
    for (const run of ci) {
      if (!isPr(run.event) || run.conclusion !== 'success' || run.stood_in) continue
      if (run.run_attempt !== newest.get(run.run_id)) continue
      tallyAt(repo, run.created_at.getTime())?.quick.push(
        (run.finished_at.getTime() - run.started_at.getTime()) / 60_000,
      )
    }
    const reds = ci.filter((run) => isPr(run.event) && RED.has(run.conclusion))
    const tests = new Map<string, string[]>()
    for (const row of failed.get(repo) ?? []) {
      const key = `${row.run_id} ${row.run_attempt}`
      tests.set(key, [...(tests.get(key) ?? []), row.test])
    }
    const notOwn = notOwnOf(reds, ci, tests)
    for (const run of reds) {
      const tally = tallyAt(repo, run.created_at.getTime())
      if (!tally) continue
      tally.redRuns += 1
      if (notOwn.has(run)) tally.redNotOwn += 1
    }
    for (const red of redStretches(ci, Math.min(to, now))) {
      for (const span of spans) {
        const length = Math.min(red.to, span.to) - Math.max(red.from, span.from)
        if (length > 0) tallyOf(repo, keyOf(span.day, span.inside)).redMinutes += length / 60_000
      }
    }
  }

  const answer = (repo: string, own: readonly ReadonlyMap<string, Tally>[]) => {
    const at = (span: Span): Tally[] => own.flatMap((of) => of.get(keyOf(span.day, span.inside)) ?? [])
    return {
      repo,
      window: figuresOf(spans.filter((span) => span.inside).flatMap(at)),
      before: before > 0 ? figuresOf(spans.filter((span) => !span.inside).flatMap(at)) : null,
      days: spans.filter((span) => span.inside).map((span) => ({ day: span.day, ...figuresOf(at(span)) })),
    }
  }
  const repos = [...tallies]
    .map(([repo, own]) => answer(repo, [own]))
    .toSorted((a, b) => b.window.changes - a.window.changes || a.repo.localeCompare(b.repo))
  const oldest = now - CI_LEDGER_KEEP_DAYS * DAY_MS
  return {
    from: split.toISOString(),
    to: end.toISOString(),
    beforeFrom: before > 0 ? start.toISOString() : null,
    all: answer('all', [...tallies.values()]),
    repos,
    notes: [
      'from stored rows: CI runs are read from GitHub about every 15 minutes, and a make deploy of another repo is not recorded as a release',
      ...(first < oldest
        ? [`CI runs and lead samples are kept ${CI_LEDGER_KEEP_DAYS} days: the older days of this answer are short`]
        : []),
    ],
  }
}
