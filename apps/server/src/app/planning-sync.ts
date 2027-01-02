import type { CapacityStore } from '../domains/capacity/ports.ts'
import { isDonePath } from '@software-factory/contract/plan-folder'
import { knownBlobs, planGone, syncedFolder } from '../domains/planning/folder.ts'
import type { GatePorts } from '../domains/planning/gates.ts'
import { syncedInitiatives } from '../domains/planning/initiatives.ts'
import type { PlanningStore, ProjectSource, RepoRef } from '../domains/planning/ports.ts'
import { isWork } from '../domains/planning/signals.ts'
import {
  projectName,
  projectOf,
  refusedPlan,
  repoTextOf,
  synced,
  type RepoRead,
  type StoredProject,
} from '../domains/planning/sync.ts'
import { key } from '../kernel/keys.ts'
import { mapBounded } from '../kernel/bounded.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import { fileIn, recordIn } from './issues.ts'
import type { PlanningDeps } from './planning-deps.ts'
import type { InitiativeRecord, PlanRecord, PlanRowRecord } from '../domains/planning/plan-tables.ts'
import { applyRowChanges, type RowChange } from './planning-rows.ts'
import type { SeatRoles } from './seat.ts'

/** Repos read at once: the mini is short of CPU, so more than four reads would only queue behind each other. */
const READ_CONCURRENCY = 4

export interface SyncDeps extends PlanningDeps {
  source: ProjectSource
  /** the role table, for a plan row whose seat names a role */
  roles: SeatRoles
  /** the ports of the gates the planning pass reads, beside the clock's own `date`; a kind with none is never checked */
  gates?: GatePorts
}

export interface BrokenFile {
  project: string
  file: 'project.yaml' | 'docs/plan.yaml'
  message: string
  /** the Issue filed for a broken `project.yaml` */
  issue: string | null
}

export interface SyncResult {
  synced: number
  broken: BrokenFile[]
  /** stored projects whose repo is gone from disk (or is a linked worktree); their rows are removed */
  retired: string[]
  /** repos whose fetch failed or that could not be read (the latter's rows are left as they were), then `warnings` */
  errors: string[]
  /** what a changed or deleted row file could not do to its Issue */
  warnings: string[]
}

/**
 * Reads the project files and plan folders of every repo the factory knows from their default branches, and stores what they say. The
 * repos are the ones under the repo roots that have a `project.yaml`, the ones already stored, and the ones an open
 * Issue names. All reading happens before any transaction (the ports), then every project is written in one. A repo
 * that cannot be read keeps its row; a file that does not parse keeps the last valid content and records the error,
 * and a broken `project.yaml` files one Issue per content, unless it is newer than the running release. A broken file of
 * a plan folder marks its own row alone. Nothing is filed from folder rows here; a changed or deleted row file reaches
 * the Issue it was filed as (`planning-rows.ts`), in the transaction that stores the change.
 */
export function syncProjects(deps: SyncDeps, options: { fetch: boolean }): Promise<Result<SyncResult, PortError>> {
  // One at a time: a sync that read the branch before another and wrote after it would see a new row as deleted.
  const next = (syncing.get(deps.source) ?? Promise.resolve()).then(() => readAndStore(deps, options))
  syncing.set(
    deps.source,
    next.catch(() => {}),
  )
  return next
}

const syncing = new WeakMap<ProjectSource, Promise<unknown>>()

