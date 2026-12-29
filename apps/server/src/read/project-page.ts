import {
  BUILT_IN_PROBE_NAMES,
  catalogueEntry,
  DEFAULT_CI_WORKFLOW,
  ciAfterPush,
  HYGIENE_ACTIONS,
  HYGIENE_FIX_OUTCOMES,
  HYGIENE_OUTCOMES,
  type HygieneCatalogueEntry,
  type HygieneFindingRow,
  type HygienePassRow,
  type HygieneProbeRow,
  type ProjectChecks,
  type ProjectCounts,
  type ProjectHygieneModel,
  type ProjectPageModel,
  type Standing,
  standingOf,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import type { FindingIssue } from '../domains/hygiene/hygiene-lifecycle.ts'
import * as z from 'zod'
import { DEFAULT_LEADS } from '@software-factory/contract/project'
import { PLACES_START, placesOf } from '../kernel/places.ts'
import { countsOf, DIGEST_WINDOW_MS, groupByProject, shipped, type DigestIssue } from '../kernel/digest-scope.ts'
import { projectOf } from '../kernel/project-of.ts'
import { queueKindOf, type QueueReasons } from './flow.ts'
import { loopReads } from './loops.ts'
import { readHealedRegressions, readIncidents, readOpenRegressions } from './production.ts'
import { readMergeWindows } from './merge-windows.ts'
import { readProjectQueues } from './project-queue.ts'
import { issueNames, shortOf } from './short-name.ts'

/**
 * The project screens' read models: the list of projects, one project's page and one project's hygiene, from the stored
 * projects, their Issues (as the digests count them), the door's routes and the hygiene passes. Read-only SQL; the plan rows
 * come from `GET /v1/projects/:name/plan` and the open Issues from `GET /v1/flow`.
 */

/** The built-in probes of the hygiene loop in the catalogue's order (`PROBES` of `domains/hygiene/hygiene-model.ts` less `probe`; a test holds them equal). */
export const BUILT_IN_PROBES = BUILT_IN_PROBE_NAMES

/** The key prefix of a finding the document judgment filed (`JUDGMENT_PREFIX` of `domains/hygiene/hygiene.ts`; a test holds them equal). */
export const DOCUMENT_PREFIX = 'judgment:'

/** The `ref` of a pass that made no checkout (`NO_REF` of `domains/hygiene/hygiene.ts`; a test holds them equal). */
export const NO_REF = 'none'

const DAY_MS = 24 * 3_600_000
const SHIPPED_ITEMS = 100
/** The days of merge windows the page reads: a week, the span its shipped bars use. */
const MERGE_DAYS = 7
const PASSES = 5
/** How far back the run of passes that raised a finding is followed. */
export const FINDING_LOOKBACK_MS = 30 * DAY_MS
/** Passes read for the probes' last runs and the lifecycle: a fortnight of daily passes and the weekly ones. */
const RECENT_PASSES = 16
const LIFECYCLE_ROWS = 20
const FIX_ROWS = 20

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

// -- the stored project --------------------------------------------------------------------------------------------------

/** The part of the stored `project.yaml` (defaults filled in) these screens show; `prefault` fills what an older row lacks. */
const StoredProject = z.object({
  work: z.boolean().prefault(false),
  leads: z.number().int().prefault(0),
  lanes: z.record(z.string(), z.object({ leads: z.number().int() })).prefault({}),
  slots: z.object({ run: z.string().optional() }).prefault({}),
  checks: z.object({ fast: z.string(), full: z.string(), ci: z.boolean() }).nullable().prefault(null),
  ship: z.array(z.object({ via: z.enum(['push', 'pr']) })).prefault([]),
  ciWorkflow: z.string().prefault(DEFAULT_CI_WORKFLOW),
  doctor: z.string().nullable().prefault(null),
  signals: z.record(z.string(), z.unknown()).prefault({}),
  deploy: z
    .object({
      mode: z.enum(['auto', 'make', 'agentic', 'none']).prefault('none'),
      hold: z.string().prefault('0m'),
      targets: z.array(z.object({ name: z.string(), verify: z.string() })).prefault([]),
      probes: z
        .array(z.object({ name: z.string(), http: z.string(), expect: z.number().int().prefault(200) }))
        .prefault([]),
    })
    .prefault({}),
  hygiene: z
    .object({
      check: z.boolean().prefault(true),
      reason: z.string().optional(),
      skip: z.array(z.object({ probe: z.string(), reason: z.string() })).prefault([]),
      probes: z.array(z.object({ name: z.string(), target: z.string() })).prefault([]),
    })
    .prefault({}),
})
type StoredProject = z.infer<typeof StoredProject>

const ProjectRow = z.object({
  name: z.string(),
  repo: z.string(),
  source: z.enum(['file', 'local', 'defaults']),
  project: z.unknown(),
  project_error: z.unknown(),
  branch: z.string().nullable(),
  synced_at: z.date().nullable(),
})

export interface Project {
  name: string
  repo: string
  source: 'file' | 'local' | 'defaults'
  stored: StoredProject
  /** the stored project as the sync parsed it, defaults filled in; `{}` when no file was read */
  raw: Record<string, unknown>
  /** the message of the `project.yaml` that does not parse */
  error: string | null
  branch: string | null
  syncedAt: Date | null
  /** no `project.yaml` of its own, or one that says `work: true` (`read/work.ts`) */
  work: boolean
}

const MessageRow = z.object({ message: z.string() })

const messageOf = (value: unknown): string | null => {
  const parsed = MessageRow.safeParse(json(value))
  return parsed.success ? parsed.data.message : null
}

export async function loadProjects(sql: SQL): Promise<Project[]> {
  const rows: unknown[] = await sql`
    SELECT name, repo, source, project, project_error, branch, synced_at FROM factory.planning_projects ORDER BY name`
  return rows.map((raw) => {
    const row = ProjectRow.parse(raw)
    const rawProject = json(row.project) ?? {}
    const stored = StoredProject.parse(rawProject)
    return {
      name: row.name,
      repo: row.repo,
      source: row.source,
      stored,
      raw: isRecord(rawProject) ? rawProject : {},
      error: messageOf(row.project_error),
      branch: row.branch,
      syncedAt: row.synced_at,
      work: row.source !== 'file' || stored.work,
    }
  })
}

// -- the issues ---------------------------------------------------------------------------------------------------------

export async function issuesOf(sql: SQL, projects: readonly Project[], now: Date): Promise<Map<string, DigestIssue[]>> {
  // two windows: the last 7 days and the 7 before, for the shipped bars
  const issues = await loopReads(sql).digestIssues(new Date(now.getTime() - 2 * DIGEST_WINDOW_MS))
  return groupByProject(projects, issues)
}

export const iso = (date: Date): string => date.toISOString()
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// -- hygiene passes ------------------------------------------------------------------------------------------------------

const Judgment = z.object({
  outcome: z.enum(HYGIENE_OUTCOMES).prefault('skipped'),
  reason: z.string().prefault(''),
})
const Run = z.object({
  probe: z.string(),
  outcome: z.enum(['clean', 'found', 'skipped', 'failed']),
  detail: z.string().prefault(''),
  covers: z.string().optional(),
  partlyRun: z.boolean().prefault(false),
})
const Found = z.object({
  probe: z.string(),
  key: z.string(),
  title: z.string(),
  count: z.number().int().prefault(1),
})
const Report = z.object({
  ref: z.string().prefault(''),
  scope: z.enum(['full', 'steady', 'daily']).prefault('full'),
  runs: z.array(Run).prefault([]),
  findings: z.array(Found).prefault([]),
  stale: z.array(z.unknown()).prefault([]),
  slop: z.array(z.unknown()).prefault([]),
})
const Entry = z.object({ key: z.string(), title: z.string().optional(), reason: z.string().optional() })
const Lifecycle = z.object({
  key: z.string(),
  issue: z.string(),
  action: z.enum(HYGIENE_ACTIONS),
  why: z.string(),
  at: z.string(),
})

const Fix = z.object({
  key: z.string(),
  outcome: z.enum(HYGIENE_FIX_OUTCOMES),
  detail: z.string(),
  output: z.array(z.string()).prefault([]),
  at: z.string(),
})

const PassRow = z.object({
  id: z.string(),
  repo: z.string(),
  at: z.date(),
  ref: z.string(),
  report: z.unknown(),
  judgment: z.unknown(),
  filed: z.unknown(),
  over_budget: z.unknown(),
  failed: z.unknown(),
  lifecycle: z.unknown().optional(),
  fixes: z.unknown().optional(),
})

export interface Pass {
  id: string
  repo: string
  at: Date
  ref: string
  report: z.infer<typeof Report>
  judgment: z.infer<typeof Judgment>
  filed: z.infer<typeof Entry>[]
  overBudget: z.infer<typeof Entry>[]
  failed: z.infer<typeof Entry>[]
  lifecycle: z.infer<typeof Lifecycle>[]
  fixes: z.infer<typeof Fix>[]
}

export const passOf = (raw: unknown): Pass => {
  const row = PassRow.parse(raw)
  const entries = (value: unknown) =>
    z
      .array(Entry)
      .prefault([])
      .parse(json(value) ?? [])
  return {
    id: row.id,
    repo: row.repo,
    at: row.at,
    ref: row.ref,
    report: Report.parse(json(row.report) ?? {}),
    judgment: Judgment.parse(json(row.judgment) ?? {}),
    filed: entries(row.filed),
    overBudget: entries(row.over_budget),
    failed: entries(row.failed),
    lifecycle: z
      .array(Lifecycle)
      .prefault([])
      .parse(json(row.lifecycle) ?? []),
    fixes: z
      .array(Fix)
      .prefault([])
      .parse(json(row.fixes) ?? []),
  }
}

/** The entries the document judgment filed, left out or had refused: findings that are not a probe's. */
const documentKeys = (pass: Pass): Set<string> =>
  new Set(
    [...pass.filed, ...pass.overBudget, ...pass.failed]
      .map((e) => e.key)
      .filter((key) => key.startsWith(DOCUMENT_PREFIX)),
  )

/** A pass's finding keys: the probes' and the document judgment's. */
const findingKeys = (pass: Pass): Set<string> =>
  new Set([...pass.report.findings.map((f) => f.key), ...documentKeys(pass)])

const findingCount = (pass: Pass): number => findingKeys(pass).size

/**
 * Whether a pass is one the checks stand on: a full pass that made a checkout. A daily or steady pass runs part of the
 * catalogue, and a pass with no checkout ran nothing, so neither changes what stands (`standingPasses` is the same in SQL).
 */
const stands = (pass: Pass): boolean => pass.report.scope === 'full' && pass.ref !== NO_REF

/**
 * A project's checks, the one definition the Projects table, the product page and the Checks tab read: what the newest full
 * pass found. A probe that could not run, whole (`failed`) or in part (`partlyRun`), is counted apart, never as a finding.
 */
export function checksOf(pass: Pass | undefined): ProjectChecks {
  return {
    lastPassAt: pass ? iso(pass.at) : null,
    outcome: pass?.judgment.outcome ?? null,
    findings: pass ? findingCount(pass) : 0,
    notRun: pass?.report.runs.filter((run) => run.outcome === 'failed' || run.partlyRun).length ?? 0,
  }
}

const passRow = (pass: Pass): HygienePassRow => ({
  id: pass.id,
  at: iso(pass.at),
  ref: pass.ref,
  judgment: { outcome: pass.judgment.outcome, reason: pass.judgment.reason },
  findings: findingCount(pass),
  filed: pass.filed.length,
})

/** How the pass handled a finding of its own, by what it recorded of the key. */
type FindingRowInput = HygieneFindingRow['issueState']

function statusOf(pass: Pass, key: string, issueState: FindingRowInput): Pick<HygieneFindingRow, 'status' | 'reason'> {
  if (pass.filed.some((e) => e.key === key)) return { status: 'filed', reason: null }
  const step = pass.lifecycle.find((e) => e.key === key && (e.action === 'reopened' || e.action === 'kept'))
  if (step) return { status: step.action === 'reopened' ? 'reopened' : 'kept', reason: step.why.split('\n')[0] ?? null }
  if (pass.overBudget.some((e) => e.key === key)) return { status: 'left_out', reason: null }
  const refused = pass.failed.find((e) => e.key === key)
  if (refused) return { status: 'refused', reason: refused.reason ?? null }
  return { status: issueState === 'open' ? 'tracked' : 'not_filed', reason: null }
}

/**
 * The findings that stand now: the newest full pass's, the probes' and then the document judgment's (`checksOf` counts the
 * same keys). Each carries its newest Issue and how that stands.
 */
function findingRows({
  pass,
  issues,
  since,
  standings,
}: {
  pass: Pass | undefined
  issues: ReadonlyMap<string, FindingIssue>
  since: ReadonlyMap<string, Date>
  standings: ReadonlyMap<string, Standing>
}): HygieneFindingRow[] {
  if (!pass) return []
  const issueOf = (key: string) => {
    const entry = issues.get(key)
    if (!entry) return { issue: null, issueState: null }
    return { issue: entry.issue, issueState: entry.state === 'closed' ? (entry.outcome ?? 'done') : 'open' } as const
  }
  return [...findingKeys(pass)].map((key) => {
    const probed = pass.report.findings.find((f) => f.key === key)
    const link = issueOf(key)
    return {
      probe: probed?.probe ?? 'document',
      key,
      title: probed?.title ?? [...pass.filed, ...pass.overBudget].find((e) => e.key === key)?.title ?? key,
      count: probed?.count ?? 1,
      ...statusOf(pass, key, link.issueState),
      ...link,
      issueStanding: link.issue ? (standings.get(link.issue) ?? null) : null,
      since: iso(since.get(key) ?? pass.at),
    }
  })
}

/** Where each open Issue of a project stands, by id. */
const standingsOf = (issues: readonly DigestIssue[]): Map<string, Standing> =>
  new Map(
    issues.flatMap((issue) => {
      const standing = standingOf({ state: issue.state, waitReason: issue.waitReason })
      return standing ? [[issue.id, standing] as const] : []
    }),
  )

/** A run's status on the tab: one that ended clean with a part that could not run did not run, as `checksOf` counts it. */
const probeStatus = (run: Pass['report']['runs'][number]): HygieneProbeRow['status'] =>
  run.outcome === 'clean' && run.partlyRun ? 'failed' : run.outcome

/**
 * Since when each finding of the newest pass has stood: the oldest pass of an unbroken run of passes back from the newest
 * that all raised its key (a pass that did not ends the run).
 */
export function findingSince(newest: Pass, earlier: readonly { at: Date; keys: Set<string> }[]): Map<string, Date> {
  const before = earlier.filter((pass) => pass.at < newest.at).sort((a, b) => b.at.getTime() - a.at.getTime())
  return new Map(
    [...findingKeys(newest)].map((key) => {
      let since = newest.at
      for (const pass of before) {
        if (!pass.keys.has(key)) break
        since = pass.at
      }
      return [key, since]
    }),
  )
}

/** The full passes of the project that made a checkout since `since`, as the keys each raised. */
async function fullPassKeys(sql: SQL, project: Project, since: Date): Promise<{ at: Date; keys: Set<string> }[]> {
  const rows: unknown[] = await sql`
    SELECT * FROM factory.hygiene_passes
    WHERE (repo = ${project.name} OR repo = ${project.repo} OR left(repo, length(${project.repo}::text) + 1) = ${project.repo}::text || '/')
      AND at >= ${since} AND ref <> ${NO_REF}`
  return rows
    .map(passOf)
    .filter(stands)
    .map((pass) => ({ at: pass.at, keys: findingKeys(pass) }))
}

/** The catalogue's rows for this project: each probe with its entry, what the project switched off, and its run in the newest full pass. */
function probeRows(project: Project, pass: Pass | undefined): HygieneProbeRow[] {
  const { hygiene } = project.stored
  const never = 'No full pass has run it yet'
  const runOf = (match: (run: Pass['report']['runs'][number]) => boolean) => {
    const run = pass?.report.runs.find(match)
    return pass && run ? { pass, run } : null
  }
  const entryOf = (name: string): HygieneCatalogueEntry => {
    const entry = catalogueEntry(name)
    if (!entry) throw new Error(`the catalogue has no entry ${name}`)
    return entry
  }
  const builtIn = BUILT_IN_PROBES.map((name): HygieneProbeRow => {
    const catalogue = entryOf(name)
    const base = { name, declared: false, target: null, catalogue, partlyRun: false } as const
    const skip = hygiene.skip.find((s) => s.probe === name)
    if (skip) return { ...base, status: 'skipped', detail: skip.reason, findings: 0, ranAt: null }
    if (name === 'check' && !hygiene.check) {
      return { ...base, status: 'skipped', detail: hygiene.reason ?? '', findings: 0, ranAt: null }
    }
    // `dependabot` has one run a repo of a home project: the row says the worst of them, each by its own words
    const runs = pass?.report.runs.filter((run) => run.probe === name) ?? []
    const last = pass && runs.length > 0 ? { pass } : null
    const worst = (['failed', 'found', 'clean', 'skipped'] as const).find((status) =>
      runs.some((run) => probeStatus(run) === status),
    )
    const said = runs.filter((run) => probeStatus(run) === worst)
    return {
      ...base,
      status: worst ?? 'never',
      partlyRun: runs.some((run) => run.partlyRun),
      detail: said.length > 0 ? said.map((run) => run.detail).join('; ') : never,
      findings: last ? last.pass.report.findings.filter((f) => f.probe === name).length : 0,
      ranAt: last ? iso(last.pass.at) : null,
    }
  })
  const declared = hygiene.probes.map((probe): HygieneProbeRow => {
    const last = runOf(
      (run) =>
        run.probe === 'probe' && (run.covers === `probe:${probe.name}` || run.detail.startsWith(`${probe.name}:`)),
    )
    return {
      name: probe.name,
      declared: true,
      target: probe.target,
      catalogue: entryOf('probe'),
      status: last ? probeStatus(last.run) : 'never',
      partlyRun: last?.run.partlyRun ?? false,
      detail: last?.run.detail ?? never,
      findings: last ? last.pass.report.findings.filter((f) => f.key === `probe:${probe.name}`).length : 0,
      ranAt: last ? iso(last.pass.at) : null,
    }
  })
  const judgment: HygieneProbeRow = {
    name: 'judgment',
    declared: false,
    target: null,
    catalogue: entryOf('judgment'),
    partlyRun: false,
    status: !pass
      ? 'never'
      : pass.judgment.outcome === 'failed'
        ? 'failed'
        : pass.judgment.outcome === 'skipped'
          ? 'skipped'
          : documentKeys(pass).size > 0
            ? 'found'
            : 'clean',
    detail: pass ? pass.judgment.reason || never : never,
    findings: pass ? documentKeys(pass).size : 0,
    ranAt: pass ? iso(pass.at) : null,
  }
  return [...builtIn, ...declared, judgment]
}

/** The newest passes of the project, newest first: the pass's repo is the project's name or its path. */
async function passesOf(sql: SQL, project: Project, limit: number): Promise<Pass[]> {
  const rows: unknown[] = await sql`
    SELECT * FROM factory.hygiene_passes
    WHERE repo = ${project.name} OR repo = ${project.repo} OR left(repo, length(${project.repo}::text) + 1) = ${project.repo}::text || '/'
    ORDER BY at DESC LIMIT ${limit}`
  return rows.map(passOf)
}

/** The newest full pass of the project that made a checkout, however many daily passes followed it. */
async function standingPassOf(sql: SQL, project: Project): Promise<Pass | undefined> {
  const rows: unknown[] = await sql`
    SELECT * FROM factory.hygiene_passes
    WHERE (repo = ${project.name} OR repo = ${project.repo} OR left(repo, length(${project.repo}::text) + 1) = ${project.repo}::text || '/')
      AND ref <> ${NO_REF}
      AND COALESCE((CASE WHEN jsonb_typeof(report) = 'string' THEN (report #>> '{}')::jsonb ELSE report END)->>'scope', 'full') = 'full'
    ORDER BY at DESC LIMIT 1`
  return rows.map(passOf).find(stands)
}

/** One project's hygiene: what the newest full pass found and each probe's run in it, and the last passes. Read-only SQL. */
export async function readProjectHygiene(
  sql: SQL,
  options: { now: Date; name: string; /** the read token: a work project is not found */ redact?: boolean },
): Promise<ProjectHygieneModel | null> {
  const projects = await loadProjects(sql)
  const project = projectOf(projects, options.name)
  if (!project || (options.redact && project.work)) return null
  const own = (await issuesOf(sql, projects, options.now)).get(project.name) ?? []
  const passes = await passesOf(sql, project, RECENT_PASSES)
  const standing = await standingPassOf(sql, project)
  const issues = new Map(
    (await loopReads(sql).findingIssues(project.name.includes('~') ? project.repo : project.name)).map((entry) => [
      entry.key,
      entry,
    ]),
  )
  return {
    at: iso(options.now),
    project: project.name,
    skipCheck: project.stored.hygiene.check ? null : (project.stored.hygiene.reason ?? ''),
    probes: probeRows(project, standing),
    checks: checksOf(standing),
    lastPass: standing ? passRow(standing) : null,
    documents: {
      stale: standing?.report.stale.length ?? 0,
      slop: standing?.report.slop.length ?? 0,
    },
    findings: findingRows({
      pass: standing,
      issues,
      since: standing
        ? findingSince(
            standing,
            await fullPassKeys(sql, project, new Date(options.now.getTime() - FINDING_LOOKBACK_MS)),
          )
        : new Map(),
      standings: standingsOf(own),
    }),
    lifecycle: passes
      .flatMap((pass) => pass.lifecycle)
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, LIFECYCLE_ROWS),
    fixes: passes
      .flatMap((pass) => pass.fixes)
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, FIX_ROWS),
    passes: passes.slice(0, PASSES).map(passRow),
  }
}

