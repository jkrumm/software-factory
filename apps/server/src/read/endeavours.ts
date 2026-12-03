import type { SQL } from 'bun'
import * as z from 'zod'
import type { EndeavourFigures, EndeavoursModel, NightFigures, SinceModel } from '@software-factory/contract'
import { readSince } from './since.ts'
import { plain } from './words.ts'
import { isWorkRepo, loadOpenProjects, REDACTED_REPO, REDACTED_TITLE } from './work.ts'

/**
 * The endeavours view's reads (`GET /v1/endeavours`, `docs/architecture.md` §Endeavours). An endeavour is a pinned
 * collection or a project plan with a row not done; each has figures from data and a living summary a cheap model wrote
 * from them (`app/endeavour-words.ts`), stored in `factory.endeavour_words`. The night is `read/since.ts`'s window with
 * its own digest beside the same counts. Read-only SQL.
 */

/** A plan row as the view needs it: the planning use case's `RowStatus` with its title, passed in (`app/endeavour-plans.ts`). */
export interface EndeavourPlanRow {
  key: string
  title: string
  state: 'done' | 'open' | 'filable' | 'waiting'
  /** the row's Issue, once there is one */
  issue: string | null
  /** why a waiting row waits */
  reason: string | null
  /** when a time alone releases a waiting row */
  releaseAt: Date | null
}
export interface EndeavourPlan {
  project: string
  rows: readonly EndeavourPlanRow[]
}
/** Where the plans come from; absent or failing, only the pinned collections are endeavours. */
export type EndeavourPlans = () => Promise<readonly EndeavourPlan[]>

/** Titles of each list a brief names. */
const LISTED = 5
const BRIEF_MAX_CHARS = 3_000
const NIGHT_ID = 'night'

/** One endeavour with its figures and the lines its words are written from. */
export interface EndeavourFacts {
  id: string
  kind: 'collection' | 'plan'
  title: string
  repo: string | null
  figures: EndeavourFigures
  /** the figures as plain lines: what the model is given, and what `sha` hashes */
  brief: string
  sha: string
}

export interface NightFacts {
  figures: NightFigures
  brief: string
  sha: string
}

export interface EndeavourReading {
  at: Date
  since: Date
  endeavours: EndeavourFacts[]
  night: NightFacts
}

export interface StoredWords {
  id: string
  sha: string
  words: string
  writtenAt: Date
}

export const shaOf = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex')

const Words = z.object({ id: z.string(), figures_sha: z.string(), words: z.string(), written_at: z.date() })

/** Every written paragraph, by id. */
export async function readStoredWords(sql: SQL): Promise<Map<string, StoredWords>> {
  const rows: unknown[] = await sql`SELECT id, figures_sha, words, written_at FROM factory.endeavour_words`
  return new Map(
    rows.map((raw) => {
      const row = Words.parse(raw)
      return [row.id, { id: row.id, sha: row.figures_sha, words: row.words, writtenAt: row.written_at }] as const
    }),
  )
}

const Collection = z.object({ id: z.string(), title: z.string(), repo: z.string() })
const Link = z.object({ collection_id: z.string(), issue_id: z.string() })
const Changed = z.object({ collection_id: z.string(), last_at: z.date() })
const IssueFacts = z.object({
  id: z.string(),
  state: z.string(),
  wait_reason: z.string().nullable(),
  title: z.string().nullable(),
  shipped_at: z.date().nullable(),
})
type IssueFacts = z.infer<typeof IssueFacts>

/** The Issues' state, filed title and latest verified ship (`watch_passed`, as `read/since.ts` takes it). */
async function issueFacts(sql: SQL, ids: readonly string[]): Promise<Map<string, IssueFacts>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`
    SELECT i.id, i.state, i.wait_reason, f.payload->>'title' AS title,
      (SELECT max(e.at) FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.kind = 'watch_passed' AND e.result = 'applied') AS shipped_at
    FROM factory.issues i
    JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    WHERE i.id IN ${sql([...ids])}`
  return new Map(rows.map((raw) => IssueFacts.parse(raw)).map((row) => [row.id, row] as const))
}

const day = (at: Date): string => at.toISOString().slice(0, 10)
const list = (label: string, titles: readonly string[]): string[] =>
  titles.length === 0
    ? []
    : [
        `${label}: ${titles.slice(0, LISTED).join('; ')}${titles.length > LISTED ? `; and ${titles.length - LISTED} more` : ''}`,
      ]

/**
 * The lines a model writes an endeavour's paragraph from: its figures and the titles behind them, nothing else. The hash
 * is of the figures alone, not of where the window begins: the same figures are not written again for a new visit.
 */
