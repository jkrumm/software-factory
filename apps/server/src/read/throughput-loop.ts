import type { MiniCause } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type {
  BudgetFact,
  IssueFate,
  KeptHomeFact,
  LostFact,
  ProjectBudgets,
  StepRun,
  TenantFacts,
  WaitFact,
  WindowFacts,
} from '../domains/improve/throughput.ts'
import { countedFrom, isCut, MIN_CUT_BASELINE_DAYS } from '../kernel/epoch.ts'
import {
  BASELINE_DAYS,
  CHECK_FAST_SUFFIX,
  DEFAULT_PEAK_MIB,
  MIN_FAIL_RUNS,
  MIN_FAST_RUNS,
  MIN_QUICK_RUNS,
  QUEUE_PROJECT,
  PROCESS_GROWTH_MIB,
  MIN_TENANT_BASELINE_DAYS,
  TENANT_DAY_HOURS,
  WAIT_SUBJECTS,
  waitSubjectOf,
} from '../kernel/throughput-limits.ts'
import { MINI, stayReason, stepRuleOf, type StepRule } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'
import { type CiSpec, readCiGate } from './ci-gate.ts'
import { readDeclaredSteps } from './declared-steps.ts'
import { MINI_PLACEMENT_SQL, miniCause } from './machine-use.ts'
import { queuedHours } from './queue-time.ts'
import { REPO_OF_STEP } from './retro-build.ts'
import { issueOfBranch, LOST_CAUSES } from '@software-factory/contract'

const DAY_MS = 86_400_000
const num = z.coerce.number()

/** What a step ran: its name's last word (`<project> check-changed`). `stepKindOf` again: read/ may not import it. */
const targetOf = (name: string): string => name.slice(name.lastIndexOf(' ') + 1)

/** The tier of a step: `<project> check-fast` is `fast`, `<project> check` is `full`, any other step its own last word. */
const tierOf = (name: string): string => {
  const last = targetOf(name)
  return last === 'check-fast' ? 'fast' : last === 'check' ? 'full' : last
}

const StepRow = z.object({
  repo: z.string(),
  name: z.string(),
  duration_ms: num,
  exit_code: z.coerce.number().nullable(),
  peak: z.coerce.number().nullable(),
  at: z.coerce.date(),
  commit: z.string().nullable(),
  cwd: z.string().nullable(),
  branch: z.string().nullable(),
  host: z.string().nullable(),
  /** its caller's signal ended it: it judged nothing, and its duration is no run of the step */
  stopped: z.boolean().nullable(),
})

/**
 * Whether a step's gate is the default branch's: it ran on `master`/`main`, on a lead's `factory/` branch (cut from it), or
 * on no recorded branch (a detached HEAD, a step recorded before the branch was). Any other branch is a maintenance line
 * (a frozen `v1`) whose Makefile and stack differ, so its peaks, durations and failures say nothing of the default's gate.
 * A `factory/` branch counts even when its Issue targets a maintenance base: the branch name does not say. `master` and
 * `main` are the default branches here, the pair the CI ledger reads too.
 */
const ofGateLine = (s: { branch: string | null }): boolean =>
  s.branch === null || s.branch === 'master' || s.branch === 'main' || s.branch.startsWith('factory/')

/** `ofGateLine` as SQL, for a read that groups rows before they reach it. */
const GATE_LINE_SQL = `(branch IS NULL OR branch IN ('master', 'main') OR branch LIKE 'factory/%')`

/**
 * The session a run came from: its Issue on a lead's `factory/<issue>-<attempt>` branch, else its branch. A run with no
 * branch recorded is a session of its own: nothing shows it is one Issue's.
 */
const sessionOf = (row: { branch: string | null; at: Date }): string =>
  row.branch === null ? `unrecorded ${row.at.getTime()}` : (issueOfBranch(row.branch) ?? row.branch)

/** The check tiers every repo has (`check-fast`, `check`): their peaks count whatever branch ran them. */
const CHECK_TIERS: readonly string[] = ['fast', 'full']

/**
 * Whether a step's peak counts (the ranking's and the `peak` budget's one rule): a check tier always, any other step once
 * its runs come from two sessions, so a one-off ad-hoc name of one Issue says nothing of the project's gate. `sessions` is
 * `sessionsByStep` of the runs that may show it recurring.
 */
const peakCounts = (row: { repo: string; name: string }, sessions: ReadonlyMap<string, ReadonlySet<string>>): boolean =>
  CHECK_TIERS.includes(tierOf(row.name)) || (sessions.get(stepKey(row.repo, row.name))?.size ?? 0) > 1

/** The sessions each step (repo and name) ran in. */
function sessionsByStep(rows: readonly { repo: string; name: string; branch: string | null; at: Date }[]) {
  const sessions = new Map<string, Set<string>>()
  for (const row of rows) {
    const k = stepKey(row.repo, row.name)
    sessions.set(k, (sessions.get(k) ?? new Set<string>()).add(sessionOf(row)))
  }
  return sessions
}

const stepRunOf = (row: z.infer<typeof StepRow>): StepRun => ({
  at: row.at,
  name: row.name,
  minutes: row.duration_ms / 60_000,
  peakMib: row.peak,
  exitCode: row.exit_code,
  commit: row.commit,
  dir: row.cwd?.replace(/\/+$/, '').split('/').at(-1) || null,
})

const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) return 0
  const rank = (sorted.length - 1) * p
  const low = Math.floor(rank)
  const high = Math.ceil(rank)
  return (sorted[low] ?? 0) + ((sorted[high] ?? 0) - (sorted[low] ?? 0)) * (rank - low)
}

const FirstRow = z.object({ at: z.date().nullable() })

