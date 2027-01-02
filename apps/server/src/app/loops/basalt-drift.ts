import {
  aboutBasalt,
  dayOf,
  diffOf,
  type DriftParts,
  type DriftRecord,
  driftDue,
  driftIssue,
  driftSummary,
  hashOf,
  LIBRARIES,
  MAINTAINER,
  normalized,
  type Waivers,
  type LibraryState,
} from '../../domains/basalt/drift.ts'
import { BUMP_FINDER, BUMP_SEAT, libraryProject } from '../../domains/basalt/bumps.ts'
import type { BumpSources, DriftSources, DriftStore } from '../../domains/basalt/ports.ts'
import { type PlanPhase, releaseDue, type ReleaseSheet } from '../../domains/basalt/release-due.ts'
import {
  EMPTY_RUN,
  newGapsOf,
  type PageTrialConfig,
  TRIAL_REPO,
  type TrialSheet,
  trialSheet,
  trialsOver,
  trialWeek,
  type ClosedTrial,
} from '../../domains/basalt/trial.ts'
import type { IssueReads, PlanningStore } from '../../domains/planning/ports.ts'
import { repoTextOf } from '../../domains/planning/sync.ts'
import { openReferrals } from '../../domains/team/record.ts'
import type { TeamStore } from '../../domains/team/ports.ts'
import { togetherReads } from '../plan-together.ts'
import { queueWake } from '../team-wakes.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { amendIssue } from '../issue-amend.ts'
import { fileNewIssue, type NewIssueDeps } from '../issue-new.ts'
import { basaltBumpPass, type BumpDeps, type BumpPass } from './basalt-bumps.ts'
import type { LoopReads, LoopStore } from './stores.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { PlanInRepo } from '../../kernel/plan-together.ts'
import type { Clock } from '../../kernel/clock.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import type { IssueFiler, OpenBasaltIssue } from '../../read/basalt-issues.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

/** A project of the factory: its name, the repo text intake files on, and whether it is a work repo (no `project.yaml` of its own, or `work: true`). */
export interface DriftProject {
  name: string
  repo: string
  work: boolean
  /** the product is paused: it gets no bump of its own */
  paused?: boolean
}

export interface BasaltDriftDeps {
  clock: Clock
  sources: DriftSources
  projects(): Promise<DriftProject[]>
  /** the open Issues of these projects */
  issues(projects: readonly string[]): Promise<OpenBasaltIssue[]>
  /** the words of the open plan rows of these projects */
  rows(projects: readonly string[]): Promise<{ project: string; text: string }[]>
  /** the keys of the open referrals to the Basalt Maintainer */
  handoffs(now: Date): Promise<string[]>
  latest(): Promise<Result<DriftRecord | null, PortError>>
  record(run: DriftRecord): Promise<Result<void, PortError>>
  bumps: BumpDeps
  /** files the release Issue a waiting change is due for; `filed` false: its key was filed before */
  fileRelease(input: ReleaseSheet & { repo: string }): Promise<Result<{ issue: string; filed: boolean }, PortError>>
  pageTrial: PageTrialDeps
  /** the plans released together that build this project; absent: none */
  together?: (project: string) => Promise<Result<PlanInRepo[], PortError>>
}

export interface PageTrialDeps {
  config(): Promise<PageTrialConfig>
  /** the newest closed trials with what each Report found */
  closed(): Promise<Result<ClosedTrial[], PortError>>
  /** `filed` false: the week's key was filed before */
  file(
    input: TrialSheet & { repo: string },
    seat: PageTrialConfig['seat'],
  ): Promise<Result<{ issue: string; filed: boolean }, PortError>>
}

/** The loop's stores: the project list, the Issues, the team record and its own table, each read in a transaction of its own. */
export interface BasaltDriftWiring {
  uow: UnitOfWork<{
    planning: PlanningStore
    /** where a plan released together stands */
    reads: IssueReads
    basalt: DriftStore
    basaltIssues: (projects: readonly string[]) => Promise<OpenBasaltIssue[]>
    basaltRows: (projects: readonly string[]) => Promise<{ project: string; text: string }[]>
    basaltUiBumps: () => Promise<Record<string, Date>>
    basaltFilers: (numbers: readonly number[]) => Promise<IssueFiler[]>
    basaltTrials: (limit: number) => Promise<{ week: number; blob: string | null }[]>
    team: TeamStore
    loops: LoopStore
    loopReads: LoopReads
  }>
  clock: Clock
  /** `config/team.json`: shifts a member may begin in a host-local day */
  wakesPerDay: number
  sources: DriftSources & BumpSources
  /** the filing path of a bump Issue and of its amend: the same one the owner's verbs take */
  filing: NewIssueDeps
  /** `config/page-trial.json`, read by each pass that may file a page trial */
  trialConfig(): Promise<PageTrialConfig>
}

