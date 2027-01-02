import { isStorable } from '@software-factory/contract'
import {
  isDonePath,
  MISPLACED_ROW,
  type PlanRowFile,
  parsePlanFolder,
  rowPlace,
} from '@software-factory/contract/plan-folder'
import { documentIdsIn } from '../../kernel/document-refs.ts'
import type { InitiativeRecord, PlanRecord, PlanRowRecord } from './plan-tables.ts'

/**
 * The plan folder (`docs/plan/<plan>/`) of a repo's default branch as the rows to store. Pure: the adapter lists the folder
 * and reads only the files whose blob the store does not hold; this says what the tables should now hold. Each file is
 * parsed alone, so a broken one marks its own row and nothing else.
 */

export const PLAN_FOLDER = 'docs/plan'
/** the initiative files, `docs/roadmap/<slug>.md` (`initiatives.ts`) */
export const ROADMAP_FOLDER = 'docs/roadmap'

/** One file of the folder; `unchanged`: its blob is the one stored for this path, so it was not read. */
export type PlanFolderFile = { path: string; blob: string } & (
  | { state: 'unchanged' }
  | { state: 'text'; text: string }
  | { state: 'unreadable'; message: string }
)

export interface PlanFolderRead {
  /** the commit the folder was listed at */
  commit: string
  files: PlanFolderFile[]
}

/** The branch holds neither a file below `docs/plan/` nor `docs/plan.yaml`: for a repo that had a folder, its tree was replaced. */
export const planGone = (read: { folder?: PlanFolderRead; plan: { state: string } }): boolean =>
  read.folder?.files.length === 0 && read.plan.state === 'absent'

/**
 * The blob stored for each path of the folder: what the next read may skip. A file with a `parseError` is read again every
 * time: a newer release may take what this one refused, and a key in two files is no fault of either blob.
 */
export function knownBlobs(
  plans: readonly PlanRecord[],
  rows: readonly PlanRowRecord[],
  initiatives: readonly InitiativeRecord[] = [],
): Map<string, string> {
  return new Map([
    ...initiatives
      .filter((one) => !one.parseError)
      .map((one) => [`${ROADMAP_FOLDER}/${one.slug}.md`, one.blob] as const),
    // a plan stored before its title, `about` or `documents` was is read again once
    ...plans
      .filter((plan) => !plan.parseError && plan.title !== null && plan.about !== null && plan.documents !== null)
      .map((p) => [`${PLAN_FOLDER}/${p.plan}/plan.md`, p.blob] as const),
    ...rows.filter((row) => !row.parseError).map((row) => [row.path, row.blob] as const),
  ])
}

interface Placed {
  file: PlanFolderFile
  /** the plan's folder; empty for a file outside the layout */
  plan: string
  done: boolean
  /** why the file has no place in the layout */
  misplaced: string | null
}