async function readAndStore(deps: SyncDeps, options: { fetch: boolean }): Promise<Result<SyncResult, PortError>> {
  const known = await deps.uow.run(async ({ planning, reads }) => {
    const projects = await planning.projects()
    const plans = await planning.plans()
    const initiatives = await planning.initiatives()
    const blobs = new Map<string, ReadonlyMap<string, string>>()
    /** the repos whose plan folder the store holds something of */
    const planned = new Set<string>()
    // one read of every row, kept until a row is written: a read per project was ten a second
    const allRows = Map.groupBy(await planning.planRows(), (row) => row.project)
    for (const { name, repo } of projects) {
      const own = plans.filter((plan) => plan.project === name)
      const rows = allRows.get(name) ?? []
      const roadmap = initiatives.filter((initiative) => initiative.project === name)
      blobs.set(repo, knownBlobs(own, rows, roadmap))
      // a row that left the folder stays stored, closed, for good: it says nothing about a folder that is there now
      if (own.length > 0 || rows.some((row) => row.open || isDonePath(row.path))) planned.add(repo)
    }
    return ok({ projects, blobs, planned, open: await reads.open() })
  })
  if (!known.ok) return known

  const errors: string[] = []
  const refs = new Map<string, RepoRef>()
  const add = (ref: RepoRef) => refs.set(ref.path, ref)
  const discovered = await deps.source.discover()
  if (discovered.ok) discovered.value.forEach(add)
  else errors.push(`discover: ${discovered.error.detail}`)
  const { living, retired } = await partitionStored(deps.source, known.value.projects)
  living.forEach((project) => add({ directory: project.name.split('~')[0] ?? project.name, path: project.repo }))
  for (const repo of new Set(known.value.open.map((issue) => issue.repo))) {
    if (projectOf(known.value.projects, repo)) continue
    const resolved = await deps.source.resolve(repo)
    if (!resolved.ok) errors.push(`${repo}: ${resolved.error.detail}`)
    else if (resolved.value) add(resolved.value)
  }

  // results come back in the order of the refs, so the errors and the names of a clash keep that order whatever ends first
  const fetched = await mapBounded([...refs.values()], READ_CONCURRENCY, async (ref) => {
    const blobs = known.value.blobs.get(ref.path)
    const read = await deps.source.read(ref, { ...options, ...(blobs ? { known: blobs } : {}) })
    const kept = known.value.projects.find((project) => project.repo === ref.path)
    if (!read.ok || !kept || !isWork(kept)) return { ref, read }
    // a work project's plans are the host's, not its branch's; a store that cannot be read leaves the stored rows
    const { folder, ...rest } = read.value
    const stored = await deps.source.stored(kept.name, blobs)
    if (!stored.ok) {
      errors.push(`${ref.path}: ${stored.error.detail}`)
      return { ref, read: ok(rest) }
    }
    return { ref, read: ok({ ...rest, ...(stored.value ? { folder: stored.value } : folder ? { folder } : {}) }) }
  })
  const reads: { ref: RepoRef; read: Awaited<ReturnType<ProjectSource['read']>> & { ok: true } }[] = []
  for (const { ref, read } of fetched) {
    // beside what the read says: the last fetched plan is still read
    if (read.ok && read.value.fetchError) errors.push(read.value.fetchError)
    if (!read.ok) errors.push(`${ref.path}: ${read.error.detail}`)
    // a default branch that lost its whole plan (a push that replaced the tree) is no answer: nothing of it is stored
    else if (known.value.planned.has(ref.path) && planGone(read.value))
      errors.push(
        `${ref.path}: docs/plan is gone from the default branch and there is no docs/plan.yaml: read as a failure, its stored rows are kept (to remove the plan on purpose, commit an empty docs/plan.yaml: \`version: 1\` and \`rows: []\`)`,
      )
    else reads.push({ ref, read })
  }

  const stored = await deps.uow.run(async (stores) => {
    const { work, planning, capacity } = stores
    // a changed row writes edges, as a `defer` does under this lock: taken before anything is written
    await capacity.lock()
    const changes: RowChange[] = []
    for (const name of retired) await planning.removeProject(name)
    const projects = (await planning.projects()).filter((p) => !retired.includes(p.name))
    // one read of each table, after the retired projects are gone; a project's sync takes its own slice and writes only its own
    const plansOf = Map.groupBy(await planning.plans(), (plan) => plan.project)
    const rowsOf = Map.groupBy(await planning.planRows(), (row) => row.project)
    const roadmapOf = Map.groupBy(await planning.initiatives(), (initiative) => initiative.project)
    const taken = new Map(projects.map((p) => [p.name, p.repo]))
    const broken: BrokenFile[] = []
    const now = deps.clock.now()
    for (const { ref, read } of reads) {
      const name = projectName(ref.directory, ref.path, taken)
      const previous = projects.find((p) => p.repo === ref.path) ?? null
      const files = synced({
        previous,
        name: previous?.name ?? name,
        directory: ref.directory,
        repo: ref.path,
        read: read.value,
        now,
      })
      taken.set(files.name, files.repo)
      const next = await syncFolder(planning, {
        previous,
        next: files,
        folder: read.value.folder,
        now,
        changes,
        plans: plansOf.get(files.name) ?? [],
        rows: rowsOf.get(files.name) ?? [],
      })
      await syncInitiatives(planning, {
        project: next.name,
        read: read.value.initiatives,
        now,
        stored: roadmapOf.get(next.name) ?? [],
      })
      await planning.saveProject(next)
      // every sync lists a plan that does not parse, not only the first to see it: a pass may have seen it already
      if (next.planError) {
        broken.push({ project: next.name, file: 'docs/plan.yaml', message: next.planError.message, issue: null })
      }
      if (next.projectError) {
        // merged but not deployed: the release that reads this file may know its keys, so it is the one to file
        const issue = read.value.projectAheadOfRelease ? ok(null) : await fileBrokenProject(work, deps, next)
        if (!issue.ok) return issue
        broken.push({
          project: next.name,
          file: 'project.yaml',
          message: next.projectError.message,
          issue: issue.value,
        })
      }
    }
    const applied = await applyRowChanges(stores, deps, changes)
    if (!applied.ok) return applied
    const warnings = applied.value
    await dropOrphanQueueStates(planning, capacity)
    // by project, then file: the directory listing the repos came from has no order a client may rely on
    broken.sort((x, y) => x.project.localeCompare(y.project) || x.file.localeCompare(y.file))
    return ok({ synced: reads.length, broken, retired, errors: [...errors, ...warnings], warnings })
  })
  return stored
}