/** One filing of the job, on the path the owner's own verbs take. */
async function fileOwn(
  filing: NewIssueDeps,
  seat: Record<string, unknown>,
  { repo, key, title, facts }: { repo: string; key: string; title: string; facts: Record<string, string> },
): Promise<Result<{ issue: string; filed: boolean; open: boolean }, PortError>> {
  const filed = await fileNewIssue(filing, {
    repo,
    title,
    facts,
    key,
    seat,
    source: 'request',
    after: [],
    actor: 'factory',
  })
  if (!filed.ok) return err(portError('refused', JSON.stringify(filed.error).slice(0, 300)))
  const { issue } = filed.value
  return ok({ issue: issue.id, filed: filed.value.filed, open: issue.state !== 'closed' })
}

/** A release is one command, but a failed step of it takes a diagnosis. */
const RELEASE_SEAT = { tier: 'sonnet', effort: 'high' } as const

/** The bump pass's deps: the finder's ledger, and the filing and amend paths the owner's own verbs take. */
export const bumpDepsOf = ({
  uow,
  clock,
  sources,
  filing,
}: Omit<BasaltDriftWiring, 'wakesPerDay' | 'trialConfig'>): BumpDeps => ({
  clock,
  sources,
  filed: () => uow.run(async ({ loopReads }) => ok((await loopReads.classIssues('basalt'))[BUMP_FINDER] ?? [])),
  uiBumped: () => uow.run(async ({ basaltUiBumps }) => ok(await basaltUiBumps())),
  filers: (numbers) => uow.run(async ({ basaltFilers }) => ok(await basaltFilers(numbers))),
  file: (input) => fileOwn(filing, { ...BUMP_SEAT }, input),
  amend: async ({ issue, facts, reason, call }) => {
    const amended = await amendIssue(filing, { issueId: issue as IssueId, facts, reason, call, actor: 'factory' })
    if (!amended.ok) return err(portError('refused', JSON.stringify(amended.error).slice(0, 300)))
    // the machine refuses an amend of an Issue closed meanwhile and still answers ok: the target is not asked then
    const { result, detail } = amended.value.event
    return result === 'refused' ? err(portError('refused', detail ?? 'the Issue refused the amend')) : ok(undefined)
  },
  record: ({ issue, project, keys }) =>
    uow.run(async ({ loops }) => {
      for (const key of keys) {
        await loops.recordFinding({
          issue,
          loop: 'basalt',
          repo: project,
          class: BUMP_FINDER,
          key,
          signal: null,
          filedAt: clock.now(),
          figure: null,
        })
      }
      return ok(undefined)
    }),
})

const read = async <T>(what: string, result: Promise<Result<T, PortError>>): Promise<T> => {
  const out = await result
  if (!out.ok) throw new Error(`${what} not read: ${out.error.kind}`)
  return out.value
}

/** The page trial's deps: the tracked config, the closed trials and their Reports, the owner's filing path. */
const pageTrialDepsOf = ({
  uow,
  filing,
  trialConfig,
}: Pick<BasaltDriftWiring, 'uow' | 'filing' | 'trialConfig'>): PageTrialDeps => ({
  config: () => trialConfig(),
  closed: async () => {
    const trials = await uow.run(async ({ basaltTrials }) => ok(await basaltTrials(EMPTY_RUN)))
    if (!trials.ok) return trials
    const closed: ClosedTrial[] = []
    for (const { week, blob } of trials.value) {
      if (blob === null) {
        closed.push({ week, newGaps: null })
        continue
      }
      const content = await filing.blobs.get(blob)
      if (!content.ok) return content
      closed.push({ week, newGaps: newGapsOf(content.value) })
    }
    return ok(closed)
  },
  file: (input, seat) => fileOwn(filing, { ...seat }, input),
})