interface WaitRow {
  kind: string
  project: string
  issue_ids: string
  minutes: number
}

/**
 * The wait rows as findings read them: memory and account waits are the factory's (one fact per reason, the repos they hit
 * named), a claim or lane wait is the repo's own (one fact per project).
 */
function waitFacts(rows: readonly WaitRow[]): WaitFact[] {
  const facts = new Map<string, WaitFact & { ids: Set<string> }>()
  const byRepo = new Map<string, Map<string, number>>()
  for (const row of rows) {
    const reason = waitSubjectOf(row.kind)
    if (reason === null) continue
    const factory = reason === 'memory' || reason === 'account'
    const project = factory ? QUEUE_PROJECT : row.project
    const k = `${reason}\n${project}`
    const fact = facts.get(k) ?? {
      reason,
      project,
      minutes: 0,
      issues: 0,
      repos: [],
      ids: new Set<string>(),
    }
    fact.minutes += row.minutes
    for (const id of row.issue_ids.split(',')) fact.ids.add(id)
    const repos = byRepo.get(k) ?? new Map<string, number>()
    repos.set(row.project, (repos.get(row.project) ?? 0) + row.minutes)
    byRepo.set(k, repos)
    facts.set(k, fact)
  }
  return [...facts.entries()].map(([k, { ids, ...fact }]) => ({
    ...fact,
    issues: ids.size,
    repos: [...(byRepo.get(k) ?? [])]
      .map(([project, minutes]) => ({ project, minutes }))
      .toSorted((a, b) => b.minutes - a.minutes || a.project.localeCompare(b.project)),
  }))
}

/**
 * Steps a repo says are no step, muted from the throughput reads: the ranking, the `peak`, `fast` and `fail` budgets. A repo's
 * project.yaml names them (free-planning-poker: `measure`, the name leads give one-off measurement scripts that name paths
 * outside the worktree). Remove an entry to count the step again.
 */
const MUTED_STEPS: readonly { repo: string; target: string }[] = [{ repo: 'free-planning-poker', target: 'measure' }]

/** Whether a step is one `MUTED_STEPS` names, by its repo and the last word of its name (a lead's prefix does not matter). */
const isMutedStep = (row: { repo: string; name: string }): boolean =>
  MUTED_STEPS.some((m) => m.repo === row.repo && targetOf(row.name) === m.target)

const stepRows = async (tx: SQL, from: Date, to: Date) =>
  (
    (await tx`
      SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, name, duration_ms, exit_code, peak_rss_mib AS peak, at,
        vcs_ref_head_revision AS commit, cwd, branch, host, stopped
      FROM factory.step_costs WHERE repo IS NOT NULL AND at >= ${from} AND at < ${to}`) as unknown[]
  )
    .map((raw) => StepRow.parse(raw))
    .filter((row) => !isMutedStep(row))

/** A step's name as the slot-minutes figure counts it: a lead's `factory-<issue>-<attempt> ` prefix left off (`stepNames` does the same). */
const COUNTED_NAME = "regexp_replace(name, '^factory-[0-9]+-[0-9]+ ', '')"

/** A step's key in the `Set` `countingSteps` returns: its repo and its name, a lead's `factory-<issue>-<attempt> ` prefix left off. */
const countedName = (name: string): string => name.replace(/^factory-\d+-\d+ /, '')
const stepKey = (repo: string, name: string): string => `${repo}\n${countedName(name)}`

const RepoNameRow = z.object({ repo: z.string(), name: z.string() })

/**
 * The steps that count in the slot-minutes figure: those whose name the repo recorded on at least `MIN_CUT_BASELINE_DAYS`
 * days of the baseline before `before`. A step a repo newly puts into slots (an existing suite moved there, a one-off
 * ad-hoc run) has no such record, so it is left out until the baseline holds it, as `check-fast` always was. `withFast`:
 * the repos that record `check-fast` that way, whose baseline median takes only the days that recorded one.
 */
const countingSteps = async (
  tx: SQL,
  before: Date,
  epoch: Date | null,
): Promise<{ steps: Set<string>; withFast: Set<string> }> => {
  const since = countedFrom(new Date(before.getTime() - BASELINE_DAYS * DAY_MS), epoch)
  const rows: unknown[] = await tx`
    SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, ${tx.unsafe(COUNTED_NAME)} AS name FROM factory.step_costs
    WHERE repo IS NOT NULL AND at >= ${since} AND at < ${before}
    GROUP BY 1, 2 HAVING count(DISTINCT date_trunc('day', at)) >= ${MIN_CUT_BASELINE_DAYS}`
  const steps = new Set<string>()
  const withFast = new Set<string>()
  for (const raw of rows) {
    const row = RepoNameRow.parse(raw)
    if (isMutedStep(row)) continue
    steps.add(stepKey(row.repo, row.name))
    if (row.name.endsWith(CHECK_FAST_SUFFIX)) withFast.add(row.repo)
  }
  return { steps, withFast }
}

const HOUR_MS = 3_600_000

/** The mini causes a repo or the factory can remove; a step that needs the mini, or had no room elsewhere, is none. */
const REMOVABLE: readonly MiniCause[] = ['not_recognised', 'held_after_red', 'not_admitted']

const KeptRow = z.object({
  repo: z.string(),
  name: z.string(),
  reason: z.string().nullable(),
  why: z.string(),
  runs: num,
  wait_ms: num,
  last_at: z.coerce.date(),
})

/** Whether a stored or computed reason says the step needs the mini: no repo and no factory change moves it. */
const needsMini = (why: string): boolean => miniCause('stays', why) === 'needs_mini'

