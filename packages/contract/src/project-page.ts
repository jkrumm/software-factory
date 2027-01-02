import * as z from 'zod'
import { HygieneCatalogueEntry } from './hygiene-catalogue.ts'
import { ProjectShipping } from './landing-figures.ts'
import { IssueRef } from './planning.ts'
import { SETTING_KINDS } from './project-form.ts'
import { REASON_COUNTS } from './reasons.ts'
import { Standing, WorkCounts } from './work-words.ts'

/**
 * The Console's project screens: every project in one list, one project's page, and one project's hygiene. Read models over
 * stored facts (`GET /v1/projects`, `/v1/projects/:name`, `/v1/projects/:name/hygiene`); the plan rows of the page come from
 * `GET /v1/projects/:name/plan`, the open Issues from `GET /v1/flow`.
 */

const at = z.string().describe('an ISO timestamp')

/** What a project has now and shipped: counted from the Issues. */
export const ProjectCounts = z
  .strictObject({
    /** closed done or healed in the last 7 days */
    done7d: z.number().int().min(0),
    /** the open Issues by the three counts with their reasons */
    work: WorkCounts,
  })
  .meta({ id: 'ProjectCounts' })
export type ProjectCounts = z.infer<typeof ProjectCounts>

export const HYGIENE_OUTCOMES = ['answered', 'failed', 'skipped'] as const

/**
 * A project's checks, the same on the Projects table, the product page and the Setup view: what the newest full hygiene pass
 * that made a checkout found. A daily or steady pass, or one with no checkout, changes none of it.
 */
export const ProjectChecks = z
  .strictObject({
    /** that pass; null: the project was never swept in full */
    lastPassAt: at.nullable(),
    /** its document judgment: only `answered` has judged the documents */
    outcome: z.enum(HYGIENE_OUTCOMES).nullable(),
    /** its findings: the probes' and the document judgment's */
    findings: z.number().int().min(0),
    /** its probes that could not run (no test slot, a tool missing, a failed command): not findings, not clean */
    notRun: z.number().int().min(0),
  })
  .meta({ id: 'ProjectChecks' })
export type ProjectChecks = z.infer<typeof ProjectChecks>

// -- the list ------------------------------------------------------------------------------------------------------------

/** A duration's median over the last 7 days and over the 7 before, with the samples behind each (`docs/language.md` Cycle, Queue wait). */
export const ProjectMedian = z
  .strictObject({
    /** null: no sample in the window */
    ms: z.number().min(0).nullable(),
    n: z.number().int().min(0),
    beforeMs: z.number().min(0).nullable(),
    beforeN: z.number().int().min(0),
  })
  .meta({ id: 'ProjectMedian' })
export type ProjectMedian = z.infer<typeof ProjectMedian>

/**
 * The queue state that applies to a project now (its own and the whole queue's, the more restrictive) and its priority,
 * the owner's: 0 when none. Under a state other than `run`, `setAt`, `setBy` and `reason` are those of the switch that
 * applies, `whole` when it is the whole queue's; `run` carries nulls.
 */
export const ProjectQueue = z.strictObject({
  state: z.enum(['run', 'drain']),
  prio: z.number().int(),
  whole: z.boolean(),
  setAt: at.nullable(),
  setBy: z.enum(['owner', 'orchestrator', 'owner:hermes']).nullable(),
  reason: z.string().nullable(),
  /** the end its setter gave a drain; null: none, and under `run` */
  until: at.nullable(),
})
export type ProjectQueue = z.infer<typeof ProjectQueue>

