import {
  LOOK_AT_ANSWER_DAYS,
  LOOK_AT_DAYS,
  LOOK_AT_FIVE,
  LOOK_AT_SINCE_MAX_DAYS,
  type LookAtEntry,
  type LookAtModel,
  Measured,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { issuePlanRows } from '../adapters/postgres/issue-plan.ts'
import type * as Shelf from '../domains/checkpoints/shelf.ts'
import type { IssueId } from '../kernel/ids.ts'
import { requestPart } from '../kernel/telemetry.ts'
import { bumpKey, foldBumps, lineBeside } from './bump-fold.ts'
import { dependencyOnly } from './dependency-only.ts'
import { readPlanSources } from './library.ts'
import { type Products, productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import type { KeptPicture } from './ship-shown.ts'
import { shipClassOf } from './ship-split.ts'
import { changeTitle } from './plain.ts'
import { namedChange, shortOf } from './short-name.ts'
import { plain } from './words.ts'

/**
 * "Look at" (`GET /v1/look-at`): what there is for the owner to check out, from the record by rules. Taken in the order of
 * `Rank`; one entry a plan, the highest rank and then the newest, and one for equal version bumps. An entry leaves when he opens it, when he has
 * opened a newer one of its plan, or after seven days. Read-only SQL.
 */

export interface LookAtOptions {
  now: Date
  /** `config/products.json` as read */
  productsFile: unknown
  shelf: typeof Shelf
  /** the list as it stood then */
  at?: Date | undefined
  /** his last visit: a day or more ago widens the seven days to it */
  since?: Date | undefined
  all?: boolean | undefined
  seen?: boolean | undefined
  /** absent, no entry has a picture */
  keptPicture?: KeptPicture | undefined
  /** the read token: a work repository's entries keep no words */
  redact?: boolean | undefined
}

const DAY_MS = 86_400_000
const HIDDEN = 'Item of a work repository.'
const DOCUMENT_ORDER: Partial<Record<Shelf.DocumentKind, number>> = { plan: 0, pictures: 1, study: 2 }
/**
 * The order the entries are taken in: what changes what a person sees (what he can open and try, a finished plan, what
 * answers him, the other results), then documents to read, then upkeep, then dependency updates (`dependency-only.ts`).
 */
const RANK = { try: 0, plan: 1, answer: 2, result: 3, document: 4, upkeep: 5, dependency: 6 } as const
/** The finders whose findings keep things in order: nothing new to see. */
const UPKEEP_FINDERS: ReadonlySet<string> = new Set(['alerts', 'hygiene', 'basalt'])
type Rank = (typeof RANK)[keyof typeof RANK]
/** Plans that are housekeeping: a finished one is nothing to look at. */
const HOUSEKEEPING = /^(sweep|upkeep)(-|$)/
/** An address of the web that he can open from any of his devices: not one of the host that built it. */
const OPENABLE = /^https?:\/\/(?!(localhost|127\.|0\.0\.0\.0|\[::1\]))/i
/** A page of the code itself: he can read the change there, not try it. */
const CODE_PAGE = /^https?:\/\/[^?#]*\/(commits?|compare|pull|merge_requests)\/[^/?#]/i

interface Candidate extends Omit<LookAtEntry, 'at' | 'picture'> {
  at: Date
  rank: Rank
  /** not listed as new: what he opened of it still stands under `seen` */
  quiet?: boolean
  /** when he last opened it; null: never */
  openedAt: Date | null
  /** the order among documents */
  order: number
  work: boolean
  /** the version bump it is, which equal ones are folded by */
  bump?: string | null
  /** the Issue whose kept picture stands for it, and the name the ship stated */
  shot: { issue: string; name: string } | null
}

const issuePath = (id: string): string => `/issues/${id.replace('issue_', '')}`

const ShipRow = z.object({
  issue_id: z.string(),
  at: z.date(),
  repo: z.string(),
  title: z.string(),
  name: z.string().nullable(),
  plan: z.string().nullable(),
  picture: z.string().nullable(),
  look: z.string().nullable(),
  seen_by: z.string().nullable(),
  result: z.string().nullable(),
  marks: z.number().int(),
  applied: z.number().int(),
})

const marksLine = (marks: number, applied: number): string => {
  if (applied === 0) return marks === 1 ? 'Your mark is answered' : `Your ${marks} marks are answered`
  if (applied < marks) return `${applied} of your ${marks} marks are fixed`
  if (marks === 1) return 'Your mark is fixed'
  return marks === 2 ? 'Both your marks are fixed' : `All ${marks} of your marks are fixed`
}

/** The ships that answer a mark of his, or carry a picture he or a user can see. */
async function ships(sql: SQL, from: Date, to: Date): Promise<z.infer<typeof ShipRow>[]> {
  const rows: unknown[] = await sql`
    SELECT s.issue_id, s.at, i.repo, i.title, i.name, issue_plan.plan,
      NULLIF(s.payload->>'picture', '') AS picture, NULLIF(s.payload->>'look', '') AS look,
      s.payload->>'seenBy' AS seen_by, m.marks, m.applied,
      (SELECT e.payload->>'result' FROM factory.issue_events e
        WHERE e.issue_id = s.issue_id AND e.kind = 'shipped' AND e.result = 'applied' AND e.at <= ${to}
          AND e.payload->>'result' <> ''
        ORDER BY e.version DESC LIMIT 1) AS result
    FROM (SELECT DISTINCT ON (issue_id) issue_id, at, payload FROM factory.issue_events
      WHERE kind = 'shipped' AND result = 'applied' AND at >= ${from} AND at <= ${to}
      ORDER BY issue_id, version DESC) s
    JOIN factory.issues i ON i.id = s.issue_id
    JOIN ${issuePlanRows(sql)} ON issue_plan.issue_id = s.issue_id
    CROSS JOIN LATERAL (SELECT
        count(*) FILTER (WHERE disposition IS NOT NULL AND answered_at <= ${to})::int AS marks,
        count(*) FILTER (WHERE disposition = 'applied' AND answered_at <= ${to})::int AS applied
      FROM factory.marks WHERE issue_id = s.issue_id AND sent_at <= ${to}) m
    WHERE m.marks > 0 OR (s.payload->>'picture' <> '' AND s.payload->>'seenBy' IN ('him', 'others'))`
  return rows.map((row) => ShipRow.parse(row))
}

const DocumentRow = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  issue_id: z.string().nullable(),
  repo: z.string().nullable(),
  plan: z.string().nullable(),
  created_at: z.date(),
  asked: z.boolean(),
  collected: z.boolean(),
  owner_commented: z.boolean(),
  sentence: z.string().nullable(),
  words: z.number().int().nullable(),
  revision: z.number().int().nullable(),
  revised_at: z.date().nullable(),
  opened_at: z.date().nullable(),
  answered: z.number().int(),
  answered_at: z.date().nullable(),
})
type DocumentRow = z.infer<typeof DocumentRow>

/** The documents created since `from`, and those whose comments of his were answered since. */
async function documents(sql: SQL, from: Date, to: Date): Promise<DocumentRow[]> {
  const rows: unknown[] = await sql`
    WITH answered AS (
      SELECT artifact_id, count(*) FILTER (WHERE disposition IS NOT NULL AND disposed_at <= ${to})::int AS answered,
        max(disposed_at) FILTER (WHERE disposed_at <= ${to}) AS answered_at
      FROM factory.annotations WHERE author = 'owner' GROUP BY artifact_id)
    SELECT a.id, a.kind, a.title, a.issue_id, COALESCE(a.repo, i.repo) AS repo, a.created_at,
      (SELECT p.plan FROM factory.artifact_plans p WHERE p.artifact_id = a.id AND p.at <= ${to} ORDER BY p.at, p.plan LIMIT 1) AS plan,
      a.comments_by IS NOT NULL AS asked, a.collection_id IS NOT NULL AS collected,
      EXISTS (SELECT 1 FROM factory.annotations n WHERE n.artifact_id = a.id AND n.author = 'owner' AND n.at <= ${to}) AS owner_commented,
      t.sentence, t.words, r.n AS revision, r.created_at AS revised_at, s.opened_at,
      COALESCE(n.answered, 0) AS answered, n.answered_at
    FROM factory.artifacts a
    LEFT JOIN factory.issues i ON i.id = a.issue_id
    LEFT JOIN factory.artifact_collections c ON c.id = a.collection_id
    LEFT JOIN factory.artifact_texts t ON t.artifact_id = a.id
    LEFT JOIN factory.artifact_standing s ON s.subject_id = a.id
    LEFT JOIN answered n ON n.artifact_id = a.id
    LEFT JOIN LATERAL (SELECT r.n, r.created_at FROM factory.artifact_revisions r
      WHERE r.artifact_id = a.id AND r.created_at <= ${to} ORDER BY r.n DESC LIMIT 1) r ON true
    WHERE a.kind IN ('report', 'concept') AND (a.retired_at IS NULL OR a.retired_at > ${to}) AND a.created_at <= ${to}
      -- a page of a collection never counts; its lead page stands for it
      AND (a.collection_id IS NULL OR c.lead_artifact_id = a.id)
      AND (a.created_at >= ${from} OR n.answered_at >= ${from})`
  return rows.map((row) => DocumentRow.parse(row))
}

const VERSIONS = ['Second', 'Third', 'Fourth', 'Fifth']

const versionLine = (revision: number, answered: number): string => {
  const version = VERSIONS[revision - 2] ? `${VERSIONS[revision - 2]} version` : `Version ${revision}`
  return `${version}, ${answered} ${answered === 1 ? 'comment' : 'comments'} answered`
}

const PlanRef = z.object({ plan: z.string().nullable() })
const MemberRow = z.object({
  id: z.string(),
  measured: z.unknown(),
  picture: z.string().nullable(),
  shipped_at: z.date().nullable(),
})

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

interface Context {
  from: Date
  to: Date
  products: Products
  open: ReadonlySet<string>
  isWork: (repo: string | null) => boolean
}

/** The plans that finished since `from` and have a figure or a picture; measured issues are no document. */
async function finishedPlans(
  sql: SQL,
  { from, to, products, open }: Context,
  documentPlans: readonly string[],
): Promise<{
  cards: Candidate[]
  names: ReadonlyMap<string, { name: string; product: string }>
  measured: ReadonlySet<string>
  shipped: readonly string[]
}> {
  const rows: unknown[] = await sql`
    SELECT issue_plan.plan FROM factory.issue_events e
    JOIN ${issuePlanRows(sql)} ON issue_plan.issue_id = e.issue_id
    WHERE e.kind IN ('shipped', 'closed') AND e.result = 'applied' AND e.at >= ${from} AND e.at <= ${to}
    UNION
    SELECT plan_id FROM factory.plan_events WHERE kind = 'closed' AND at >= ${from} AND at <= ${to}`
  const recent = rows.flatMap((row) => PlanRef.parse(row).plan ?? [])
  const wanted = [...new Set([...recent, ...documentPlans])]
  const sources = await readPlanSources(sql, wanted, { now: to, products, open })
  const over = [...sources.plans].filter(
    ([, plan]) => plan.state === 'over' && plan.overSince !== null && plan.overSince >= from && plan.overSince <= to,
  )
  const ids = over.flatMap(([ref]) => sources.members.get(ref) ?? [])
  const members: unknown[] =
    ids.length === 0
      ? []
      : await sql`
          SELECT i.id,
            (SELECT e.payload->'measured' FROM factory.issue_events e
              WHERE e.issue_id = i.id AND e.result = 'applied' AND e.kind IN ('shipped', 'closed')
                AND e.payload->'measured' IS NOT NULL ORDER BY e.version DESC LIMIT 1) AS measured,
            s.picture, s.at AS shipped_at
          FROM factory.issues i
          LEFT JOIN LATERAL (SELECT NULLIF(e.payload->>'picture', '') AS picture, e.at FROM factory.issue_events e
            WHERE e.issue_id = i.id AND e.result = 'applied' AND e.kind = 'shipped' AND e.payload->>'picture' <> ''
            ORDER BY e.version DESC LIMIT 1) s ON true
          WHERE i.id IN ${sql(ids)}`
  const byId = new Map(members.map((row) => MemberRow.parse(row)).map((row) => [row.id, row]))
  const cards = over.map(([ref, plan]): Candidate => {
    const own = (sources.members.get(ref) ?? []).flatMap((id) => byId.get(id) ?? [])
    const figures = own.flatMap((row) => {
      const parsed = Measured.safeParse(json(row.measured))
      return parsed.success ? parsed.data : []
    })
    const [shot] = own
      .flatMap((row) =>
        row.picture && row.shipped_at ? [{ issue: row.id, name: row.picture, at: row.shipped_at }] : [],
      )
      .sort((a, b) => b.at.getTime() - a.at.getTime())
    const [project = '', folder = ''] = ref.split('/')
    return {
      quiet: HOUSEKEEPING.test(folder) || (figures.length === 0 && !shot),
      id: ref,
      kind: 'plan',
      rank: RANK.plan,
      product: plan.product,
      plan: ref,
      title: plain(plan.name, 120),
      short: shortOf(null, plan.name),
      line: plain(plan.outcome ?? plan.name, 160),
      at: plan.overSince as Date,
      openedAt: null,
      order: 0,
      address: `/products/${ref.replace('/', '/plans/')}`,
      look: null,
      minutes: null,
      work: !open.has(project),
      shot: shot ? { issue: shot.issue, name: shot.name } : null,
    }
  })
  const names = new Map([...sources.plans].map(([ref, plan]) => [ref, { name: plan.name, product: plan.product }]))
  return { cards, names, measured: sources.measured, shipped: recent }
}

/** A ship's candidate: upkeep, else a result to try, else what answers him, else a result to see. */
function shipCandidate(
  row: z.infer<typeof ShipRow>,
  { products, isWork }: Context,
  names: ReadonlyMap<string, { name: string; product: string }>,
  { upkeep, dependency }: { upkeep: boolean; dependency: boolean },
): Candidate {
  const plan = row.plan === null ? undefined : names.get(row.plan)
  const product = plan?.product ?? products.productOf(row.repo)
  const seen = row.seen_by === 'him' || row.seen_by === 'others'
  const tries =
    seen && row.picture !== null && row.look !== null && OPENABLE.test(row.look) && !CODE_PAGE.test(row.look)
  const answers = !tries && row.marks > 0
  const work = isWork(row.repo)
  const bump = bumpKey(row.title)
  const housekeeping = HOUSEKEEPING.test(row.plan?.split('/')[1] ?? '')
  // what answers a mark of his is his, whatever kind of change carried it
  const unmarked = row.marks === 0
  const last = unmarked && (housekeeping || upkeep)
  return {
    bump: work || row.marks > 0 ? null : bump,
    id: row.issue_id,
    kind: answers ? 'answer' : 'result',
    rank:
      unmarked && dependency
        ? RANK.dependency
        : last
          ? RANK.upkeep
          : tries
            ? RANK.try
            : answers
              ? RANK.answer
              : RANK.result,
    product,
    plan: row.plan,
    // of no plan, the sentence is the only name the thing has: a product's name says nothing to try, a sweep's less
    ...(!housekeeping && plan?.name ? namedChange(null, plan.name, null) : namedChange(row.name, row.title, row.repo)),
    // the ship's sentence of what there is now; none where it said none
    line: answers ? marksLine(row.marks, row.applied) : plain(row.result ?? '', 160),
    at: row.at,
    openedAt: null,
    order: 0,
    address: issuePath(row.issue_id),
    look: row.look,
    minutes: null,
    work,
    shot: row.picture ? { issue: row.issue_id, name: row.picture } : null,
  }
}

/** A document's candidate: a new version that answers his comments, else a new one of a plan; null: neither. */
function documentCandidate(
  row: DocumentRow,
  { from, to, products, isWork }: Context,
  names: ReadonlyMap<string, { name: string; product: string }>,
  { shelf, measured }: { shelf: typeof Shelf; measured: ReadonlySet<string> },
): Candidate | null {
  const product =
    (row.plan === null ? undefined : names.get(row.plan)?.product) ??
    (row.repo === null ? null : products.productOf(row.repo))
  const base = {
    id: row.id,
    product,
    plan: row.plan,
    title: changeTitle(row.title),
    short: shortOf(null, row.title),
    openedAt: row.opened_at,
    address: `/artifacts/${row.id}`,
    look: null,
    minutes: row.words === null ? null : shelf.minutesOf(row.words),
    work: isWork(row.repo),
    shot: null,
  }
  const revision = row.revision ?? 1
  if (row.answered > 0 && revision > 1 && row.answered_at !== null) {
    const at = new Date(Math.max(row.answered_at.getTime(), row.revised_at?.getTime() ?? 0))
    // an old answer is no news, and the document it answered is not a new one either
    const quiet = to.getTime() - row.answered_at.getTime() > LOOK_AT_ANSWER_DAYS * DAY_MS
    if (at >= from)
      return {
        ...base,
        kind: 'answer',
        rank: RANK.document,
        line: versionLine(revision, row.answered),
        at,
        // before the new documents: it answers him
        order: -1,
        quiet,
      }
  }
  if (row.plan === null || row.created_at < from) return null
  if (row.issue_id !== null && !row.collected && measured.has(row.issue_id) && !row.asked && !row.owner_commented)
    return null
  const artifact = {
    kind: row.kind,
    title: row.title,
    issueId: row.issue_id,
    asked: row.asked,
    ownerCommented: row.owner_commented,
    collected: row.collected,
  }
  const order = shelf.isDocument(artifact) ? DOCUMENT_ORDER[shelf.kindOf(artifact)] : undefined
  if (order === undefined) return null
  return {
    ...base,
    kind: 'document',
    rank: RANK.document,
    line: plain(row.sentence ?? row.title, 160),
    at: row.created_at,
    order,
  }
}

const LookedRow = z.object({ subject: z.string(), at: z.date(), not_useful: z.boolean() })

async function withLooks(sql: SQL, candidates: readonly Candidate[]): Promise<Candidate[]> {
  const subjects = candidates.map((one) => one.id)
  if (subjects.length === 0) return []
  // "not useful" is a look too: it leaves the list and stands under `seen`, where it can be taken back
  const rows: unknown[] = await sql`
    SELECT subject, at, false AS not_useful FROM factory.looked WHERE subject IN ${sql(subjects)}
    UNION ALL SELECT subject, at, true FROM factory.not_useful WHERE subject IN ${sql(subjects)}`
  const marks = rows.map((row) => LookedRow.parse(row))
  // a document has its own time beside this one: the latest says when he opened it
  const later = (a: Date | null, b: Date): Date => (!a || b > a ? b : a)
  return candidates.map((one) => {
    const own = marks.filter((mark) => mark.subject === one.id)
    return {
      ...one,
      openedAt: own.reduce((at, mark) => later(at, mark.at), one.openedAt),
      ...(own.some((mark) => mark.not_useful) ? { notUseful: true } : {}),
    }
  })
}

/** Equal version bumps as one candidate: its newest with a picture stands for them, and a newer one makes it news again. */
function folded(candidates: readonly Candidate[]): Candidate[] {
  const bumps = foldBumps(candidates, {
    key: (one) => one.bump ?? null,
    id: (one) => one.id,
    at: (one) => one.at.getTime(),
    product: (one) => one.product,
    pictured: (one) => one.shot !== null,
  })
  return bumps.map(({ stands, newest, members: of, title }) => {
    if (title === null) return stands
    const members = of.map((one) => ({
      issue: one.id as IssueId,
      product: one.product,
      look: one.look,
      at: one.at.toISOString(),
    }))
    const opened = of.flatMap((one) => one.openedAt?.getTime() ?? [])
    return {
      ...stands,
      title,
      short: shortOf(null, title),
      line: of.find((one) => one.line !== '' && one.line !== one.title)?.line ?? '',
      members,
      product: new Set(members.map((member) => member.product)).size > 1 ? null : stands.product,
      // of one plan, it still counts as that plan's one entry
      plan: of.every((one) => one.plan === stands.plan) ? stands.plan : null,
      at: newest.at,
      openedAt: opened.length === 0 ? null : new Date(Math.max(...opened)),
      quiet: of.every((one) => one.quiet === true),
    }
  })
}

const isOpened = (one: Candidate, to: Date): boolean =>
  one.openedAt !== null && one.openedAt <= to && one.openedAt >= one.at

const byRank = (a: Candidate, b: Candidate): number =>
  a.rank - b.rank || a.order - b.order || b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id)

