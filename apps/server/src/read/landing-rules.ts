import { FULL_CI_WORKFLOW, namesFullRun, testedShaOf } from '@software-factory/contract'
import { durationMs } from '@software-factory/contract/project'
import type { SQL } from 'bun'
import * as z from 'zod'
import { issuePlanRows } from '../adapters/postgres/issue-plan.ts'
import { RUN_MS } from '../kernel/batch-run.ts'
import { TOGETHER_HOLD_MS } from '../kernel/plan-together.ts'
import { RELEASE_OR_DEPLOY_FILE } from '../kernel/release-file.ts'
import { isPr } from './ci-green.ts'

/**
 * Where a repo breaks a landing rule (`project.yaml` `batch`, `deploy.cadence`), from stored rows alone: merge windows
 * (`factory.merge_windows`), the full runs of the CI ledger, the batch verdicts and the releases. `landing-figures.ts`
 * adds these up per UTC day.
 */

/** The ledger reads GitHub about this often: a younger deadline is not judged yet. */
const LEDGER_LAG_MS = 15 * 60_000
const JUDGED = new Set(['success', 'failure', 'timed_out'])
/** The reasons of a release that waited: for the timer, or for the last row of its plan. */
const WAITED = new Set(['timer', 'plan'])

/** What a repo's project.yaml asks of it; `paths`: its batch tests those files alone. */
export interface Rules {
  /**
   * A landed change is overdue when no full run that holds it has finished this long after: the repo's `batch.after`,
   * the longest wait for a run to start, and one run. Null: no batch.
   */
  dueMs: number | null
  paths: boolean
  cadenceMs: number | null
}

const NO_RULES: Rules = { dueMs: null, paths: false, cadenceMs: null }

const RuleRow = z.object({
  name: z.string(),
  after: z.string().nullable(),
  paths: z.boolean(),
  cadence: z.string().nullable(),
})
/** `together`: the landing is a row's of a plan released together, whose run waits for the plan's last row */
const Landing = z.object({ repo: z.string(), at: z.date(), together: z.boolean().default(false) })
const Verdict = z.object({
  repo: z.string(),
  sha: z.string(),
  verdict: z.enum(['flaky', 'red']).nullable(),
  decided_at: z.date().nullable(),
  culprits: z.array(z.string()),
})
type Verdict = z.infer<typeof Verdict>
const Release = z.object({
  repo: z.string(),
  sha: z.string(),
  reason: z.string(),
  started_at: z.date(),
  ended_at: z.date(),
})
type Release = z.infer<typeof Release>

export interface RuleRows {
  rules: ReadonlyMap<string, Rules>
  landings: z.infer<typeof Landing>[]
  verdicts: Verdict[]
  /** the releases that went live, oldest first */
  releases: Release[]
}

export async function readRuleRows(tx: SQL, options: { since: Date; until: Date }): Promise<RuleRows> {
  const { since, until } = options
  // a work repo hears the owner alone: no batch and no timer runs for it
  const rules: unknown[] = await tx`
    SELECT name,
      CASE WHEN jsonb_typeof(project->'batch') = 'object' THEN coalesce(project->'batch'->>'after', '60m') END AS after,
      coalesce(jsonb_array_length(project->'batch'->'paths') > 0, false) AS paths,
      project->'deploy'->>'cadence' AS cadence
    FROM factory.planning_projects WHERE source = 'file' AND coalesce(project->>'work', 'false') <> 'true'`
  const landings: unknown[] = await tx`
    WITH together AS MATERIALIZED (
      SELECT a.worktree_path FROM ${issuePlanRows(tx)}
      JOIN factory.plans p ON p.id = issue_plan.plan AND p.release = 'together'
      JOIN factory.lead_attempts a ON a.issue_id = issue_plan.issue_id
      WHERE a.worktree_path IS NOT NULL
    )
    SELECT project AS repo, released_at AS at, coalesce(cwd IN (SELECT worktree_path FROM together), false) AS together
    FROM factory.merge_windows
    WHERE released_at >= ${since} AND released_at < ${until} AND exit_code = 0 AND acquired_at IS NOT NULL`
  const verdicts: unknown[] = await tx`
    SELECT repo, sha, verdict, decided_at,
      ARRAY(SELECT c->>'sha' FROM jsonb_array_elements(culprits) c) AS culprits
    FROM factory.batch_verdicts WHERE opened_at >= ${since}`
  const releases: unknown[] = await tx`
    SELECT repo, sha, reason, started_at, ended_at FROM factory.releases
    WHERE outcome = 'live' AND ended_at < ${until} ORDER BY ended_at`
  return {
    rules: new Map(
      rules.map((raw) => {
        const row = RuleRow.parse(raw)
        const afterMs = row.after ? durationMs(row.after) : null
        return [
          row.name,
          {
            dueMs: afterMs ? afterMs + RUN_MS : null,
            paths: row.paths,
            cadenceMs: row.cadence ? (durationMs(row.cadence) ?? null) : null,
          },
        ]
      }),
    ),
    landings: landings.map((raw) => Landing.parse(raw)),
    verdicts: verdicts.map((raw) => Verdict.parse(raw)),
    releases: releases.map((raw) => Release.parse(raw)),
  }
}