export const ProjectIndexRow = z
  .strictObject({
    name: z.string(),
    /** a work repo: no committed `project.yaml` of its own (none, or only a host-local one), or one that says `work: true` */
    work: z.boolean(),
    /** `file`: the project has its own `project.yaml`; `local`: only a host-local project file; `defaults`: it has none */
    source: z.enum(['file', 'local', 'defaults']),
    branch: z.string().nullable(),
    /** the Herdr group the project's space is filed under (`Infra`, `Tooling`, …), from the groups file; `Other` when none lists it */
    group: z.string(),
    counts: ProjectCounts,
    /** the checks, and since when the longest-standing finding has stood: the oldest of an unbroken run of full passes back from the newest (within 30 days) that raised it; null: none */
    hygiene: ProjectChecks.extend({ oldestFindingAt: at.nullable() }).meta({ id: 'ProjectIndexHygiene' }),
    /** the newest ship ever */
    shipped: z.strictObject({ lastAt: at.nullable() }),
    /** filed to closed, over the Issues closed done or healed in the window */
    cycle: ProjectMedian,
    /** filed or reopened (no earlier than a filed date) to admitted, over the admissions in the window */
    queueWait: ProjectMedian,
    production: z.strictObject({
      /** incidents whose Issue is open, and when the oldest of them opened */
      incidents: z.number().int().min(0),
      incidentAt: at.nullable(),
      /** the oldest first regression among the Issues still open: a regression healed and closed is history, not a status */
      regressionAt: at.nullable(),
      /** where the fix furthest off stands, over every open regression (not started before in work before checking); null with none */
      regressionFix: z.enum(REASON_COUNTS).nullable(),
    }),
    /** the plan's rows, and those whose Issue closed (`factory project show`'s `done`); 0 of 0 with no plan */
    plan: z.strictObject({ done: z.number().int().min(0), total: z.number().int().min(0) }),
    /** leads running in the project now (Issues `working`), and its own `leads:` cap; null: it states none */
    leads: z.strictObject({ running: z.number().int().min(0), cap: z.number().int().nullable() }),
    queue: ProjectQueue,
    /** always null: no digest is made. An open Console page still parses the field; the next change to this schema drops it */
    digest: z
      .strictObject({
        at,
        headline: z.string(),
        shipped: z.array(z.string()),
        next: z.array(z.string()),
        risks: z.array(z.string()),
      })
      .nullable(),
  })
  .meta({ id: 'ProjectIndexRow' })
export type ProjectIndexRow = z.infer<typeof ProjectIndexRow>

export const ProjectIndexModel = z
  .strictObject({
    at,
    /** the groups in the owner's order (the Herdr groups file), the fallback last; every row's `group` is one of them */
    groups: z.array(z.string()),
    projects: z.array(ProjectIndexRow),
  })
  .meta({ id: 'ProjectIndexModel' })
export type ProjectIndexModel = z.infer<typeof ProjectIndexModel>

// -- the page ------------------------------------------------------------------------------------------------------------

const PageIssue = z.strictObject({ id: IssueRef, title: z.string(), short: z.string(), kind: z.string() })

/** A monitor whose alerts the door files in this project (Uptime Kuma, ClickStack), with the last thing it said. */
export const ProjectMonitor = z
  .strictObject({
    source: z.string(),
    monitor: z.string(),
    /** the last event the door heard of it; null: none yet */
    lastEvent: z.string().nullable(),
    /** alerts the door took in and filed nothing for */
    quiet: z.number().int().min(0),
    lastQuietAt: at.nullable(),
  })
  .meta({ id: 'ProjectMonitor' })
export type ProjectMonitor = z.infer<typeof ProjectMonitor>

/**
 * What a project's merge windows measured: its pull requests land one at a time through `factory merge-lock`, so a lead's wait
 * for the window is what shows that the repo is full.
 */
export const ProjectMerge = z
  .strictObject({
    /** the days read, ending at the page's `at` */
    days: z.number().int().min(1),
    /** merge-lock calls that got the window, and of those the ones whose command exited 0 */
    windows: z.number().int().min(0),
    merges: z.number().int().min(0),
    /** over every held window, merged or not; throughput's `mergeLock.holdMedianMinutes` takes the merged ones only */
    holdMedianMinutes: z.number().min(0),
    waitMedianMinutes: z.number().min(0),
    waitP90Minutes: z.number().min(0),
  })
  .meta({ id: 'ProjectMerge' })
export type ProjectMerge = z.infer<typeof ProjectMerge>

/** The places of a project (by pull request, or by push while its merge windows are slow): how many of its leads work at once, following its merge window. */
export const ProjectPlaces = z
  .strictObject({
    /** what admission takes: the smaller of `leads:` and the stored count */
    count: z.number().int().min(1),
    /** when the last step was taken, and why; `at` is null before the first hourly judgment */
    at: at.nullable(),
    reason: z.string(),
  })
  .meta({ id: 'ProjectPlaces' })
export type ProjectPlaces = z.infer<typeof ProjectPlaces>