/**
 * Whether one host's clause of a stored reason is one the step's `remote: true` of today overrides
 * (`app/capacity-slots.ts`, `miniOnlyWhy`): a `make` called by its path, files written off the mini, and, with
 * `needs: [network]` too, the network wanted there.
 */
const overridden = (clause: string, step: StepRule): boolean =>
  step.remote === true &&
  (clause.includes('is not declared remote: true') ||
    clause.includes('it wrote files off the mini') ||
    (clause.includes('it needed the network off the mini') && step.needs.includes('network')))

/** A stored reason without the hosts' clauses (`not on <host>: …`) today's rule overrides; empty when none is left. */
const stillHolding = (why: string, step: StepRule): string =>
  why
    .split(/; (?=not on )/)
    .filter((clause) => !overridden(clause, step))
    .join('; ')

/**
 * The mini runs of `[from, to)` with a removable reason, per repo, step and stored reason, and what they queued. A stored
 * reason is as old as its run: a step that needs the mini by today's rule, or by the newest run that was never weighed for
 * a host (`stays`), is left out whole, its older rows too. What today's `remote: true` overrides is taken out of a
 * reason (`stillHolding`), and a row with nothing left is left out.
 */
async function readKeptHome(tx: SQL, from: Date, to: Date): Promise<KeptHomeFact[]> {
  const rows: unknown[] = await tx`
    SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, ${tx.unsafe(COUNTED_NAME)} AS name, p.reason, p.why,
      count(*) AS runs, coalesce(sum(c.wait_ms), 0) AS wait_ms, max(c.at) AS last_at
    FROM (SELECT * FROM factory.step_costs WHERE repo IS NOT NULL AND at >= ${from} AND at < ${to}) c
    ${tx.unsafe(MINI_PLACEMENT_SQL)}
    WHERE coalesce(c.host, '${tx.unsafe(MINI)}') = '${tx.unsafe(MINI)}' AND p.why IS NOT NULL
    GROUP BY 1, 2, 3, 4`
  const parsed = rows.map((raw) => KeptRow.parse(raw))
  const { stepsOf, defaultsOf } = await readDeclaredSteps(tx)
  const ruleOf = ({ repo, name }: z.infer<typeof KeptRow>) =>
    stepRuleOf(repo, stepsOf(repo), name, false, defaultsOf.get(repo))
  const homeToday = (row: z.infer<typeof KeptRow>): boolean => {
    const { name } = row
    const step = ruleOf(row)
    if (!step) return false
    const why = stayReason({ key: name, kind: targetOf(name), step, pinnedHere: false })
    return why !== null && needsMini(why)
  }
  const keyOf = (row: z.infer<typeof KeptRow>): string => `${row.repo} ${row.name}`
  // oldest first, so the newest `stays` row of a step is the one the map keeps
  const newest = new Map(
    parsed
      .filter((row) => row.reason === 'stays')
      .toSorted((a, b) => a.last_at.getTime() - b.last_at.getTime())
      .map((row) => [keyOf(row), row.why]),
  )
  return parsed
    .filter(
      (row) =>
        REMOVABLE.includes(miniCause(row.reason, row.why)) &&
        !isMutedStep({ repo: row.repo, name: row.name }) &&
        !needsMini(newest.get(keyOf(row)) ?? '') &&
        !homeToday(row),
    )
    .flatMap((row) => {
      const step = ruleOf(row)
      const why = step ? stillHolding(row.why, step) : row.why
      if (why === '') return []
      return [{ project: row.repo, step: row.name, why, runs: row.runs, minutes: row.wait_ms / 60_000 }]
    })
}

/** The ships a cause cost the most, as a finding lists them. */
const WORST_LISTED = 10

const WayRow = z.object({ issue_id: z.string(), project: z.string(), cause: z.enum(LOST_CAUSES), seconds: num })

/** Per cause the ships of `[from, to)` it hit, their minutes and their products. */
async function readLost(tx: SQL, from: Date, to: Date): Promise<LostFact[]> {
  const rows: unknown[] = await tx`
    SELECT w.issue_id, w.project, l.key AS cause, l.value::float8 AS seconds
    FROM factory.way_time w, jsonb_each_text(w.lost) l
    WHERE w.closed_at >= ${from} AND w.closed_at < ${to} AND l.value::float8 > 0
    ORDER BY seconds DESC, w.issue_id`
  const parsed = rows.map((raw) => WayRow.parse(raw))
  const minutesOf = (list: readonly z.infer<typeof WayRow>[]) => list.reduce((sum, r) => sum + r.seconds, 0) / 60
  return [...Map.groupBy(parsed, (r) => r.cause)].map(([cause, list]) => ({
    cause,
    ships: list.length,
    minutes: minutesOf(list),
    products: [...Map.groupBy(list, (r) => r.project)]
      .map(([project, own]) => ({ project, ships: own.length, minutes: minutesOf(own) }))
      .toSorted((a, b) => b.minutes - a.minutes),
    worst: list.slice(0, WORST_LISTED).map((r) => ({ issue: r.issue_id, project: r.project, minutes: r.seconds / 60 })),
  }))
}

const median = (values: readonly number[]): number =>
  percentile(
    values.toSorted((a, b) => a - b),
    0.5,
  )

const HourRow = z.object({ hour: z.coerce.date() })
const TenantHourRow = z.object({ hour: z.coerce.date(), tenant: z.string(), mib_minutes: num })

/**
 * The tenant class over `[from, to)` from the hourly rollups (`host_class_hours`: complete hours only, so an hour that had
 * not ended by `to` is not read). A mean is the summed MiB-minutes over the window's sampled hours times 60, so an hour a
 * tenant is absent counts 0. With `baseline`, each tenant's mean over the newest `TENANT_DAY_HOURS` is returned with its
 * median over the `BASELINE_DAYS` buckets of that length before them: a bucket is a day of the host being sampled, a
 * tenant absent in one counts 0, and fewer than `MIN_TENANT_BASELINE_DAYS` such buckets leave the median null.
 */
