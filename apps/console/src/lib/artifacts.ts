import { type ArtifactList, type CollectionList, isLeadEvidence, type ReadIssueCard } from '@software-factory/contract'

type Artifact = ArtifactList['artifacts'][number]
export type Collection = CollectionList['collections'][number]

/** The most the API answers at once (`GET /v1/artifacts`). */
export const ARTIFACT_PAGE = 500

/** The cursor of the page after this one; null when this page is the last. */
export const cursorAfter = (page: readonly Artifact[]): string | null =>
  page.length < ARTIFACT_PAGE ? null : (page.at(-1)?.id ?? null)

/** Every artifact after `cursor`, page by page. */
export async function artifactsAfter(
  cursor: string,
  read: (before: string) => Promise<readonly Artifact[]>,
): Promise<Artifact[]> {
  const all: Artifact[] = []
  let before: string | null = cursor
  while (before !== null) {
    const page = await read(before)
    all.push(...page)
    before = cursorAfter(page)
  }
  return all
}

/** The newest page and the older ones as one list, each artifact once (the two are read at different times). */
export function withOlder(newest: readonly Artifact[], older: readonly Artifact[]): Artifact[] {
  const held = new Set(newest.map((artifact) => artifact.id))
  return [...newest, ...older.filter((artifact) => !held.has(artifact.id))]
}

/** Whether the artifacts behind the newest page are all here: `failed` is a list that may be short, never a short list. */
export type Older = 'loading' | 'failed' | 'done'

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

/** Whose document it is, for an act on it: the server's product, else its repo by name; a stored path names its directory. */
export const productOfDocument = (artifact: Pick<Artifact, 'product' | 'repo' | 'issueRepo'>): string | null =>
  artifact.product ?? artifact.repo ?? basename(artifact.issueRepo)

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

/** Why the default view leaves a row out: a lead's evidence, its Issue is closed (a Spec or Decision only), or a newer copy has its title. */
export type Hidden = 'evidence' | 'closed' | 'superseded'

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
    if (isLeadEvidence(row.artifact)) {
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