export const ProjectPageModel = z
  .strictObject({
    at,
    /** the project's name; a request by the repo's path or a worktree below it is answered with this */
    name: z.string(),
    /** the repo text Issues of the project carry (its path): Flow's cards name a project by it when its name was taken */
    repo: z.string(),
    work: z.boolean(),
    source: z.enum(['file', 'local', 'defaults']),
    branch: z.string().nullable(),
    syncedAt: at.nullable(),
    /** the `project.yaml` now on the default branch does not parse; the setup is the last valid one */
    projectError: z.string().nullable(),
    /** `checks.ci` with no `via: pr` ship rule: CI runs after the push and gates nothing */
    ciAfterPush: z.boolean(),
    counts: ProjectCounts,
    queue: ProjectQueue,
    /** the last 7 days of the merge window; null: no window was held */
    merge: ProjectMerge.nullable(),
    /** null: the project ships by push, its merge windows are not slow, and it has no count */
    places: ProjectPlaces.nullable(),
    shipped: z.strictObject({
      /** Issues closed done or healed per day, oldest first, the last day ending at `at` */
      days: z.array(z.number().int().min(0)).length(7),
      /** the same count over the 7 days before */
      before: z.number().int().min(0),
      /** the newest 100 of the last 7 days */
      items: z.array(PageIssue.extend({ outcome: z.string(), closedAt: at })),
    }),
    production: z.strictObject({
      /** shipped and held for their Watch */
      watching: z.array(PageIssue.extend({ since: at })),
      /** every open incident however old, and the closed ones opened in the last 7 days; `standing`: where an open one stands */
      incidents: z.array(PageIssue.extend({ openedAt: at, open: z.boolean(), standing: Standing.nullable() })),
      /** the Issues that regressed and are not closed, each dated by its first regression, with where it stands now */
      regressions: z.array(PageIssue.extend({ at, standing: Standing.nullable() })),
      /** the regressed Issues closed in the last 7 days, newest first */
      healed: z.array(PageIssue.extend({ at, closedAt: at })),
      /** empty for the read token */
      monitors: z.array(ProjectMonitor),
    }),
  })
  .meta({ id: 'ProjectPageModel' })
export type ProjectPageModel = z.infer<typeof ProjectPageModel>

// -- hygiene -------------------------------------------------------------------------------------------------------------

export const PROBE_STATUSES = ['clean', 'found', 'skipped', 'failed', 'never'] as const

/** One probe of the project: a built-in one, or one the project declares; `never` is a probe no pass has run yet. */
export const HygieneProbeRow = z
  .strictObject({
    /** a built-in probe's name, or the project's own name for a declared one */
    name: z.string(),
    declared: z.boolean(),
    /** a declared probe's `make` target */
    target: z.string().nullable(),
    status: z.enum(PROBE_STATUSES),
    /** what its run in the newest full pass said: what ran and how long, or why it was skipped or failed; the project's reason for a probe it opted out of */
    detail: z.string(),
    /** part of its run could not run, whatever its status says of the rest */
    partlyRun: z.boolean(),
    /** findings of the newest full pass this probe raised */
    findings: z.number().int().min(0),
    /** when that full pass ran it; null when it did not */
    ranAt: at.nullable(),
    /** the catalogue's entry for it (`HYGIENE_CATALOGUE`): what it checks, whether it is on, its cost and cadence, how to silence it */
    catalogue: HygieneCatalogueEntry,
  })
  .meta({ id: 'HygieneProbeRow' })
export type HygieneProbeRow = z.infer<typeof HygieneProbeRow>

/**
 * How the newest pass handled a finding: `filed` an Issue was filed; `tracked` an Issue of its key is open already, so none was;
 * `reopened` its Issue closed done and was opened again; `kept` it is red again after reopens and left for the weekly round; `left_out`
 * the pass's cap or a muted finder kept it out; `refused` intake refused it; `not_filed` none of these.
 */
export const HYGIENE_FINDING_STATUSES = [
  'filed',
  'tracked',
  'reopened',
  'kept',
  'left_out',
  'refused',
  'not_filed',
] as const

/** How the Issue a finding filed stands: open, or how it closed; null when the finding has no Issue (left out, refused, not filed). */
export const HYGIENE_ISSUE_STATES = ['open', 'done', 'healed', 'dropped', 'cancelled'] as const

export const HygieneFindingRow = z
  .strictObject({
    /** the probe, or `document` for what the document judgment found */
    probe: z.string(),
    key: z.string(),
    title: z.string(),
    /** how many items it groups (broken links in a file) */
    count: z.number().int().min(0),
    /** how the newest full pass handled it (`HYGIENE_FINDING_STATUSES`); `reason` says why for `refused`, `reopened` and `kept` */
    status: z.enum(HYGIENE_FINDING_STATUSES),
    reason: z.string().nullable(),
    /** the newest Issue this finding's key filed (`loop_findings`), and how it stands; null with none */
    issue: z.string().nullable(),
    issueState: z.enum(HYGIENE_ISSUE_STATES).nullable(),
    /** where an open Issue of the finding stands; null with no Issue or a closed one */
    issueStanding: Standing.nullable(),
    /** since when it has stood: the oldest of an unbroken run of full passes back from the newest (within 30 days) that raised it */
    since: at,
  })
  .meta({ id: 'HygieneFindingRow' })
export type HygieneFindingRow = z.infer<typeof HygieneFindingRow>

/**
 * What a pass did to a finding already filed (`hygiene_passes.lifecycle`): `healed` closed its open Issue because the probe is
 * green again; `noted` told the lead who is on it that the probe is green; `reopened` opened its Issue closed done again because
 * the probe is still red; `kept` left a still-red finding with a closed Issue alone, with why.
 */