/** The passes' deps over the unit of work (exported for the scenario that replays a release through them). A work repo (no `project.yaml` of its own, or `work: true`) is marked so the pass never reads it. */
export const driftDepsOf = (wiring: BasaltDriftWiring): BasaltDriftDeps => {
  const { uow, clock, sources, wakesPerDay } = wiring
  return {
    clock,
    sources,
    bumps: bumpDepsOf(wiring),
    pageTrial: pageTrialDepsOf(wiring),
    fileRelease: (input) => fileOwn(wiring.filing, { ...RELEASE_SEAT }, input),
    // a paused product stays in the read (a paused library still publishes to the others) and gets no bump of its own
    together: (project) => togetherReads(uow).inRepo(project),
    projects: async () => {
      const { projects, paused } = await read(
        'projects',
        uow.run(async ({ planning, loopReads }) =>
          ok({ projects: await planning.projects(), paused: new Set(await loopReads.pausedRepos()) }),
        ),
      )
      return projects.map((p) => ({
        name: p.name,
        repo: repoTextOf(p),
        work: p.source !== 'file' || p.project.work,
        paused: paused.has(p.name),
      }))
    },
    issues: (names) =>
      read(
        'issues',
        uow.run(async ({ basaltIssues }) => ok(await basaltIssues(names))),
      ),
    rows: (names) =>
      read(
        'plan rows',
        uow.run(async ({ basaltRows }) => ok(await basaltRows(names))),
      ),
    handoffs: async (now) =>
      openReferrals(
        await read(
          'team record',
          uow.run(async ({ team }) => ok(await team.events())),
        ),
        now,
        MAINTAINER,
      ).map((referral) => referral.key),
    latest: () => uow.run(async ({ basalt }) => ok(await basalt.latest())),
    // the run and its wakes in one transaction: a shift takes every reason of the run, and none is lost between the two.
    // The stored hash means no later run says them again, so a parked Maintainer keeps them
    record: (run) =>
      uow.run(async ({ basalt, team }) => {
        await basalt.record(run)
        for (const [n, reason] of run.diff.reasons.entries()) {
          await queueWake(team, {
            member: MAINTAINER,
            wake: `drift:${run.at.getTime()}:${n}`,
            reason: reason.line,
            now: run.at,
            cap: wakesPerDay,
            ownerTyping: false,
            keptWhileParked: true,
          })
        }
        return ok(undefined)
      }),
  }
}

export interface DriftPass {
  changed: boolean
  first: boolean
  changes: number
  reasons: number
  /** a source that could not be read: its last stored value stood in */
  problems: string[]
  bumps: BumpPass
  /** the page trial this pass filed */
  trial: string | null
}

/** At most this many repos are read at once. */
const READ_AT_ONCE = 4

async function inBatches<T, R>(items: readonly T[], each: (item: T) => Promise<R>): Promise<R[]> {
  const done: R[] = []
  for (let i = 0; i < items.length; i += READ_AT_ONCE) {
    done.push(...(await Promise.all(items.slice(i, i + READ_AT_ONCE).map(each))))
  }
  return done
}

const reason = (what: string, error: PortError): string => `${what}: ${error.kind}: ${error.detail}`.slice(0, 300)

/**
 * Files this week's page trial into basalt-ui, under `page-trial:<week>`, so a replay files nothing. Nothing before
 * `from`, and nothing once the newest closed trials found no new gap (`trialsOver`).
 */
async function pageTrialPass(
  deps: PageTrialDeps,
  projects: readonly DriftProject[],
  now: Date,
): Promise<{ filed: string | null; problems: string[] }> {
  const nothing = { filed: null, problems: [] }
  const library = projects.find((p) => p.name === TRIAL_REPO && !p.paused)
  if (!library) return nothing
  const config = await deps.config()
  const week = trialWeek(config, now)
  if (week === null) return nothing
  const sheet = trialSheet(config, week)
  if (!sheet) return nothing
  const closed = await deps.closed()
  if (!closed.ok) return { filed: null, problems: [reason('closed page trials', closed.error)] }
  if (trialsOver(closed.value)) return nothing
  const filed = await deps.file({ ...sheet, repo: library.repo }, config.seat)
  if (!filed.ok) return { filed: null, problems: [reason(sheet.title, filed.error)] }
  return { filed: filed.value.filed ? filed.value.issue : null, problems: [] }
}