async function readTenantFacts(
  tx: SQL,
  from: Date,
  to: Date,
  baseline: boolean,
  epoch: Date | null = null,
): Promise<TenantFacts> {
  const dayFrom = countedFrom(new Date(to.getTime() - TENANT_DAY_HOURS * HOUR_MS), epoch)
  const since = countedFrom(new Date(dayFrom.getTime() - BASELINE_DAYS * TENANT_DAY_HOURS * HOUR_MS), epoch)
  const start = baseline ? new Date(Math.min(from.getTime(), since.getTime())) : from
  const hourRows: unknown[] = await tx`
    SELECT DISTINCT hour FROM factory.host_class_hours
    WHERE hour >= ${start} AND hour + interval '1 hour' <= ${to}`
  const tenantRows: unknown[] = await tx`
    SELECT hour, tenant, sum(mib_minutes)::float8 AS mib_minutes FROM factory.host_class_hours
    WHERE class = 'tenant' AND tenant <> '' AND hour >= ${start} AND hour + interval '1 hour' <= ${to}
    GROUP BY hour, tenant`
  const hours = hourRows.map((raw) => HourRow.parse(raw).hour.getTime())
  const rows = tenantRows.map((raw) => TenantHourRow.parse(raw))
  const means = (windowFrom: Date) => {
    const sampled = hours.filter((h) => h >= windowFrom.getTime()).length
    const sums = new Map<string, number>()
    for (const r of rows) {
      if (r.hour.getTime() >= windowFrom.getTime()) sums.set(r.tenant, (sums.get(r.tenant) ?? 0) + r.mib_minutes)
    }
    return { sampled, mean: (tenant: string) => (sampled === 0 ? 0 : (sums.get(tenant) ?? 0) / (sampled * 60)), sums }
  }
  const window = means(from)
  const members = [...window.sums.keys()]
    .map((tenant) => ({ tenant, mib: Math.round(window.mean(tenant)) }))
    .toSorted((a, b) => b.mib - a.mib || a.tenant.localeCompare(b.tenant))
  const classMib = members.reduce((sum, m) => sum + m.mib, 0)

  const day: TenantFacts['day'] = []
  if (baseline) {
    const newest = means(dayFrom)
    const bucketMs = TENANT_DAY_HOURS * HOUR_MS
    // bucket 0 is the oldest of the 14 days before the newest 24 hours
    const bucketOf = (at: number) => Math.floor((at - since.getTime()) / bucketMs)
    const sampledBuckets = new Map<number, number>()
    for (const h of hours) {
      if (h < since.getTime() || h >= dayFrom.getTime()) continue
      sampledBuckets.set(bucketOf(h), (sampledBuckets.get(bucketOf(h)) ?? 0) + 1)
    }
    const perBucket = new Map<string, Map<number, number>>()
    for (const r of rows) {
      if (r.hour.getTime() < since.getTime() || r.hour.getTime() >= dayFrom.getTime()) continue
      const buckets = perBucket.get(r.tenant) ?? new Map<number, number>()
      buckets.set(bucketOf(r.hour.getTime()), (buckets.get(bucketOf(r.hour.getTime())) ?? 0) + r.mib_minutes)
      perBucket.set(r.tenant, buckets)
    }
    const enough = sampledBuckets.size >= MIN_TENANT_BASELINE_DAYS
    for (const tenant of new Set([...newest.sums.keys(), ...perBucket.keys()])) {
      const buckets = perBucket.get(tenant)
      day.push({
        tenant,
        mib: Math.round(newest.mean(tenant)),
        medianMib: enough
          ? Math.round(median([...sampledBuckets].map(([b, n]) => (buckets?.get(b) ?? 0) / (n * 60))))
          : null,
      })
    }
    day.sort((a, b) => a.tenant.localeCompare(b.tenant))
  }
  return { hours: window.sampled, classMib, members, day }
}

const ClosedRow = z.object({ repo: z.string(), closed: num })
const MedianRow = z.object({ repo: z.string(), median: num })
const GrownRow = z.object({ name: z.string(), class: z.string(), repo: z.string(), grown: num, minutes: num })

/**
 * The host over `[from, to)` as the throughput loop ranks it: the raw figures per project from `step_costs`, the closed
 * Issues, the notable processes and the queue intervals. `peakBudgetMib` is a project's `budgets.peak` (the default
 * for a project not in it). With `baseline`, a project's slot-minutes per closed Issue also carries the median of the same
 * ratio per day over the 14 days before `from`. That ratio counts only the steps `countingSteps` names, and a repo that
 * records `check-fast` takes its median over the days that recorded one. Every figure is SQL over stored rows, bounded so a
 * slow read ends as an error the pass notes.
 */