/** The columns of a CI run these rules read. */
export interface RuleRun {
  workflow: string
  workflow_file: string | null
  event: string
  head_sha: string
  tested_sha: string | null
  conclusion: string
  /** false: a release or deploy run that released nothing; null or absent: not judged */
  released?: boolean | null | undefined
  /** when its first attempt was queued */
  created_at: Date
  finished_at: Date
}

/** A successful run of a release or deploy workflow off a pull request that released something: one release. */
export const isRelease = (run: {
  conclusion: string
  event: string
  workflow_file: string | null
  released?: boolean | null | undefined
}): boolean =>
  run.conclusion === 'success' &&
  run.released !== false &&
  !isPr(run.event) &&
  run.workflow_file !== null &&
  RELEASE_OR_DEPLOY_FILE.test(run.workflow_file)

/** A run that runs every test of one commit of the default branch. */
export const isFull = (run: Pick<RuleRun, 'workflow' | 'workflow_file'>): boolean =>
  run.workflow_file === FULL_CI_WORKFLOW || namesFullRun(run.workflow)

const testedBy = (run: RuleRun): string =>
  run.tested_sha ?? testedShaOf({ event: run.event, head_sha: run.head_sha, display_title: run.workflow })

export interface Stretch {
  from: number
  to: number
}

/** Overlapping stretches as one, so a minute counts once. */
export function merged(stretches: readonly Stretch[]): Stretch[] {
  const out: Stretch[] = []
  for (const next of stretches.toSorted((a, b) => a.from - b.from)) {
    const last = out.at(-1)
    if (last && next.from <= last.to) last.to = Math.max(last.to, next.to)
    else out.push({ ...next })
  }
  return out
}

/** One repo's broken rules. Each list holds the moments a figure counts. */
export interface Broken {
  rules: Rules
  landings: Date[]
  /** landed changes no full run finished for in time, by when they landed */
  overdue: Date[]
  /** while a full run was red: until a green one or its flaky verdict */
  red: Stretch[]
  /** the same until a change was named for it */
  unnamed: Stretch[]
  /** changes a red batch named: the quick check let them through; by when the verdict fell */
  letThrough: Date[]
  /** releases of the timer's loop that went live, and those of them that did not wait for the timer */
  released: Date[]
  atOnce: Date[]
  /** from when on releases are judged against the cadence: its first release; null: it has none */
  timedFrom: number | null
  /** the minutes a green commit has waited to be live at `at`; null: no rule, or nothing released yet */
  behindAt: (at: number) => number | null
}

export function brokenRules(repo: string, rows: RuleRows, runs: readonly RuleRun[], until: number): Broken {
  const rules = rows.rules.get(repo) ?? NO_RULES
  const { dueMs } = rules
  const judged =
    dueMs !== null
      ? runs
          .filter((run) => isFull(run) && JUDGED.has(run.conclusion))
          .toSorted((a, b) => a.finished_at.getTime() - b.finished_at.getTime())
      : []
  const green = judged.filter((run) => run.conclusion === 'success')
  const landed = rows.landings.filter((row) => row.repo === repo)
  const landings = landed.map((row) => row.at)
  const lateOf = ({ at, together }: (typeof landed)[number], ruleMs: number): boolean => {
    const due = at.getTime() + ruleMs + (together ? TOGETHER_HOLD_MS : 0)
    // a run queued before the change landed does not hold it
    return (
      due + LEDGER_LAG_MS <= until && !judged.some((run) => run.created_at >= at && run.finished_at.getTime() <= due)
    )
  }
  const overdue = dueMs !== null ? landed.filter((row) => lateOf(row, dueMs)).map((row) => row.at) : []

  const verdicts = dueMs !== null ? rows.verdicts.filter((row) => row.repo === repo) : []
  const named = verdicts.filter((row) => row.culprits.length > 0)
  const redRuns = judged.filter((run) => run.conclusion !== 'success')
  const redUntil = (extra: readonly number[]): Stretch[] =>
    merged(
      redRuns.map((run) => {
        const from = run.finished_at.getTime()
        const ends = [
          ...extra,
          ...verdicts.flatMap((row) =>
            row.sha === testedBy(run) && row.verdict === 'flaky' ? (row.decided_at?.getTime() ?? []) : [],
          ),
          ...green.map((other) => other.finished_at.getTime()),
        ].filter((at) => at >= from)
        return { from, to: Math.min(until, ...ends) }
      }),
    )
  const culprits = new Map<string, Date>()
  for (const row of named)
    for (const sha of row.culprits) if (row.decided_at && !culprits.has(sha)) culprits.set(sha, row.decided_at)

  const releases = rules.cadenceMs === null ? [] : rows.releases.filter((row) => row.repo === repo)
  const behindAt = (at: number): number | null => {
    const live = releases.findLast((release) => release.ended_at.getTime() <= at)
    if (!live || dueMs === null) return null
    const waiting = green.find(
      (run) => run.finished_at > live.started_at && run.finished_at.getTime() <= at && testedBy(run) !== live.sha,
    )
    return waiting ? (at - waiting.finished_at.getTime()) / 60_000 : 0
  }
  return {
    rules,
    landings,
    overdue,
    red: redUntil([]),
    unnamed: redUntil(named.flatMap((row) => row.decided_at?.getTime() ?? [])),
    letThrough: [...culprits.values()],
    released: releases.map((release) => release.ended_at),
    atOnce: releases.filter((release) => !WAITED.has(release.reason)).map((release) => release.ended_at),
    timedFrom: releases[0]?.started_at.getTime() ?? null,
    behindAt,
  }
}