function briefOf(input: {
  title: string
  kind: 'collection' | 'plan'
  since: Date
  figures: EndeavourFigures
  shipped: readonly string[]
  open: readonly string[]
  waiting: readonly string[]
}): { brief: string; sha: string } {
  const { figures: f } = input
  const lines = [
    `Endeavour: ${input.title} (${input.kind === 'plan' ? 'a project plan' : 'a pinned collection of pages'}).`,
    `${f.shipped} shipped since the owner last looked, ${f.open} open, ${f.waiting} waiting${f.waitingWhy ? ` (${f.waitingWhy})` : ''}.`,
    ...(f.nextRelease ? [`Next release of a waiting row: ${day(new Date(f.nextRelease))}.`] : []),
    ...(f.lastChange ? [`Last page change: ${f.lastChange}.`] : []),
    ...list('Shipped', input.shipped),
    ...list('Open', input.open),
    ...list('Waiting', input.waiting),
  ]
  const figuresText = lines.join('\n').slice(0, BRIEF_MAX_CHARS)
  return { brief: `The owner last looked at ${input.since.toISOString()}.\n${figuresText}`, sha: shaOf(figuresText) }
}

const title = (value: string | null | undefined, fallback: string): string => plain(value ?? fallback, 100)

/** The pinned collections, newest pin first, each with the Issues its pages concern and its newest page change. */
async function collectionFacts(sql: SQL, since: Date): Promise<EndeavourFacts[]> {
  const collections = (
    (await sql`SELECT id, title, repo FROM factory.artifact_collections WHERE pinned_at IS NOT NULL ORDER BY pinned_at DESC, id`) as unknown[]
  ).map((raw) => Collection.parse(raw))
  if (collections.length === 0) return []
  const ids = collections.map((c) => c.id)
  const links = (
    (await sql`
      SELECT m.collection_id, m.issue_id FROM (
        SELECT a.collection_id, a.issue_id FROM factory.artifacts a
        WHERE a.collection_id IN ${sql(ids)} AND a.issue_id IS NOT NULL AND a.retired_at IS NULL
        UNION
        SELECT a.collection_id, l.issue_id FROM factory.artifacts a
        JOIN factory.artifact_links l ON l.artifact_id = a.id
        WHERE a.collection_id IN ${sql(ids)} AND a.retired_at IS NULL
      ) m`) as unknown[]
  ).map((raw) => Link.parse(raw))
  const changed = new Map(
    (
      (await sql`
        SELECT a.collection_id, max(GREATEST(a.created_at,
          COALESCE((SELECT max(r.created_at) FROM factory.artifact_revisions r WHERE r.artifact_id = a.id), a.created_at),
          COALESCE((SELECT max(n.at) FROM factory.annotations n WHERE n.artifact_id = a.id), a.created_at),
          COALESCE((SELECT max(v.at) FROM factory.verdicts v WHERE v.artifact_id = a.id), a.created_at))) AS last_at
        FROM factory.artifacts a
        WHERE a.collection_id IN ${sql(ids)} AND a.retired_at IS NULL
        GROUP BY a.collection_id`) as unknown[]
    )
      .map((raw) => Changed.parse(raw))
      .map((row) => [row.collection_id, row.last_at] as const),
  )
  const issues = await issueFacts(sql, [...new Set(links.map((l) => l.issue_id))])
  return collections.map((collection): EndeavourFacts => {
    const mine = [...new Set(links.filter((l) => l.collection_id === collection.id).map((l) => l.issue_id))]
      .flatMap((id) => issues.get(id) ?? [])
      .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
    const shipped = mine.filter((i) => i.shipped_at && i.shipped_at > since)
    const open = mine.filter((i) => i.state !== 'closed')
    const waiting = open.filter((i) => i.state === 'waiting')
    const reasons = waiting.flatMap((i) => (i.wait_reason ? [i.wait_reason] : []))
    const common = [...new Set(reasons)].sort(
      (a, b) => reasons.filter((r) => r === b).length - reasons.filter((r) => r === a).length || a.localeCompare(b),
    )[0]
    const figures: EndeavourFigures = {
      shipped: shipped.length,
      open: open.length - waiting.length,
      waiting: waiting.length,
      waitingWhy: common ? `mostly ${common.replaceAll('_', ' ')}` : null,
      nextRelease: null,
      lastChange: changed.get(collection.id)?.toISOString() ?? null,
    }
    const { brief, sha } = briefOf({
      title: collection.title,
      kind: 'collection',
      since,
      figures,
      shipped: shipped.map((i) => title(i.title, i.id)),
      open: open.filter((i) => i.state !== 'waiting').map((i) => title(i.title, i.id)),
      waiting: waiting.map((i) => title(i.title, i.id)),
    })
    return {
      id: `collection:${collection.id}`,
      kind: 'collection',
      title: collection.title,
      repo: collection.repo,
      figures,
      brief,
      sha,
    }
  })
}