export async function readWindowFacts(
  sql: SQL,
  options: {
    from: Date
    to: Date
    peakBudgetMib: ReadonlyMap<string, number>
    baseline: boolean
    /**
     * the start of the ranking window this read's slot-minutes per closed Issue are compared with (default `from`): its
     * baseline decides which steps count, so a before, its target and its after count the same steps
     */
    comparedFrom?: Date
    /** how each project answers to CI; a project not in it has no CI figure */
    ci?: ReadonlyMap<string, CiSpec>
    /** the counting epoch: the window starts there when it is later, and a baseline it cuts needs 3 days after it */
    epoch?: Date | null
  },
): Promise<WindowFacts> {
  const epoch = options.epoch ?? null
  const from = countedFrom(options.from, epoch)
  const { to } = options
  const days = Math.max(0, (to.getTime() - from.getTime()) / DAY_MS)
  return boundedRead(sql, 20_000, async (tx) => {
    const steps = await stepRows(tx, from, to)
    const comparedFrom = countedFrom(options.comparedFrom ?? from, epoch)
    const counting = await countingSteps(tx, comparedFrom, epoch)
    const leftOut = new Map<string, Map<string, number>>()

    const sessions = sessionsByStep(steps.filter((row) => row.peak !== null && ofGateLine(row)))
    const runs = new Map<string, WindowFacts['runs'][number]>()
    const tierRuns = new Map<string, { project: string; tier: string; runs: number }>()
    const peaks = new Map<
      string,
      { project: string; tier: string; peaks: number[]; minutes: number[]; rows: z.infer<typeof StepRow>[] }
    >()
    for (const row of steps) {
      const failed = row.exit_code !== null && row.exit_code !== 0
      const minutes = row.duration_ms / 60_000
      const r = runs.get(row.repo) ?? {
        project: row.repo,
        runs: 0,
        failedRuns: 0,
        failedMinutes: 0,
        minutes: 0,
      }
      r.runs++
      r.minutes += minutes
      if (!counting.steps.has(stepKey(row.repo, row.name))) {
        const names = leftOut.get(row.repo) ?? new Map<string, number>()
        const name = countedName(row.name)
        leftOut.set(row.repo, names.set(name, (names.get(name) ?? 0) + minutes))
      }
      if (failed) {
        r.failedRuns++
        r.failedMinutes += minutes
      }
      runs.set(row.repo, r)
      const tier = tierOf(row.name)
      const tierKey = `${row.repo}\n${tier}`
      tierRuns.set(tierKey, { project: row.repo, tier, runs: (tierRuns.get(tierKey)?.runs ?? 0) + 1 })
      if (row.peak === null || !ofGateLine(row) || !peakCounts(row, sessions)) continue
      const k = `${row.repo}\n${tier}`
      const p = peaks.get(k) ?? { project: row.repo, tier, peaks: [], minutes: [], rows: [] }
      p.rows.push(row)
      p.peaks.push(row.peak)
      p.minutes.push(minutes)
      peaks.set(k, p)
    }

    const closedRows: unknown[] = await tx`
      SELECT i.repo, count(*) AS closed FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
      WHERE e.result = 'applied' AND e.to_state = 'closed' AND e.outcome = 'done' AND e.at >= ${from} AND e.at < ${to}
      GROUP BY i.repo`
    const closed = new Map(closedRows.map((raw) => ClosedRow.parse(raw)).map((r) => [r.repo, r.closed]))

    const baseline = new Map<string, number>()
    if (options.baseline) {
      const wanted = new Date(from.getTime() - BASELINE_DAYS * DAY_MS)
      const since = countedFrom(wanted, epoch)
      // a baseline the epoch cuts is a median of the days after it: with fewer than 3 of them there is none
      const needed = isCut(wanted, epoch) ? MIN_CUT_BASELINE_DAYS : 1
      // a repo that counts check-fast compares with its days that recorded one, and a median of fewer than 3 is none
      const keep = tx.array([...counting.withFast], 'TEXT')
      const counted = tx.array([...counting.steps], 'TEXT')
      const rows: unknown[] = await tx`
        WITH step AS (
          SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, date_trunc('day', at) AS d, duration_ms,
            right(name, ${CHECK_FAST_SUFFIX.length}::int) = ${CHECK_FAST_SUFFIX} AS fast,
            (${tx.unsafe(REPO_OF_STEP)} || chr(10) || ${tx.unsafe(COUNTED_NAME)}) = ANY(${counted}) AS counted
          FROM factory.step_costs WHERE repo IS NOT NULL AND at >= ${since} AND at < ${from}),
        slot AS (
          SELECT repo, d, coalesce(sum(duration_ms) FILTER (WHERE counted), 0) / 60000.0 AS m
          FROM step GROUP BY repo, d HAVING NOT repo = ANY(${keep}) OR bool_or(fast)),
        done AS (
          SELECT i.repo, date_trunc('day', e.at) AS d, count(*) AS c
          FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
          WHERE e.result = 'applied' AND e.to_state = 'closed' AND e.outcome = 'done' AND e.at >= ${since} AND e.at < ${from}
          GROUP BY 1, 2)
        SELECT slot.repo, percentile_cont(0.5) WITHIN GROUP (ORDER BY slot.m / done.c)::float8 AS median
        FROM slot JOIN done ON done.repo = slot.repo AND done.d = slot.d GROUP BY slot.repo
        HAVING count(*) >= CASE WHEN slot.repo = ANY(${keep}) THEN ${MIN_CUT_BASELINE_DAYS}::int ELSE ${needed}::int END`
      for (const raw of rows) {
        const r = MedianRow.parse(raw)
        baseline.set(r.repo, r.median)
      }
    }

    const grown: unknown[] = await tx`
      SELECT name, class, coalesce(repo, '') AS repo, max(footprint_mib) - min(footprint_mib) AS grown, count(*) AS minutes
      FROM factory.host_process_samples WHERE at >= ${from} AND at < ${to}
      GROUP BY pid, name, class, repo HAVING max(footprint_mib) - min(footprint_mib) >= ${PROCESS_GROWTH_MIB}`
    // the waits the loop reads, by interval kind and project, clipped to the window
    const waitKinds = new Set<string>(Object.values(WAIT_SUBJECTS).flat())
    const spans = (await queuedHours(tx, { from, to }, { alone: true })).filter((s) => waitKinds.has(s.kind))
    const [first] = (await tx`SELECT min(from_at) AS at FROM factory.queue_alone`) as unknown[]
    const waitsCountedSince = FirstRow.parse(first).at
    const waited = [...Map.groupBy(spans, (s) => JSON.stringify([s.kind, s.project]))].map(([key, rows]) => {
      const [kind, project] = z.tuple([z.string(), z.string()]).parse(JSON.parse(key))
      return {
        kind,
        project,
        issue_ids: [...new Set(rows.map((s) => s.issue))].join(','),
        minutes: rows.reduce((sum, s) => sum + s.hours * 60, 0),
      }
    })

    const tenants = await readTenantFacts(tx, from, to, options.baseline, epoch)
    const projects = new Set([...runs.keys(), ...closed.keys()])
    return {
      days,
      runs: [...runs.values()],
      tierRuns: [...tierRuns.values()],
      perIssue: [...projects].map((project) => {
        const leftOutSteps = [...(leftOut.get(project) ?? [])].map(([name, minutes]) => ({ name, minutes }))
        const leftOutMinutes = leftOutSteps.reduce((total, s) => total + s.minutes, 0)
        return {
          project,
          minutes: (runs.get(project)?.minutes ?? 0) - leftOutMinutes,
          leftOutMinutes,
          leftOutSteps,
          closed: closed.get(project) ?? 0,
          baselineMedian: baseline.get(project) ?? null,
        }
      }),
      steps: [...peaks.values()].map((p) => {
        const budgetMib = options.peakBudgetMib.get(p.project) ?? DEFAULT_PEAK_MIB
        return {
          project: p.project,
          tier: p.tier,
          runs: p.peaks.length,
          peakP90Mib: Math.round(
            percentile(
              p.peaks.toSorted((a, b) => a - b),
              0.9,
            ),
          ),
          budgetMib,
          overMinutes: p.peaks.reduce((sum, peak, i) => (peak > budgetMib ? sum + (p.minutes[i] ?? 0) : sum), 0),
          over: p.rows.filter((row) => (row.peak ?? 0) > budgetMib).map(stepRunOf),
        }
      }),
      processes: grown.map((raw) => {
        const r = GrownRow.parse(raw)
        return {
          name: r.name,
          class: r.class,
          project: r.repo === '' ? QUEUE_PROJECT : r.repo,
          grownMib: r.grown,
          minutes: r.minutes,
        }
      }),
      // a window the counting began inside holds a few days' waits under all its days: it ranks and reads none
      waits: waitsCountedSince !== null && waitsCountedSince <= from ? waitFacts(waited) : [],
      waitsCountedSince,
      tenants,
      keptHome: await readKeptHome(tx, from, to),
      lost: await readLost(tx, from, to),
      ci: await readCiGate(tx, {
        from,
        to,
        beforeFrom: options.baseline ? ciBeforeFrom({ from: options.from, to, epoch }) : null,
        projects: options.ci ?? new Map(),
      }),
    }
  })
}

