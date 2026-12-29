import {
  addressedToOwner,
  type OpenForYouItem,
  type OpenForYouModel,
  type OpenForYouState,
  OPEN_FOR_YOU_STATES,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { isWorkRepo, loadOpenProjects, REDACTED_REPO, REDACTED_SUMMARY, REDACTED_TITLE } from './work.ts'

/**
 * What is open for the owner to read: the Reports no Issue owns that ask something of him or that he commented on, and the
 * collections with a lead page holding one (`addressedToOwner`), as far as he has not read them, has comments the lead has not answered, or they changed since he looked. A lead's evidence, a
 * finished Spec and what waits for his verdict (Needs you) are not here. A page of a collection with a lead page is read
 * through its collection, never listed beside it; a lead-less collection folds nothing (the library's rule), so each of its
 * pages is listed for itself.
 */

const Row = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  repo: z.string().nullable(),
  issue_id: z.string().nullable(),
  retired_at: z.date().nullable(),
  comments_by: z.date().nullable(),
  collection_id: z.string().nullable(),
  created_at: z.date(),
  latest: z.number().nullable(),
  seen_at: z.date().nullable(),
  revision_seen: z.number().nullable(),
  comments: z.number(),
  answered: z.number(),
  last_reply: z.date().nullable(),
})
type Page = z.infer<typeof Row>

const Collection = z.object({
  id: z.string(),
  title: z.string(),
  repo: z.string(),
  created_at: z.date(),
  seen_at: z.date().nullable(),
})

/** A page as the address rule reads it; `asks` is for the caller: the pages of a collection are taken whether they ask or not. */
const addressOf = (page: Page, asks = page.comments_by !== null || page.comments > 0) => ({
  issueId: page.issue_id,
  kind: page.kind,
  retiredAt: page.retired_at,
  asks,
})

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

/** The owner's comment figures read as words: "10 comments on the plan page, 10 answered". */
const commentWords = (title: string, owner: number, answered: number): string =>
  `${plural(owner, 'comment')} on ${title}, ${answered} answered`

/** Whether he has looked at a page and something is newer than his look: a later revision, or a reply to a comment. */
const pageChanged = (page: Page): boolean =>
  page.seen_at !== null &&
  ((page.latest ?? 0) > (page.revision_seen ?? 0) || (page.last_reply !== null && page.last_reply > page.seen_at))

interface Scoped {
  item: OpenForYouItem
  work: boolean
}

function artifactItem(page: Page): OpenForYouItem | null {
  const open = page.comments - page.answered
  const state: OpenForYouState | null =
    page.seen_at === null ? 'unread' : open > 0 ? 'comments-open' : pageChanged(page) ? 'changed' : null
  if (!state) return null
  const words =
    page.comments > 0
      ? commentWords(page.title, page.comments, page.answered)
      : state === 'unread'
        ? `${page.title}, not read yet`
        : `Revision ${page.latest ?? 1} of ${page.title} since you read it`
  return {
    kind: 'artifact',
    id: page.id,
    title: page.title,
    project: page.repo ?? '',
    filedAt: page.created_at.toISOString(),
    state,
    progress: null,
    comments: { owner: page.comments, answered: page.answered },
    words,
    redacted: false,
  }
}

function collectionItem(collection: z.infer<typeof Collection>, pages: readonly Page[]): OpenForYouItem | null {
  const total = pages.length
  if (total === 0) return null
  const read = pages.filter((page) => page.seen_at !== null).length
  const owner = pages.reduce((sum, page) => sum + page.comments, 0)
  const answered = pages.reduce((sum, page) => sum + page.answered, 0)
  const mark = collection.seen_at
  const state: OpenForYouState | null =
    read === 0 && mark === null
      ? 'unread'
      : owner - answered > 0
        ? 'comments-open'
        : read < total || pages.some(pageChanged) || (mark !== null && pages.some((page) => page.created_at > mark))
          ? 'changed'
          : null
  if (!state) return null
  const progress = `${collection.title}, ${read} of ${total} read`
  return {
    kind: 'collection',
    id: collection.id,
    title: collection.title,
    project: collection.repo,
    filedAt: collection.created_at.toISOString(),
    state,
    progress: { read, total },
    comments: { owner, answered },
    words: owner > 0 ? `${progress}, ${plural(owner, 'comment')}, ${answered} answered` : progress,
    redacted: false,
  }
}