function placed(file: PlanFolderFile): Placed {
  const at = rowPlace(file.path.slice(PLAN_FOLDER.length + 1))
  return { file, plan: at?.plan ?? '', done: at?.done ?? false, misplaced: at ? null : MISPLACED_ROW }
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

export const cleanMessage = (message: string): string => message.replaceAll('\u0000', '').slice(0, 600).toWellFormed()

type Parsed = { ok: true; folder: ReturnType<typeof parsePlanFolder> } | { ok: false; message: string }

/**
 * Why Postgres could not hold a parsed file, which would fail the whole sync's transaction: a YAML escape can write a NUL
 * or a lone surrogate, and an anchor can name itself.
 */
export function refusedByStore(value: unknown): string | null {
  try {
    JSON.stringify(value)
  } catch {
    return 'the file does not read as JSON: an anchor that names itself'
  }
  return isStorable(value) ? null : 'the file holds a NUL or a lone surrogate'
}

/** One file parsed alone; warnings (a row it names that is in another file) are the CLI check's to print. */
function parsedAlone(path: string, text: string, project: string): Parsed {
  const folder = parsePlanFolder({ files: { [path]: text }, project })
  const errors = folder.problems.filter((problem) => problem.level === 'error')
  if (errors.length > 0) return { ok: false, message: errors.map((problem) => problem.message).join('; ') }
  const refused = refusedByStore([folder.rows, folder.plan])
  return refused ? { ok: false, message: refused } : { ok: true, folder }
}

export interface FolderSync {
  /** the plans to write */
  plans: PlanRecord[]
  /** ids of stored plans whose `plan.md` is gone */
  removedPlans: string[]
  /** the rows to write; a row whose open file is gone stays, `open` false */
  rows: PlanRowRecord[]
  /** keys of stored done rows whose file is gone: they are no row of the plan any more */
  removedRows: string[]
  /** the stored rows whose file now parses to something else, as they were and are */
  edited: { previous: PlanRowRecord; next: PlanRowRecord }[]
  /** the open rows whose file is gone from the branch (not moved to `done/` or to `docs/plan.yaml`) */
  deleted: PlanRowRecord[]
  /** the plan error of keys that are in `docs/plan.yaml` and in a file of the folder, naming both */
  bothLayouts: string | null
}

export function syncedFolder(input: {
  project: string
  /** the project.yaml name: a `<name>:<key>` ref to the row's own plan is that row (the storage name carries a suffix on a collision) */
  refProject: string
  folder: PlanFolderRead
  plans: readonly PlanRecord[]
  rows: readonly PlanRowRecord[]
  /** the keys of the branch's `docs/plan.yaml`; null when it does not parse */
  branchKeys: ReadonlySet<string> | null
  /** the keys of the last valid `docs/plan.yaml` stored */
  heldKeys: ReadonlySet<string>
  now: Date
}): FolderSync {
  const { project, refProject, folder, now } = input
  const stamp = { commit: folder.commit, syncedAt: now }
  const byKey = new Map<string, Placed[]>()
  const planFiles = new Map<string, PlanFolderFile>()
  for (const file of folder.files) {
    const at = placed(file)
    const name = nameOf(file.path)
    if (name === 'plan.md') {
      if (at.plan && !at.done) planFiles.set(at.plan, file)
      continue
    }
    const key = name.replace(/\.ya?ml$/, '')
    byKey.set(key, [...(byKey.get(key) ?? []), at])
  }

  const both = [...byKey].filter(([key]) => input.branchKeys?.has(key))
  const bothLayouts = both.length
    ? cleanMessage(
        both
          .map(
            ([key, files]) =>
              `key ${key} is in docs/plan.yaml and in ${files.map((at) => at.file.path).join(', ')}: a key is in one layout`,
          )
          .join('; '),
      )
    : null
  // the legacy plan in force: the last valid one where the branch's does not parse or holds a key of both layouts
  const inForce = input.branchKeys === null || bothLayouts ? input.heldKeys : input.branchKeys
  const held = new Set([...both.map(([key]) => key), ...inForce])

  const stored = new Map(input.rows.map((row) => [row.key, row]))
  const rows: PlanRowRecord[] = []
  const edited: FolderSync['edited'] = []
  const deleted: PlanRowRecord[] = []
  for (const [key, files] of byKey) {
    if (held.has(key)) continue
    const previous = stored.get(key) ?? null
    const row = syncedRow({ project, refProject, key, files, previous, stamp })
    if (!row) continue
    rows.push(row)
    if (previous?.head && row.open && !row.parseError && (previous.blob !== row.blob || previous.parseError))
      edited.push({ previous, next: row })
  }
  for (const row of input.rows) {
    if (byKey.has(row.key) || !row.open) continue
    // a plan file that does not parse may hold the key: the row stays open, and unfiled, until the file reads again
    if (input.branchKeys === null && !held.has(row.key)) {
      rows.push({ ...row, parseError: 'its file is gone and docs/plan.yaml does not parse', ...stamp })
      continue
    }
    rows.push({ ...row, open: false, ...stamp })
    if (!held.has(row.key)) deleted.push({ ...row, ...stamp })
  }

  const plans: PlanRecord[] = []
  const storedPlans = new Map(input.plans.map((plan) => [plan.plan, plan]))
  for (const [plan, file] of planFiles) {
    const next = syncedPlan({ project, refProject, plan, file, previous: storedPlans.get(plan) ?? null, stamp })
    if (next) plans.push(next)
  }
  const removedPlans = input.plans.filter((plan) => !planFiles.has(plan.plan)).map((plan) => plan.id)
  const removedRows = input.rows
    .filter((row) => !byKey.has(row.key) && !row.open && isDonePath(row.path))
    .map((row) => row.key)
  return { plans, removedPlans, rows, removedRows, edited, deleted, bothLayouts }
}

interface Stamp {
  commit: string
  syncedAt: Date
}

/** The row of one key to write, or null when the stored one already says it. */
function syncedRow(input: {
  project: string
  refProject: string
  key: string
  files: readonly Placed[]
  previous: PlanRowRecord | null
  stamp: Stamp
}): PlanRowRecord | null {
  const { project, refProject, key, files, previous, stamp } = input
  const sorted = [...files].sort((a, b) => a.file.path.localeCompare(b.file.path))
  // of two files with one key, the one the row already stands for
  const at = sorted.find((one) => one.file.path === previous?.path) ?? sorted[0]
  if (!at) return null
  const { file } = at
  const place = { project, key, plan: at.plan, path: file.path, open: !at.done, blob: file.blob, ...stamp }
  /** the last good copy of the row under the file as it is now, with why it was not taken over */
  const broken = (parseError: string): PlanRowRecord => ({
    head: previous?.head ?? null,
    facts: previous?.facts ?? null,
    paths: previous?.paths ?? [],
    ...place,
    parseError: cleanMessage(parseError),
  })

  const other = sorted.find((one) => one !== at)
  if (other) return broken(`duplicate key: ${key} is also in ${other.file.path}: a key is one file, open or done`)
  if (file.state === 'unchanged') {
    // nothing was read: only a file that came back after it was gone changes. A blob the store no longer holds for this
    // path (another sync wrote in between) is read next time.
    if (previous?.path !== file.path || previous.blob !== file.blob || previous.open === place.open) return null
    return { ...previous, ...place }
  }
  if (at.misplaced) return broken(at.misplaced)
  if (file.state === 'unreadable') return broken(file.message)
  const parsed = parsedAlone(file.path, file.text, refProject)
  if (!parsed.ok) return broken(parsed.message)
  const found = parsed.folder.rows[0]
  if (!found) return broken('not a row file')
  // a done stub may hold nothing but its Issue: no facts, no paths
  const row: Partial<PlanRowFile> = found.row
  const { facts, ...head } = row
  return { ...place, head, facts: facts ?? null, paths: head.paths ?? [], parseError: null }
}

/** The plan of one `plan.md` to write, or null when its blob is the stored one. */
function syncedPlan(input: {
  project: string
  refProject: string
  plan: string
  file: PlanFolderFile
  previous: PlanRecord | null
  stamp: Stamp
}): PlanRecord | null {
  const { project, refProject, plan, file, previous, stamp } = input
  if (file.state === 'unchanged') return null
  const place = { id: `${project}/${plan}`, project, plan, blob: file.blob, ...stamp }
  const broken = (parseError: string): PlanRecord => ({
    product: previous?.product ?? null,
    title: previous?.title ?? null,
    name: previous?.name ?? null,
    about: previous?.about ?? null,
    outcome: previous?.outcome ?? null,
    appetite: previous?.appetite ?? null,
    decided: previous?.decided ?? null,
    chunks: previous?.chunks ?? null,
    notLookedAt: previous?.notLookedAt ?? null,
    later: previous?.later ?? null,
    release: previous?.release ?? null,
    documents: previous?.documents ?? null,
    ...place,
    parseError: cleanMessage(parseError),
  })
  if (file.state === 'unreadable') return broken(file.message)
  const parsed = parsedAlone(file.path, file.text, refProject)
  if (!parsed.ok) return broken(parsed.message)
  const front = parsed.folder.plan?.front
  if (!front) return broken('not a plan.md')
  return {
    ...place,
    product: front.product,
    title: front.title,
    name: front.name ?? null,
    about: front.about ?? [front.product],
    outcome: front.outcome ?? null,
    appetite: front.appetite ?? null,
    decided: front.decided ?? null,
    chunks: front.chunks ?? null,
    notLookedAt: front.not_looked_at ?? null,
    later: front.later ?? null,
    release: front.release ?? null,
    documents: documentIdsIn(file.text),
    parseError: null,
  }
}