/** The plans with a row not done, by project name, each row counted by the state the planning use case derived. */
async function planFacts(sql: SQL, since: Date, plans: readonly EndeavourPlan[]): Promise<EndeavourFacts[]> {
  const live = plans.filter((plan) => plan.rows.some((row) => row.state !== 'done'))
  const issues = await issueFacts(
    sql,
    live.flatMap((plan) => plan.rows.flatMap((row) => (row.issue ? [row.issue] : []))),
  )
  return [...live]
    .sort((a, b) => a.project.localeCompare(b.project))
    .map((plan): EndeavourFacts => {
      const rows = plan.rows
      const shipped = rows.filter((row) => {
        const at = row.issue ? issues.get(row.issue)?.shipped_at : null
        return at ? at > since : false
      })
      const open = rows.filter((row) => row.state === 'open' || row.state === 'filable')
      const waiting = rows.filter((row) => row.state === 'waiting')
      const releases = waiting.flatMap((row) => (row.releaseAt ? [row.releaseAt] : []))
      const next = releases.length === 0 ? null : new Date(Math.min(...releases.map((at) => at.getTime())))
      const soonest = waiting.find((row) => next && row.releaseAt?.getTime() === next.getTime()) ?? waiting[0]
      const figures: EndeavourFigures = {
        shipped: shipped.length,
        open: open.length,
        waiting: waiting.length,
        waitingWhy: soonest?.reason ? plain(soonest.reason, 160) : null,
        nextRelease: next ? next.toISOString() : null,
        lastChange: null,
      }
      const { brief, sha } = briefOf({
        title: plan.project,
        kind: 'plan',
        since,
        figures,
        shipped: shipped.map((row) => title(row.title, row.key)),
        open: open.map((row) => title(row.title, row.key)),
        waiting: waiting.map((row) => title(row.title, row.key)),
      })
      return { id: `plan:${plan.project}`, kind: 'plan', title: plan.project, repo: plan.project, figures, brief, sha }
    })
}

/** The night's counts are the band's own (`readSince`): the same read, never a second count. */
const nightFigures = (band: SinceModel): NightFigures => ({
  shipped: band.categories.shipped.count,
  failed: band.categories.failed.count,
  dropped: band.categories.dropped.count,
  filed: band.categories.filed.count,
  incidents: band.categories.incidents.count,
})

function nightBrief(band: SinceModel, figures: NightFigures): string {
  const titles = (items: readonly { title: string }[]): string[] => items.map((item) => plain(item.title, 100))
  const lines = [
    `The night: since ${band.since}, the owner's last look.`,
    `${figures.shipped} shipped and verified, ${figures.failed} regressed, ${figures.dropped} dropped, ${figures.filed} filed, ${figures.incidents} incidents opened.`,
    ...list('Shipped', titles(band.categories.shipped.items)),
    ...list('Regressed', titles(band.categories.failed.items)),
    ...list('Dropped', titles(band.categories.dropped.items)),
    ...list('Incidents', titles(band.categories.incidents.items)),
  ]
  return lines.join('\n').slice(0, BRIEF_MAX_CHARS)
}

/**
 * Every endeavour with its figures, and the night, as of `now`: the pinned collections first, then the plans. Figures are
 * counted since `since` (the stored visit marker; this read never moves it). The briefs carry titles of work repos,
 * which go to agw alone (NL22): `endeavoursModel` hides them.
 */
export async function readEndeavourFacts(
  sql: SQL,
  options: { now: Date; since: Date; plans?: EndeavourPlans },
): Promise<EndeavourReading> {
  const { now, since } = options
  const plans = await (options.plans?.() ?? Promise.resolve([])).catch(() => [])
  const band = await readSince(sql, { now, since, redact: false })
  const figures = nightFigures(band)
  const brief = nightBrief(band, figures)
  return {
    at: now,
    since,
    endeavours: [...(await collectionFacts(sql, since)), ...(await planFacts(sql, since, plans))],
    night: { figures, brief, sha: shaOf(brief) },
  }
}

export { NIGHT_ID }

/**
 * The model the Console reads: the facts with the paragraphs stored for them. An endeavour keeps the paragraph last
 * written for it, with its time; the night's paragraph is shown only when it was written for this window's figures. The
 * read token gets no words, and no name, of a work repo's endeavour, and no night digest.
 */
export async function endeavoursModel(
  sql: SQL,
  reading: EndeavourReading,
  options: { redact: boolean },
): Promise<EndeavoursModel> {
  const stored = await readStoredWords(sql)
  const open = options.redact ? await loadOpenProjects(sql) : []
  const night = stored.get(NIGHT_ID)
  return {
    at: reading.at.toISOString(),
    since: reading.since.toISOString(),
    night: {
      figures: reading.night.figures,
      digest: !options.redact && night?.sha === reading.night.sha ? night.words : null,
      digestAt: !options.redact && night?.sha === reading.night.sha ? night.writtenAt.toISOString() : null,
    },
    endeavours: reading.endeavours.map((e) => {
      const hidden = options.redact && isWorkRepo(e.repo, open)
      const words = hidden ? undefined : stored.get(e.id)
      return {
        // a work project's name is in its plan's id: the read token gets an opaque one
        id: hidden ? `private:${shaOf(e.id).slice(0, 12)}` : e.id,
        kind: e.kind,
        title: hidden ? REDACTED_TITLE : e.title,
        repo: hidden ? REDACTED_REPO : e.repo,
        figures: hidden ? { ...e.figures, waitingWhy: null } : e.figures,
        summary: words?.words ?? null,
        summaryAt: words ? words.writtenAt.toISOString() : null,
      }
    }),
  }
}