/**
 * The CI figure's before window: as long as the one asked for, right before it, as far as the epoch counts it. Cut by the
 * epoch it is judged, like every cut baseline, only with `MIN_CUT_BASELINE_DAYS` whole days.
 */
function ciBeforeFrom({ from, to, epoch }: { from: Date; to: Date; epoch: Date | null }): Date | null {
  const wanted = new Date(from.getTime() - (to.getTime() - from.getTime()))
  const since = countedFrom(wanted, epoch)
  if (isCut(wanted, epoch) && from.getTime() - since.getTime() < MIN_CUT_BASELINE_DAYS * DAY_MS) return null
  return since
}

const isRed = (s: { exit_code: number | null }): boolean => s.exit_code !== null && s.exit_code !== 0

/** A lead's own branch (`factory/<issue>-<attempt>`): the main checkout never holds it, so a step on it is a lead's wherever its worktree lies (a repo's wtp config may put it outside `.claude/worktrees`). */
const isLeadBranch = (branch: string | null): boolean =>
  branch !== null && branch.startsWith('factory/') && issueOfBranch(branch) !== undefined

/** Where a lead builds: a step in it is of a branch before its merge. */
const LEAD_WORKTREE = /\/\.claude\/worktrees\//

/**
 * Whether the `fail` share counts a step: one run outside a lead's worktree or branch, where the main checkout stands for the default
 * branch. Every step in a lead's worktree is its red-green loop on work in progress, a clean tree at a commit of the default
 * branch included: a lead's probes before its first commit run at exactly that (a branch cut from master), and a squash merge
 * gives the landed commit another hash than the lead's head, so no clean tree there is a run after the merge.
 */
const ofDefaultBranch = (s: z.infer<typeof StepRow>): boolean =>
  !LEAD_WORKTREE.test(s.cwd ?? '') && !isLeadBranch(s.branch)

interface FailShare {
  failed: number
  counted: number
  rate: number
}

/** The share of the counted steps that exited non-zero. */
function failShare(counted: readonly z.infer<typeof StepRow>[]): FailShare {
  const red = counted.filter(isRed).length
  return { failed: red, counted: counted.length, rate: counted.length === 0 ? 0 : red / counted.length }
}

/** How many failing steps a breach names: the rest are a count, so the text stays one short line. */
const FAILURES_NAMED = 8