// -- the page ------------------------------------------------------------------------------------------------------------

const MonitorRow = z.object({
  source: z.string(),
  monitor: z.string(),
  last_event: z.string().nullable(),
  quiet: z.number().int(),
  last_quiet_at: z.date().nullable(),
})

type ShortFor = (id: string, title: string) => string

function shippedOf(issues: readonly DigestIssue[], now: Date, shortFor: ShortFor): ProjectPageModel['shipped'] {
  const days = [0, 0, 0, 0, 0, 0, 0]
  let before = 0
  const items: ProjectPageModel['shipped']['items'] = []
  const closed = issues.filter(shipped).sort((a, b) => b.at.getTime() - a.at.getTime())
  for (const issue of closed) {
    const age = Math.floor((now.getTime() - issue.at.getTime()) / DAY_MS)
    if (age < 0 || age >= 14) continue
    if (age >= 7) {
      before++
      continue
    }
    days[6 - age] = (days[6 - age] ?? 0) + 1
    if (items.length < SHIPPED_ITEMS) {
      items.push({
        id: issue.id,
        title: issue.title,
        short: shortFor(issue.id, issue.title),
        kind: issue.kind,
        outcome: issue.outcome ?? 'done',
        closedAt: iso(issue.at),
      })
    }
  }
  return { days, before, items }
}