/**
 * The list: unread first, then comments open, then changed, newest first within each. The read token gets a work repo's
 * title, project and words replaced (`isWorkRepo`); ids, states, counts and times stay.
 */
export async function readOpenForYou(sql: SQL, options: { now: Date; redact: boolean }): Promise<OpenForYouModel> {
  const [rawPages, rawCollections, open] = await Promise.all([
    sql`
      SELECT a.id, a.kind, a.title, a.repo, a.issue_id, a.retired_at, a.comments_by, a.collection_id, a.created_at,
        (SELECT max(r.n) FROM factory.artifact_revisions r WHERE r.artifact_id = a.id)::int AS latest,
        s.seen_at, s.revision_seen,
        (SELECT count(*) FROM factory.annotations n WHERE n.artifact_id = a.id AND n.author = 'owner')::int AS comments,
        (SELECT count(*) FROM factory.annotations n
          WHERE n.artifact_id = a.id AND n.author = 'owner' AND n.disposition IS NOT NULL)::int AS answered,
        (SELECT max(n.disposed_at) FROM factory.annotations n
          WHERE n.artifact_id = a.id AND n.author = 'owner' AND n.disposition IS NOT NULL) AS last_reply
      FROM factory.artifacts a
      LEFT JOIN factory.artifact_seen s ON s.subject_id = a.id AND s.unread_at IS NULL
      WHERE a.issue_id IS NULL AND a.retired_at IS NULL` as Promise<unknown[]>,
    sql`
      SELECT c.id, c.title, c.repo, c.created_at, s.seen_at
      FROM factory.artifact_collections c
      LEFT JOIN factory.artifact_seen s ON s.subject_id = c.id AND s.unread_at IS NULL
      WHERE c.lead_artifact_id IS NOT NULL` as Promise<unknown[]>,
    loadOpenProjects(sql),
  ])
  // every Report that could be addressed to him: a collection counts all of them, asking or not
  const pages = rawPages.map((raw) => Row.parse(raw)).filter((page) => addressedToOwner(addressOf(page, true)))
  const scoped: Scoped[] = []
  const collections = rawCollections.map((raw) => Collection.parse(raw))
  const folding = new Set(collections.map((collection) => collection.id))
  const alone = (page: Page): boolean => page.collection_id === null || !folding.has(page.collection_id)
  for (const page of pages.filter((p) => alone(p) && addressedToOwner(addressOf(p)))) {
    const item = artifactItem(page)
    if (item) scoped.push({ item, work: isWorkRepo(page.repo, open) })
  }
  for (const collection of collections) {
    const members = pages.filter((p) => p.collection_id === collection.id)
    if (!addressedToOwner({ members: members.map((page) => addressOf(page)) })) continue
    const item = collectionItem(collection, members)
    if (item) scoped.push({ item, work: isWorkRepo(collection.repo, open) })
  }
  const rank = (item: OpenForYouItem): number => OPEN_FOR_YOU_STATES.indexOf(item.state)
  const items = scoped
    .map(({ item, work }): OpenForYouItem => {
      if (!(options.redact && work)) return item
      return { ...item, title: REDACTED_TITLE, words: REDACTED_SUMMARY, project: REDACTED_REPO, redacted: true }
    })
    .sort((a, b) => rank(a) - rank(b) || (a.filedAt < b.filedAt ? 1 : a.filedAt > b.filedAt ? -1 : 0))
  return { at: options.now.toISOString(), items }
}