/** One a plan (or the thing itself, of none): nothing at or before what he opened last there, then the highest rank. */
function fresh(candidates: readonly Candidate[], to: Date): Candidate[] {
  const groups = new Map<string, Candidate[]>()
  for (const one of candidates) {
    const key = one.plan ?? one.id
    groups.set(key, [...(groups.get(key) ?? []), one])
  }
  return [...groups.values()].flatMap((group) => {
    const seenTo = Math.max(0, ...group.filter((one) => isOpened(one, to)).map((one) => one.at.getTime()))
    const [best] = group.filter((one) => !one.quiet && !isOpened(one, to) && one.at.getTime() > seenTo).sort(byRank)
    return best ? [best] : []
  })
}

async function entryOf(one: Candidate, options: LookAtOptions): Promise<LookAtEntry> {
  const { at, openedAt: _openedAt, order: _order, rank: _rank, quiet: _quiet, bump: _bump, work, shot, ...entry } = one
  if (work && options.redact) {
    // a plan's ref and address carry the work project's name and the plan's
    const named = entry.kind === 'plan' ? { id: 'work-plan', address: '/' } : {}
    return {
      ...entry,
      ...named,
      plan: null,
      product: null,
      title: HIDDEN,
      short: HIDDEN,
      line: '',
      look: null,
      picture: null,
      at: at.toISOString(),
    }
  }
  const kept = shot !== null && options.keptPicture !== undefined && (await options.keptPicture(shot.name))
  return {
    ...entry,
    line: lineBeside(entry.line, entry.title),
    picture: shot && kept ? `/v1${issuePath(shot.issue)}/picture` : null,
    at: at.toISOString(),
  }
}

