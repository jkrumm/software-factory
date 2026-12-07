import type { ArtifactList, CollectionList, ReadIssueCard } from '@software-factory/contract'

type Artifact = ArtifactList['artifacts'][number]
export type Collection = CollectionList['collections'][number]

/** The kinds the index filters by, in the order of the sidebar; the order of the API's own list. */
export const ARTIFACT_KINDS = ['report', 'spec', 'concept', 'decision'] as const satisfies readonly Artifact['kind'][]

export interface ArtifactFilters {
  kind?: Artifact['kind']
  project?: string
  /** Show all: lead evidence, the Specs and Decisions of closed Issues and superseded copies, hidden by default */
  all?: boolean
}

/** An artifact with the Issue it hangs on, as far as the Issue cards know it; a standalone one has its own repo. */
export interface ArtifactRow {
  artifact: Artifact
  /** the owning Issue's number, as the Issue page's address wants it; null for a standalone artifact */
  issue: string | null
  issueTitle: string | null
  project: string | null
  /** the numbers of the Issues it is linked to */
  linked: string[]
  /** the owning Issue is closed, as far as the Issue cards know it */
  closed: boolean
}

/** The card's name for a project: the last segment of an Issue's repo, which is a whole path for a second directory of a name. */
const basename = (repo: string | null): string | null => repo?.split('/').filter(Boolean).pop() ?? null

const issueNumber = (ref: string): string => ref.replace(/^issue_/, '')

/** Newest first, each with its Issue's title and project; an Issue the cards do not hold leaves both null (a standalone artifact's project is its repo). */
export function rowsOf(artifacts: readonly Artifact[], cards: readonly ReadIssueCard[]): ArtifactRow[] {
  const byNumber = new Map(cards.map((card) => [String(card.id), card]))
  return artifacts
    .map((artifact): ArtifactRow => {
      const issue = artifact.issueId ? issueNumber(artifact.issueId) : null
      const card = issue ? byNumber.get(issue) : undefined
      return {
        artifact,
        issue,
        issueTitle: card?.title ?? null,
        project: card?.repoName ?? artifact.repo ?? basename(artifact.issueRepo),
        linked: artifact.links.map(issueNumber),
        closed: artifact.issueClosed ?? card?.state === 'closed',
      }
    })
    .sort((a, b) => Date.parse(b.artifact.createdAt) - Date.parse(a.artifact.createdAt))
}

/** The rows of the chosen kind and project. */
export const visibleRows = (rows: readonly ArtifactRow[], filters: ArtifactFilters): ArtifactRow[] =>
  rows.filter(
    (row) =>
      (!filters.kind || row.artifact.kind === filters.kind) && (!filters.project || row.project === filters.project),
  )

/** How many of each kind, among the rows of the chosen project. */
export function kindCounts(rows: readonly ArtifactRow[], project?: string): Record<Artifact['kind'], number> {
  const counts = { concept: 0, spec: 0, decision: 0, report: 0 }
  for (const row of rows) if (!project || row.project === project) counts[row.artifact.kind] += 1
  return counts
}

/** How many per project, among the rows of the chosen kind; an artifact whose Issue is unknown counts for no project. */
export function projectCounts(rows: readonly ArtifactRow[], kind?: Artifact['kind']): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const row of rows)
    if (row.project && (!kind || row.artifact.kind === kind)) counts[row.project] = (counts[row.project] ?? 0) + 1
  return counts
}

/** Every project that has an artifact, sorted; a filter on one that has none stays listed so it can be removed. */
export function projectsOfRows(rows: readonly ArtifactRow[], keep?: string): string[] {
  const projects = new Set(rows.flatMap((row) => (row.project ? [row.project] : [])))
  if (keep) projects.add(keep)
  return [...projects].sort((a, b) => a.localeCompare(b))
}

/** Why the default view leaves a row out: a lead's evidence, its Issue is closed (a Spec or Decision only), or a newer copy has its title. */
export type Hidden = 'evidence' | 'closed' | 'superseded'

/** A lead's evidence: a Report an Issue owns. It is read on its Issue, and here only under Show all. */
const isEvidence = ({ artifact }: ArtifactRow): boolean => artifact.issueId !== null && artifact.kind === 'report'

const titleKey = (row: ArtifactRow): string | null =>
  row.project ? `${row.project}\u0000${row.artifact.title.trim().toLowerCase()}` : null

/**
 * What the default view hides, by artifact id. Lead evidence is not addressed to the owner. A Spec or Decision whose Issue is closed has been answered and built; an
 * artifact whose title and project a newer artifact shares was superseded by it (the newest of the same title stays;
 * an artifact with no known project is never taken for a copy). Nothing is deleted: `Show all` lists them.
 */
export function hiddenRows(rows: readonly ArtifactRow[]): Map<string, Hidden> {
  const hidden = new Map<string, Hidden>()
  const newest = new Set<string>()
  for (const row of rows) {
    // evidence supersedes nothing: a newer one of the same title never hides what was addressed to him
    if (isEvidence(row)) {
      hidden.set(row.artifact.id, 'evidence')
      continue
    }
    const key = titleKey(row)
    if (key && !newest.has(key)) newest.add(key)
    else if (key) hidden.set(row.artifact.id, 'superseded')
  }
  for (const row of rows) {
    if (row.closed && (row.artifact.kind === 'spec' || row.artifact.kind === 'decision')) {
      hidden.set(row.artifact.id, 'closed')
    }
  }
  return hidden
}

/** Why a row Show all brought back was left out, in words. */
export const HIDDEN_WORDS: Record<Hidden, string> = {
  evidence: 'Lead evidence',
  closed: 'Issue closed',
  superseded: 'Replaced by a newer copy',
}

/** The rows the page lists: every one with Show all, else those the default view keeps. */
export const listedRows = (rows: readonly ArtifactRow[], all: boolean): ArtifactRow[] => {
  if (all) return [...rows]
  const hidden = hiddenRows(rows)
  return rows.filter((row) => !hidden.has(row.artifact.id))
}

/** A collection with its pages as rows, oldest first; a page the list does not hold (retired) is left out. */
export interface CollectionEntry {
  collection: Collection
  members: ArtifactRow[]
}

export function entriesOf(collections: readonly Collection[], rows: readonly ArtifactRow[]): CollectionEntry[] {
  const byId = new Map(rows.map((row) => [row.artifact.id, row]))
  return collections.map((collection) => ({
    collection,
    members: collection.members.flatMap((id) => {
      const row = byId.get(id)
      return row ? [row] : []
    }),
  }))
}