/** The counted failing steps by name and exit code, most first, so a lead needs no database read; `left` uncounted steps are said. */
function failureLines(steps: readonly z.infer<typeof StepRow>[], left: number): string[] {
  const groups = new Map<string, { name: string; exit: number; count: number }>()
  for (const s of steps) {
    if (!isRed(s)) continue
    const exit = s.exit_code ?? 0
    const key = `${s.name}\n${exit}`
    const group = groups.get(key) ?? { name: s.name, exit, count: 0 }
    group.count++
    groups.set(key, group)
  }
  const ranked = [...groups.values()].toSorted(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name) || a.exit - b.exit,
  )
  const named = ranked.slice(0, FAILURES_NAMED).map((g) => `${g.name} exit ${g.exit} x${g.count}`)
  const rest = ranked.slice(FAILURES_NAMED).reduce((sum, g) => sum + g.count, 0)
  const lines = named.length === 0 ? [] : [`Failing steps: ${named.join('; ')}${rest > 0 ? `; ${rest} more` : ''}.`]
  if (left > 0)
    lines.push(`${left} steps of lead branches before their merge are left out of the count: work still in progress.`)
  return lines
}

const seconds = (ms: number): string => `${Math.round(ms / 1000)}s`

/** How far back a `fast` budget looks for a run to judge before it says there is none: one quiet day proves nothing. */
const UNMEASURED_DAYS = 7

/** How many of the recorded step names an unmeasured `fast` budget lists. */
const STEPS_NAMED = 8

/** Each repo's step names since `from` with how often each ran: a week of whole rows is too much for a 5-minute pass. */
const stepNames = async (tx: SQL, from: Date, to: Date) =>
  (
    (await tx`
      SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, regexp_replace(name, '^factory-[0-9]+-[0-9]+ ', '') AS name, count(*) AS runs
      FROM factory.step_costs WHERE repo IS NOT NULL AND ${tx.unsafe(GATE_LINE_SQL)} AND at >= ${from} AND at < ${to} GROUP BY 1, 2`) as unknown[]
  )
    .map((raw) => StepName.parse(raw))
    .filter((row) => !isMutedStep(row))

const StepName = z.object({ repo: z.string(), name: z.string(), runs: num })

/** What a `fast` budget says when no recorded step is one it judges: what was recorded instead, and what to change. */
function unmeasuredFast(
  budget: ProjectBudgets,
  recorded: readonly z.infer<typeof StepName>[],
): Pick<BudgetFact, 'unmeasured' | 'value' | 'detail'> {
  const target = budget.fastTarget
  const names = recorded.map((s) => s.name).toSorted()
  const runs = recorded.reduce((sum, s) => sum + s.runs, 0)
  const rest = names.length - STEPS_NAMED
  return {
    unmeasured: true,
    value: `the last ${UNMEASURED_DAYS} days hold ${runs} recorded steps and none whose name ends in \` ${target}\``,
    detail: [
      `Recorded instead: ${names.slice(0, STEPS_NAMED).join(', ')}${rest > 0 ? `, ${rest} more` : ''}.`,
      `A check that takes slots for inner steps only records no whole run. Take one slot around the whole check under a name that ends in \` ${target}\` (\`factory slot run --name "<repo> ${target}" -- …\`), or take \`budgets.fast\` out.`,
    ],
  }
}

const share = (value: number): string => `${Math.round(value * 1000) / 10}%`

/** Each step of the week with the branch it ran on, once per branch: what shows a step recurring beyond one session. */
const stepBranches = async (tx: SQL, from: Date, to: Date) =>
  (
    (await tx`
      SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, name, branch, max(at) AS at
      FROM factory.step_costs
      WHERE repo IS NOT NULL AND peak_rss_mib IS NOT NULL AND ${tx.unsafe(GATE_LINE_SQL)} AND at >= ${from} AND at < ${to}
      GROUP BY 1, 2, 3, CASE WHEN branch IS NULL THEN at END`) as unknown[]
  ).map((raw) => StepBranch.parse(raw))

const StepBranch = z.object({ repo: z.string(), name: z.string(), branch: z.string().nullable(), at: z.coerce.date() })

/** What the `peak` budget says of a day: the largest counted peak, and which run made it. */
function peakValue(row: z.infer<typeof StepRow> | undefined): string {
  if (!row) return 'no counted step recorded a peak'
  return [
    `the largest step peaked at ${row.peak} MiB: \`${row.name}\` on ${row.host ?? 'mini'}`,
    `branch ${row.branch ?? 'not recorded'}`,
    `commit ${row.commit?.slice(0, 8) ?? 'not recorded'}`,
    `at ${row.at.toISOString().slice(0, 16)}Z`,
  ].join(', ')
}

/**
 * Each set budget against the last 24 hours of the project's steps: `fast` the median of the `fastTarget` runs (at least
 * `MIN_FAST_RUNS` of them; `unmeasured` when `UNMEASURED_DAYS` hold none of them but `MIN_FAST_RUNS` other steps: a
 * Makefile that slots only its inner steps), `peak` the largest peak memory of one step that counts (`peakCounts` over
 * the last week), named with its host, branch, commit and time, `fail` the share of steps
 * that exited non-zero (at least `MIN_FAIL_RUNS` steps). A budget the day has too few runs to judge is not over, and
 * neither is a median or a share over a window the counting epoch cut under a day: it is one lead's red-green loop, not
 * the project's day (the ranking waits the same way, `MIN_RANK_DAYS`; `unmeasured` needs the whole of its
 * `UNMEASURED_DAYS`). `peak` is a maximum: a step over it is over in any window.
 *
 * `fail` leaves out a lead branch's steps before its merge (`ofDefaultBranch`), and is over only when the share
 * held on the day before as well, judged over a whole day too: a one-day burst or a window that reaches back past the epoch
 * is no breach. The failing steps by name and exit code ride along as context.
 */