/** Writes the plans and rows of a repo's plan folder; the project to store, with the plan error of a key in both layouts. */
async function syncFolder(
  planning: PlanningStore,
  input: {
    previous: StoredProject | null
    next: StoredProject
    folder: RepoRead['folder']
    now: Date
    changes: RowChange[]
    plans: PlanRecord[]
    rows: PlanRowRecord[]
  },
): Promise<StoredProject> {
  const { previous, next, folder, now, changes, plans, rows } = input
  if (!folder) return next
  const keysOf = (project: StoredProject | null) => new Set(project?.plan?.rows.map((row) => row.key))
  const found = syncedFolder({
    project: next.name,
    refProject: next.project.name,
    folder,
    plans,
    rows,
    branchKeys: next.planError ? null : keysOf(next),
    heldKeys: keysOf(previous),
    now,
  })
  for (const id of found.removedPlans) await planning.removePlan(id)
  for (const key of found.removedRows) await planning.removePlanRow({ project: next.name, key })
  for (const plan of found.plans) await planning.savePlan(plan)
  for (const row of found.rows) await planning.savePlanRow(row)
  const at = { project: next, commit: folder.commit }
  changes.push(
    ...found.edited.map((edit) => ({ ...at, ...edit })),
    ...found.deleted.map((row) => ({ ...at, previous: row, next: null })),
  )
  return found.bothLayouts ? refusedPlan(previous, next, found.bothLayouts) : next
}

/** Writes the initiatives of a repo's `docs/roadmap/`. */
async function syncInitiatives(
  planning: PlanningStore,
  input: { project: string; read: RepoRead['initiatives']; now: Date; stored: InitiativeRecord[] },
): Promise<void> {
  const { project, read, now, stored } = input
  if (!read) return
  const found = syncedInitiatives({
    project,
    files: read.files,
    stored,
    stamp: { commit: read.commit, syncedAt: now },
  })
  for (const id of found.removed) await planning.removeInitiative(id)
  for (const initiative of found.initiatives) await planning.saveInitiative(initiative)
}

/** A stored project whose repo is gone (a deleted checkout, a worktree) is retired: never read, never planned. */
async function partitionStored(
  source: ProjectSource,
  projects: readonly StoredProject[],
): Promise<{ living: StoredProject[]; retired: string[] }> {
  const present = await Promise.all(projects.map((project) => source.present(project.repo)))
  return {
    living: projects.filter((_, i) => present[i]),
    retired: projects.filter((_, i) => !present[i]).map((project) => project.name),
  }
}

/** One Issue per content of a broken `project.yaml`: the same content again finds that Issue, changed content that is still broken files another. */
async function fileBrokenProject(
  work: WorkStore,
  deps: PlanningDeps,
  project: StoredProject,
): Promise<Result<string | null, PortError>> {
  const error = project.projectError
  if (!error?.sha) return ok(null)
  const filed = await fileIn(work, deps, {
    key: key('project-error', project.name, error.sha),
    event: {
      kind: 'filed',
      payload: {
        repo: repoTextOf(project),
        title:
          project.source === 'local'
            ? `host-local project file of ${project.name} does not parse`
            : `project.yaml of ${project.name} does not parse`,
        kind: 'chore',
        origin: 'factory',
      },
      actor: 'factory',
    },
  })
  if (!filed.ok) return err(portError('refused', JSON.stringify(filed.error)))
  const issue = filed.value.issue
  if (filed.value.result === 'applied') {
    const noted = await recordIn(work, deps, {
      issueId: issue.id,
      key: key('noted', issue.id),
      event: { kind: 'noted', payload: { text: error.message }, actor: 'factory' },
    })
    if (!noted.ok) return err(portError('refused', JSON.stringify(noted.error)))
    const settled = await recordIn(work, deps, {
      issueId: issue.id,
      key: key('settled', issue.id),
      event: { kind: 'settled', payload: {}, actor: 'factory' },
    })
    if (!settled.ok) return err(portError('refused', JSON.stringify(settled.error)))
  }
  return ok(issue.id)
}

/**
 * A queue state kept for a project the planning store no longer has (a retired checkout, a worktree) is dropped: it
 * governs nothing, and `capacity get` would list it for good. The global state stays.
 */
async function dropOrphanQueueStates(planning: PlanningStore, capacity: CapacityStore): Promise<void> {
  const names = new Set((await planning.projects()).map((project) => project.name))
  const orphans = [...(await capacity.queueStates(new Date(0))).projects.keys()].filter((name) => !names.has(name))
  if (orphans.length === 0) return
  await capacity.lock()
  for (const name of orphans) await capacity.removeQueueState(name)
}