/**
 * One read of the whole picture and its comparison with the newest stored run (`diffOf`). An unchanged hash writes nothing;
 * a changed one stores the hash, the parts and the diff, and its wake reasons enter the Basalt Maintainer's wake queue. A source that cannot be read keeps the value of the last run, so a failed day neither moves the hash nor
 * moves it back the day after. Only projects that are not work repos are read. The bump Issues are asked every pass, changed
 * hash or not (`basalt-bumps.ts`): what was asked before is in their ledger, not in the hash.
 */
export async function basaltDriftPass(deps: BasaltDriftDeps): Promise<Result<DriftPass, PortError>> {
  const now = deps.clock.now()
  const projects = (await deps.projects()).filter((p) => !p.work)
  const stored = await deps.latest()
  if (!stored.ok) return stored
  const prev = stored.value?.parts ?? null
  const problems: string[] = []

  const npm: Record<string, string> = {}
  for (const lib of LIBRARIES) {
    const newest = await deps.sources.newest(lib)
    const version = newest.ok ? newest.value : prev?.npm[lib]
    if (!newest.ok) problems.push(reason(`npm ${lib}`, newest.error))
    if (version) npm[lib] = version
  }

  const pins: DriftParts['pins'] = {}
  const basaltHead: DriftParts['basaltHead'] = {}
  const waivers: Record<string, Waivers> = {}
  await inBatches(projects, async (project) => {
    const read = await deps.sources.consumer(project.repo)
    if (!read.ok) {
      problems.push(reason(project.name, read.error))
      const kept = prev?.pins[project.name]
      if (kept) {
        pins[project.name] = kept
        basaltHead[project.name] = prev?.basaltHead[project.name] ?? null
        const keptWaivers = prev?.waivers[project.name]
        if (keptWaivers) waivers[project.name] = keptWaivers
      }
      return
    }
    if (Object.keys(read.value.pins).length === 0) return
    pins[project.name] = read.value.pins
    basaltHead[project.name] = read.value.basaltHead
    waivers[project.name] = read.value.waivers
  })

  const libraries: Record<string, LibraryState> = {}
  // a library is read from the project that publishes it: basalt-config has no project of its own
  const published = LIBRARIES.flatMap((library) => {
    const project = projects.find((p) => p.name === libraryProject(library))
    return project ? [{ library, project }] : []
  })
  await inBatches(published, async ({ library, project }) => {
    const read = await deps.sources.library(project.repo, library)
    const state = read.ok ? read.value : prev?.libraries[library]
    if (!read.ok) problems.push(reason(`library ${library}`, read.error))
    if (state) libraries[library] = state
  })

  const libraryNames = new Set(published.map(({ project }) => project.name))
  const consumers = new Set(Object.keys(pins))
  const open = await deps.issues([...new Set([...libraryNames, ...consumers])])
  const issues = open.flatMap((issue) => {
    if (libraryNames.has(issue.project)) return [driftIssue(issue, now, false)]
    return aboutBasalt(issue.title) ? [driftIssue(issue, now, true)] : []
  })

  const parts = normalized({ npm, pins, basaltHead, waivers, libraries, issues, handoffs: await deps.handoffs(now) })
  const hash = hashOf(parts)
  const rows = await deps.rows([...consumers])
  const bumps = await basaltBumpPass(deps.bumps, { projects, parts, open, rows })
  problems.push(...bumps.problems)
  const trial = await pageTrialPass(deps.pageTrial, projects, now)
  problems.push(...trial.problems)
  if (stored.value?.hash === hash) {
    return ok({ changed: false, first: false, changes: 0, reasons: 0, problems, bumps, trial: trial.filed })
  }
  const diff = diffOf(prev, parts)
  const recorded = await deps.record({ at: now, hash, parts, diff })
  if (!recorded.ok) return recorded
  return ok({
    changed: true,
    first: diff.first,
    changes: diff.changes.length,
    reasons: diff.reasons.length,
    problems,
    bumps,
    trial: trial.filed,
  })
}

export interface ReleasePass {
  /** the release Issue this pass filed */
  filed: string | null
  problems: string[]
}