export async function readBudgetFacts(
  sql: SQL,
  options: { now: Date; budgets: readonly ProjectBudgets[]; epoch?: Date | null },
): Promise<BudgetFact[]> {
  const from = countedFrom(new Date(options.now.getTime() - DAY_MS), options.epoch ?? null)
  const wholeDay = options.now.getTime() - from.getTime() >= DAY_MS
  const wanted = options.budgets.filter((b) => b.fastMs !== null || b.peakMib !== null || b.failShare !== null)
  if (wanted.length === 0) return []
  const dayAgo = new Date(options.now.getTime() - DAY_MS)
  const before = countedFrom(new Date(dayAgo.getTime() - DAY_MS), options.epoch ?? null)
  const beforeWhole = dayAgo.getTime() - before.getTime() >= DAY_MS
  const wantsFail = wanted.some((b) => b.failShare !== null)
  const wantsFast = wanted.some((b) => b.fastMs !== null)
  const weekAgo = new Date(options.now.getTime() - UNMEASURED_DAYS * DAY_MS)
  const weekFrom = countedFrom(weekAgo, options.epoch ?? null)
  const weekWhole = weekFrom.getTime() === weekAgo.getTime()
  const wantsPeak = wanted.some((b) => b.peakMib !== null)
  const { steps, week, prior, branches } = await boundedRead(sql, 20_000, async (tx) => ({
    branches: wantsPeak ? await stepBranches(tx, weekFrom, options.now) : [],
    week: wantsFast && weekWhole ? await stepNames(tx, weekFrom, options.now) : [],
    steps: await stepRows(tx, from, options.now),
    prior: wantsFail && beforeWhole ? await stepRows(tx, before, dayAgo) : [],
  }))
  const sessions = sessionsByStep(branches)
  const facts: BudgetFact[] = []
  for (const b of wanted) {
    const mine = steps.filter((s) => s.repo === b.project && ofGateLine(s))
    if (b.fastMs !== null) {
      const fast = mine
        .filter((s) => targetOf(s.name) === b.fastTarget && !s.stopped)
        .map((s) => s.duration_ms)
        .toSorted((x, y) => x - y)
      const median = percentile(fast, 0.5)
      const minRuns = b.quick === true ? MIN_QUICK_RUNS : MIN_FAST_RUNS
      const recorded = week.filter((s) => s.repo === b.project)
      const unmeasured =
        recorded.reduce((sum, s) => sum + s.runs, 0) >= MIN_FAST_RUNS &&
        !recorded.some((s) => targetOf(s.name) === b.fastTarget)
      facts.push({
        project: b.project,
        repo: b.repo,
        budget: 'fast',
        limit: seconds(b.fastMs),
        value: `the median of ${fast.length} ${b.fastTarget} runs is ${seconds(median)}`,
        over: wholeDay && fast.length >= minRuns && median > b.fastMs,
        ...(fast.length >= minRuns && !unmeasured ? { figure: Math.round(median) } : {}),
        ...(b.quick === true ? { quick: true as const } : {}),
        ...(unmeasured ? unmeasuredFast(b, recorded) : {}),
      })
    }
    if (b.peakMib !== null) {
      const largest = mine
        .filter((s) => s.peak !== null && peakCounts(s, sessions))
        .toSorted((x, y) => (y.peak ?? 0) - (x.peak ?? 0) || y.at.getTime() - x.at.getTime())[0]
      facts.push({
        project: b.project,
        repo: b.repo,
        budget: 'peak',
        limit: b.peakMib % 1024 === 0 ? `${b.peakMib / 1024}GiB` : `${b.peakMib}MiB`,
        value: peakValue(largest),
        over: (largest?.peak ?? 0) > b.peakMib,
        ...(largest?.peak == null ? {} : { figure: largest.peak }),
      })
    }
    if (b.failShare !== null) {
      const counted = mine.filter((s) => ofDefaultBranch(s) && !s.stopped)
      const today = failShare(counted)
      const yesterday = failShare(
        prior.filter((s) => s.repo === b.project && ofGateLine(s) && ofDefaultBranch(s) && !s.stopped),
      )
      const holds = (day: FailShare): boolean => day.counted >= MIN_FAIL_RUNS && day.rate > (b.failShare ?? 1)
      facts.push({
        project: b.project,
        repo: b.repo,
        budget: 'fail',
        limit: share(b.failShare),
        value: `${today.failed} of ${today.counted} steps failed (${share(today.rate)})${
          beforeWhole ? `, the day before ${yesterday.failed} of ${yesterday.counted} (${share(yesterday.rate)})` : ''
        }`,
        over: wholeDay && beforeWhole && holds(today) && holds(yesterday),
        detail: failureLines(counted, mine.filter((s) => !s.stopped).length - counted.length),
        figure: Math.round(today.rate * 1000) / 10,
      })
    }
  }
  return facts
}

const ShippedRow = z.object({
  id: z.string(),
  state: z.string(),
  outcome: z.string().nullable(),
  shipped_at: z.coerce.date().nullable(),
})

/** How the Issues ended and when they shipped, by Issue id: what the ledger reads to know a finding's Issue shipped. */
export async function readIssueFates(sql: SQL, ids: readonly string[]): Promise<Map<string, IssueFate>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await boundedRead(
    sql,
    10_000,
    (tx) => tx`
      SELECT i.id, i.state, i.outcome,
        (SELECT max(e.at) FROM factory.issue_events e WHERE e.issue_id = i.id AND e.kind = 'shipped' AND e.result = 'applied') AS shipped_at
      FROM factory.issues i WHERE i.id = ANY(${tx.array([...ids], 'TEXT')})`,
  )
  return new Map(
    rows.map((raw) => {
      const r = ShippedRow.parse(raw)
      return [r.id, { state: r.state, outcome: r.outcome, shippedAt: r.shipped_at }]
    }),
  )
}