const PlacesRow = z.object({ places: z.coerce.number(), stepped_at: z.date(), reason: z.string() })

async function placesRow(sql: SQL, project: Project): Promise<ProjectPageModel['places']> {
  const { ship, leads } = project.stored
  const rows: unknown[] = await sql`
    SELECT places, stepped_at, reason FROM factory.repo_places WHERE project = ${project.name}`
  const row = rows[0] === undefined ? null : PlacesRow.parse(rows[0])
  // a row stored before `leads` was filled in states none: no ceiling of its own
  const count = placesOf({ ship, leads: leads || DEFAULT_LEADS }, row ? { count: row.places } : undefined)
  if (count === null) return null
  return { count, at: row ? iso(row.stepped_at) : null, reason: row?.reason ?? `starts at ${PLACES_START}` }
}

/** One project's page: its setup, counts, what it shipped and its production facts; null when no project has the name. Read-only SQL. */
export async function readProjectPage(
  sql: SQL,
  options: {
    now: Date
    name: string
    queue?: QueueReasons
    /** the read token: a work project is not found, and no monitor names */ redact?: boolean
  },
): Promise<ProjectPageModel | null> {
  const { now } = options
  const projects = await loadProjects(sql)
  const project = projectOf(projects, options.name)
  if (!project || (options.redact && project.work)) return null
  const issues = (await issuesOf(sql, projects, now)).get(project.name) ?? []
  const own = (row: { repo: string }) => projectOf(projects, row.repo)?.name === project.name
  const incidents = (await readIncidents(sql, new Date(now.getTime() - DIGEST_WINDOW_MS))).filter(own)
  const regressions = (await readOpenRegressions(sql)).filter(own)
  const healed = (await readHealedRegressions(sql, new Date(now.getTime() - DIGEST_WINDOW_MS))).filter(own)
  const standings = standingsOf(issues)
  const monitors: unknown[] = options.redact
    ? []
    : await sql`
    SELECT source, monitor, last_event, quiet, last_quiet_at FROM factory.intake_door_routes
    WHERE repo = ${project.name} OR repo = ${project.repo} OR left(repo, length(${project.repo}::text) + 1) = ${project.repo}::text || '/'
    ORDER BY source, monitor`
  const counts: ProjectCounts = countsOf(issues, now, queueKindOf(options.queue))
  const given = await issueNames(sql, [
    ...issues.map((issue) => issue.id),
    ...[...incidents, ...regressions, ...healed].map((row) => row.issue_id),
  ])
  const shortFor: ShortFor = (id, title) => shortOf(given.get(id), title, project.name)
  return {
    at: iso(now),
    name: project.name,
    repo: project.repo,
    work: project.work,
    source: project.source,
    branch: project.branch,
    syncedAt: project.syncedAt ? iso(project.syncedAt) : null,
    projectError: project.error,
    ciAfterPush: ciAfterPush(project.stored),
    counts,
    queue: (await readProjectQueues(sql, now))(project.name),
    merge: await readMergeWindows(sql, { project: project.name, to: now, days: MERGE_DAYS }),
    places: await placesRow(sql, project),
    shipped: shippedOf(issues, now, shortFor),
    production: {
      watching: issues
        .filter((i) => i.state === 'watching')
        .sort((a, b) => a.at.getTime() - b.at.getTime())
        .map((i) => ({ id: i.id, title: i.title, short: shortFor(i.id, i.title), kind: i.kind, since: iso(i.at) })),
      incidents: incidents.map((row) => ({
        id: row.issue_id,
        title: row.title ?? row.issue_id,
        short: shortFor(row.issue_id, row.title ?? row.issue_id),
        kind: row.kind ?? 'incident',
        openedAt: iso(row.at),
        open: row.open,
        standing: standings.get(row.issue_id) ?? null,
      })),
      regressions: regressions.map((row) => ({
        id: row.issue_id,
        title: row.title ?? row.issue_id,
        short: shortFor(row.issue_id, row.title ?? row.issue_id),
        kind: row.kind ?? 'chore',
        at: iso(row.at),
        standing: standings.get(row.issue_id) ?? null,
      })),
      healed: healed.map((row) => ({
        id: row.issue_id,
        title: row.title ?? row.issue_id,
        short: shortFor(row.issue_id, row.title ?? row.issue_id),
        kind: row.kind ?? 'chore',
        at: iso(row.at),
        closedAt: iso(row.closed_at),
      })),
      monitors: monitors.map((raw) => {
        const row = MonitorRow.parse(raw)
        return {
          source: row.source,
          monitor: row.monitor,
          lastEvent: row.last_event,
          quiet: row.quiet,
          lastQuietAt: row.last_quiet_at ? iso(row.last_quiet_at) : null,
        }
      }),
    },
  }
}