export const HYGIENE_ACTIONS = ['healed', 'noted', 'reopened', 'kept'] as const

export const HygieneLifecycleRow = z
  .strictObject({
    key: z.string(),
    issue: z.string(),
    action: z.enum(HYGIENE_ACTIONS),
    why: z.string(),
    at,
  })
  .meta({ id: 'HygieneLifecycleRow' })
export type HygieneLifecycleRow = z.infer<typeof HygieneLifecycleRow>

/** What a scripted fix did (`hygiene_passes.fixes`): ran to its end, did not, does not apply here, or could not start now and is asked again next pass. */
export const HYGIENE_FIX_OUTCOMES = ['fixed', 'failed', 'skipped', 'deferred'] as const

export const HygieneFixRow = z
  .strictObject({
    key: z.string(),
    outcome: z.enum(HYGIENE_FIX_OUTCOMES),
    detail: z.string(),
    /** the tail of the script's output when it failed */
    output: z.array(z.string()),
    at,
  })
  .meta({ id: 'HygieneFixRow' })
export type HygieneFixRow = z.infer<typeof HygieneFixRow>

export const HygienePassRow = z
  .strictObject({
    id: z.string(),
    at,
    /** the commit swept (full sha); empty when no checkout could be made */
    ref: z.string(),
    judgment: z.strictObject({ outcome: z.enum(HYGIENE_OUTCOMES), reason: z.string() }),
    findings: z.number().int().min(0),
    filed: z.number().int().min(0),
  })
  .meta({ id: 'HygienePassRow' })
export type HygienePassRow = z.infer<typeof HygienePassRow>

export const ProjectHygieneModel = z
  .strictObject({
    at,
    project: z.string(),
    /** the project's own words for why `make check` is not run as a probe; null: it is run */
    skipCheck: z.string().nullable(),
    probes: z.array(HygieneProbeRow),
    checks: ProjectChecks,
    /** the newest full pass that made a checkout; null: none yet */
    lastPass: HygienePassRow.nullable(),
    /** how many living documents that pass found stale, and edited lately */
    documents: z.strictObject({ stale: z.number().int().min(0), slop: z.number().int().min(0) }),
    findings: z.array(HygieneFindingRow),
    /** what the recent passes did to findings already filed (healed, noted, reopened, kept), newest first, at most 20 */
    lifecycle: z.array(HygieneLifecycleRow),
    /** the scripted fixes of the recent passes, newest first, at most 20: what each did before anything was filed */
    fixes: z.array(HygieneFixRow),
    /** the newest five passes, newest first */
    passes: z.array(HygienePassRow),
  })
  .meta({ id: 'ProjectHygieneModel' })
export type ProjectHygieneModel = z.infer<typeof ProjectHygieneModel>

// -- setup ---------------------------------------------------------------------------------------------------------------

/** One key of `project.yaml`: where it sits, what the schema says it means, and the value in force. */
export const ProjectSetupField = z
  .strictObject({
    /** the key's path in the file (`deploy.hold`) */
    path: z.string(),
    /** the schema's description of the key; empty when it has none */
    description: z.string(),
    /** the value in force: a scalar as text, a list or a map as YAML */
    value: z.string(),
    /** the value is the schema's default (the file does not set it, or sets what the default is) */
    isDefault: z.boolean(),
    /** how the key is edited (`project-form.ts`) */
    kind: z.enum(SETTING_KINDS),
    choices: z.array(z.strictObject({ value: z.string(), label: z.string() })),
    /** of a number; null: it has none */
    unit: z.string().nullable(),
    /** at most four words; the key's own name where the schema has none */
    label: z.string(),
    group: z.string(),
  })
  .meta({ id: 'ProjectSetupField' })
export type ProjectSetupField = z.infer<typeof ProjectSetupField>

/** `GET /v1/projects/:name/setup`: the `project.yaml` in force as a form with the schema's descriptions, and as YAML. */
export const ProjectSetupModel = z
  .strictObject({
    at,
    project: z.string(),
    source: z.enum(['file', 'local', 'defaults']),
    /** the `project.yaml` now on the default branch does not parse; the fields are the last valid one's */
    projectError: z.string().nullable(),
    /** the settings in the schema's order; a set key with keys of its own is its children only (`deploy.hold`), a map both */
    fields: z.array(ProjectSetupField),
    /** the file in force with its defaults filled in, as YAML */
    yaml: z.string(),
    /** how the project tests and releases, and why; null: a work repo */
    shipping: ProjectShipping.nullable(),
  })
  .meta({ id: 'ProjectSetupModel' })
export type ProjectSetupModel = z.infer<typeof ProjectSetupModel>