/** Where the plans released together stand for a release: one whose changes here are all closed has nothing left to send. */
function planPhase(plans: readonly PlanInRepo[]): PlanPhase | null {
  if (plans.some((plan) => (plan.left > 0 && plan.left < plan.rows) || plan.untested > 0)) return 'lands'
  const landed = plans.flatMap((plan) => (plan.left === 0 ? [...plan.landed.values()] : []))
  return landed.length > 0 ? { landedAt: new Date(Math.max(...landed.map((at) => at.getTime()))) } : null
}

/**
 * Every tick, without a drift read: one read of basalt-ui, and a release Issue when an asked change has waited 5 hours or
 * any pending change 24 (`release-due.ts`).
 */
export async function releaseDuePass(deps: BasaltDriftDeps): Promise<ReleasePass> {
  const nothing: ReleasePass = { filed: null, problems: [] }
  const library = (await deps.projects()).find((p) => p.name === 'basalt-ui' && !p.work)
  if (!library) return nothing
  const pending = await deps.sources.asked(library.repo)
  if (!pending.ok) return { filed: null, problems: [reason('asked changes of basalt-ui', pending.error)] }
  if (pending.value.fragments.length === 0) return nothing
  const open = await deps.issues([library.name])
  const plans = deps.together ? await deps.together(library.name) : ok([])
  if (!plans.ok) return { filed: null, problems: [reason('plans of basalt-ui', plans.error)] }
  const due = releaseDue(
    pending.value,
    open.map((issue) => issue.title),
    deps.clock.now(),
    planPhase(plans.value),
  )
  if (!due) return nothing
  const filed = await deps.fileRelease({ ...due, repo: library.repo })
  if (!filed.ok) return { filed: null, problems: [reason('release Issue of basalt-ui', filed.error)] }
  return { filed: filed.value.filed ? filed.value.issue : null, problems: [] }
}

/** The Basalt Maintainer's drift loop: an hourly tick that acts once a day, from 07:00 host time (the page window's rule). */
export const BASALT_DRIFT_LOOP = declareLoop({
  name: 'basalt-drift',
  fixedMs: 3_600_000,
  // a fetch and a few reads per repo, in batches of four
  hangMs: 30 * 60_000,
})

/**
 * Every tick: the release a waiting change is due for (`releaseDuePass`). Once a day after 07:00 host time, without a model: the npm versions, the consumers' pins, their basalt changes, the
 * libraries' unreleased work and Issues folded into one hash; a changed hash is stored with its diff, and a consumer behind
 * within its major gets its bump Issue. The day is stored, and only
 * after a read that finished, so a restart does not read again. A pass somebody asked for (`loop run`) reads whatever
 * the day says.
 */
export const basaltDriftLoop = (wiring: LoopWiring, stores: BasaltDriftWiring): LoopSpec => {
  const deps = driftDepsOf(stores)
  return passLoop(wiring, {
    loop: BASALT_DRIFT_LOOP,
    pass: async (asked) => {
      const now = deps.clock.now()
      // the release check stands apart from the day's read: it runs on every tick
      const release = await releaseDuePass(deps)
      const checkedDay = await stores.uow.run(async ({ basalt }) => ok(await basalt.checkedDay()))
      if (!checkedDay.ok) return checkedDay
      if (!asked && !driftDue(now, checkedDay.value)) {
        return ok<{ drift: DriftPass | null; release: ReleasePass }>({ drift: null, release })
      }
      const pass = await basaltDriftPass(deps)
      if (!pass.ok) return pass
      // a read asked for before the day's hour leaves the day's own read standing
      if (driftDue(now, null)) {
        const marked = await stores.uow.run(async ({ basalt }) => ok(await basalt.markDay(dayOf(now))))
        if (!marked.ok) return marked
      }
      return ok<{ drift: DriftPass | null; release: ReleasePass }>({ drift: pass.value, release })
    },
    active: ({ drift, release }) =>
      release.filed !== null ||
      (drift !== null &&
        (drift.changed || drift.trial !== null || drift.bumps.filed.length + drift.bumps.amended.length > 0)),
    problems: ({ drift, release }) => {
      const problems = [...release.problems, ...(drift?.problems ?? [])]
      return drift || problems.length > 0 ? problems : null
    },
    summary: ({ drift, release }) =>
      [
        drift ? driftSummary(drift) : 'not due: from 07:00 host time, once a day',
        ...(drift?.trial ? [`page trial filed: ${drift.trial}`] : []),
        ...(release.filed ? [`release Issue filed: ${release.filed}`] : []),
      ].join('; '),
  })
}