export async function readLookAt(sql: SQL, options: LookAtOptions): Promise<LookAtModel> {
  const to = options.at ?? options.now
  const days = (n: number): Date => new Date(to.getTime() - n * DAY_MS)
  const week = days(LOOK_AT_DAYS)
  const away = options.since && options.since <= days(1) ? options.since : week
  const newFrom = new Date(Math.max(days(LOOK_AT_SINCE_MAX_DAYS).getTime(), Math.min(week.getTime(), away.getTime())))
  // what he opened within seven days may itself have been seven days old then
  const from = options.seen ? days(2 * LOOK_AT_DAYS) : newFrom

  const projects = await loadProjects(sql)
  const open = new Set(projects.filter((project) => !project.work).map((project) => project.name))
  const products = productsOf(options.productsFile, { order: [], of: () => 'Other' }, projects)
  const context: Context = { from, to, products, open, isWork: (repo) => repo === null || products.isWork(repo) }

  const [shipRows, documentRows] = await requestPart('look-at.rows', () =>
    Promise.all([ships(sql, from, to), documents(sql, from, to)]),
  )
  const planned = [...shipRows, ...documentRows].flatMap((row) => row.plan ?? [])
  const { cards, names, measured } = await requestPart('look-at.plans', () => finishedPlans(sql, context, planned))
  const shipIds = shipRows.map((row) => row.issue_id as IssueId)
  const classOf = await requestPart('look-at.classes', () => shipClassOf(sql, shipIds))
  const dependencies = await dependencyOnly(
    sql,
    shipRows.map((row) => ({ id: row.issue_id, title: row.title })),
  )
  const candidates = folded(
    await withLooks(sql, [
      ...shipRows.map((row) => {
        const shipped = classOf(row.issue_id)
        return shipCandidate(row, context, names, {
          upkeep: !shipped.planned && UPKEEP_FINDERS.has(shipped.upkeep),
          dependency: dependencies.has(row.issue_id),
        })
      }),
      ...documentRows.flatMap(
        (row) => documentCandidate(row, context, names, { shelf: options.shelf, measured }) ?? [],
      ),
      ...cards,
    ]),
  )

  const listed = options.seen
    ? candidates
        .filter((one) => isOpened(one, to) && (one.openedAt as Date) >= week)
        .sort((a, b) => (b.openedAt as Date).getTime() - (a.openedAt as Date).getTime())
    : fresh(candidates, to).sort(byRank)
  const taken =
    options.seen || options.all
      ? options.seen
        ? listed
        : listed.toSorted((a, b) => b.at.getTime() - a.at.getTime())
      : listed.slice(0, LOOK_AT_FIVE)
  return {
    at: to.toISOString(),
    entries: await requestPart('look-at.entries', () => Promise.all(taken.map((one) => entryOf(one, options)))),
    more: listed.length - taken.length,
    minutes: listed.reduce((sum, one) => sum + (one.minutes ?? 0), 0),
  }
}
