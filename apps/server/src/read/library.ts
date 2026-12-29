import {
  LEAD_ACTIVE_ISSUE_STATES,
  type LibraryDocument,
  type LibraryModel,
  type LibraryPlan,
  PLAN_SHIPPED_OUTCOMES,
} from '@software-factory/contract'
import { PLAN_EVENT_KINDS, STATUS_AFTER } from '../kernel/plan-status.ts'
import type { SQL } from 'bun'
import * as z from 'zod'
import type * as Shelf from '../domains/checkpoints/shelf.ts'
import { planStateOf, type PlanStateRow } from '../kernel/plan-state.ts'
import { readSessionFacts } from './artifact-writers.ts'
import { reviewAtOwner } from './at-owner.ts'
import { type Products, productOfStored, productsOf } from './products.ts'
import { readLater } from './plan-later.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { loadProjects } from './project-page.ts'
import { shortNameOf } from './short-name.ts'

/**
 * The library (`read library`): every live document with what the list shows of it, placed by the rules of `shelf`, the
 * plans it stands under with their state off their rows alone (no live chain: the roadmap's read takes seconds, this one
 * answers a page). Read-only SQL; no file is read.
 */

const AGAIN = 4
/** A comment of his that is answered stays on the list this long, so that he sees what became of it. */
const COMMENT_SHOWN_MS = 14 * 86_400_000
const FILE_PLAN = 'plan.yaml'
const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)
const UNDER_WAY: ReadonlySet<string> = new Set([...LEAD_ACTIVE_ISSUE_STATES, 'queued'])

const ArtifactRow = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  issue_id: z.string().nullable(),
  repo: z.string().nullable(),
  plan_product: z.string().nullable(),
  collection_id: z.string().nullable(),
  lead: z.boolean().nullable(),
  /** its collection names a lead page */
  has_lead: z.boolean(),
  pinned: z.boolean(),
  created_at: z.date(),
  comments_by: z.date().nullable(),
  awaits_verdict: z.boolean(),
  sentence: z.string().nullable(),
  words: z.number().int().nullable(),
  plan_steps: z.number().int().nullable(),
  revision: z.number().int().nullable(),
  revised_at: z.date().nullable(),
  session: z.string().nullable(),
  opened_at: z.date().nullable(),
  seen_at: z.date().nullable(),
  revision_seen: z.number().int().nullable(),
  /** he marked this page as new again, whatever its collection's mark says */
  unread: z.boolean(),
  /** his mark on the collection it is a page of */
  collection_seen_at: z.date().nullable(),
  owner_commented: z.boolean(),
  unanswered: z.number().int(),
  unanswered_since: z.date().nullable(),
  commented_at: z.date().nullable(),
  answered_at: z.date().nullable(),
  applied: z.number().int(),
  deferred: z.number().int(),
  declined: z.number().int(),
  plans: z
    .array(z.object({ plan: z.string(), how: z.enum(['stated', 'issue', 'named', 'session', 'title']) }))
    .nullable(),
})
type ArtifactRow = z.infer<typeof ArtifactRow>

/** `answeredSince`: the answered comments counted are those answered from then on. */
const artifactRows = async (sql: SQL, answeredSince: Date, kinds: string[]): Promise<ArtifactRow[]> => {
  const rows: unknown[] = await sql`
    SELECT a.id, a.kind, a.title, a.issue_id, COALESCE(a.repo, i.repo) AS repo, a.plan_product, a.collection_id,
      c.lead_artifact_id = a.id AS lead, c.lead_artifact_id IS NOT NULL AS has_lead,
      c.pinned_at IS NOT NULL AS pinned, a.created_at, a.comments_by,
      -- the review Needs you shows him (needs.ts): the artifact the Issue's wait holds, not yet judged
      COALESCE(a.kind = 'concept' AND e.wait->'holds'->>'id' = a.id AND ${reviewAtOwner(sql)}, false) AS awaits_verdict,
      t.sentence, t.words, t.plan_steps, r.n AS revision, r.created_at AS revised_at, r.filer->>'session' AS session,
      s.opened_at, s.seen_at, s.revision_seen, cs.seen_at AS collection_seen_at,
      EXISTS (SELECT 1 FROM factory.artifact_seen u WHERE u.subject_id = a.id AND u.unread_at IS NOT NULL) AS unread,
      COALESCE(n.owner_commented, false) AS owner_commented, COALESCE(n.unanswered, 0) AS unanswered,
      n.unanswered_since, n.commented_at, n.answered_at, COALESCE(n.applied, 0) AS applied, COALESCE(n.deferred, 0) AS deferred,
      COALESCE(n.declined, 0) AS declined,
      (SELECT json_agg(json_build_object('plan', p.plan, 'how', p.how) ORDER BY p.at, p.plan)
        FROM factory.artifact_plans p WHERE p.artifact_id = a.id) AS plans
    FROM factory.artifacts a
    LEFT JOIN factory.issues i ON i.id = a.issue_id
    LEFT JOIN LATERAL (SELECT x.wait FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1) e
      ON i.state = 'waiting' AND i.wait_reason = 'review'
    LEFT JOIN factory.artifact_collections c ON c.id = a.collection_id
    LEFT JOIN factory.artifact_texts t ON t.artifact_id = a.id
    LEFT JOIN factory.artifact_seen s ON s.subject_id = a.id AND s.unread_at IS NULL
    LEFT JOIN factory.artifact_seen cs ON cs.subject_id = a.collection_id AND cs.unread_at IS NULL
    LEFT JOIN LATERAL (SELECT r.n, r.created_at, r.filer FROM factory.artifact_revisions r
      WHERE r.artifact_id = a.id ORDER BY r.n DESC LIMIT 1) r ON true
    LEFT JOIN (SELECT artifact_id, true AS owner_commented,
        count(*) FILTER (WHERE disposition IS NULL)::int AS unanswered,
        min(at) FILTER (WHERE disposition IS NULL) AS unanswered_since, max(at) AS commented_at,
        max(disposed_at) AS answered_at,
        count(*) FILTER (WHERE disposition = 'applied' AND disposed_at > ${answeredSince})::int AS applied,
        count(*) FILTER (WHERE disposition = 'deferred' AND disposed_at > ${answeredSince})::int AS deferred,
        count(*) FILTER (WHERE disposition = 'declined' AND disposed_at > ${answeredSince})::int AS declined
      FROM factory.annotations WHERE author = 'owner' GROUP BY artifact_id) n ON n.artifact_id = a.id
    WHERE a.kind IN ${sql(kinds)} AND a.retired_at IS NULL`
  return rows.map((row) => ArtifactRow.parse(row))
}

const latest = (...dates: (Date | null)[]): Date => new Date(Math.max(0, ...dates.map((date) => date?.getTime() ?? 0)))

const asked = (row: ArtifactRow): boolean => (row.comments_by !== null && row.seen_at === null) || row.awaits_verdict

/** Opened or seen (a mark from before opens were counted): what was written since is changed. */
function changedSince(row: ArtifactRow): boolean {
  const opened = row.opened_at ?? row.seen_at
  if (opened === null) return false
  if (row.revision_seen !== null) return (row.revision ?? 0) > row.revision_seen
  return (row.revised_at ?? row.created_at) > opened
}

/** Whether he opened the document (any page, or its collection), and whether a page is newer than that look. */
function markOf(pages: readonly ArtifactRow[]): LibraryDocument['mark'] {
  const looks = pages.flatMap((p) => [p.opened_at, p.seen_at, p.collection_seen_at]).filter((at) => at !== null)
  if (looks.length === 0 || pages.some((p) => p.unread)) return 'new'
  const last = latest(...looks)
  // a page he never opened itself counts from his last look at the document: added or revised since
  const changed = pages.some((p) =>
    p.opened_at === null && p.seen_at === null ? (p.revised_at ?? p.created_at) > last : changedSince(p),
  )
  return changed ? 'changed' : null
}

/**
 * A collection with a lead page is one document: that page (the newest, should it be retired), with what any of its pages
 * holds. One without a lead is only a shelf of documents, each listed on its own.
 */
interface Entry {
  page: ArtifactRow
  pages: ArtifactRow[]
}

const entriesOf = (rows: readonly ArtifactRow[]): Entry[] => {
  const grouped = new Map<string, ArtifactRow[]>()
  for (const row of rows) {
    const key = (row.has_lead ? row.collection_id : null) ?? row.id
    grouped.set(key, [...(grouped.get(key) ?? []), row])
  }
  return [...grouped.values()].map((pages) => ({
    page: pages.find((page) => page.lead) ?? pages.reduce((a, b) => (b.created_at > a.created_at ? b : a)),
    pages,
  }))
}

interface PlanFacts {
  name: string
  product: string
  state: NonNullable<LibraryPlan['state']>
  /** what the plan is for, in its words: its outcome, else its title; null: neither is stored */
  outcome: string | null
  built: number
  total: number
  overSince: Date | null
}

const PlanRecord = z.object({
  id: z.string(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  about: z.unknown(),
  outcome: z.string().nullable(),
})
const EventRow = z.object({ plan_id: z.string(), kind: z.enum(PLAN_EVENT_KINDS), at: z.date() })
const StepRow = z.object({
  plan: z.string(),
  key: z.string().nullable(),
  open: z.boolean(),
  measures: z.boolean(),
  issue: z.string().nullable(),
})
const IssueRow = z.object({
  id: z.string(),
  // null for an Issue a row only names: it was never filed into the plan
  plan: z.string().nullable(),
  state: z.string(),
  outcome: z.string().nullable(),
  closed_at: z.date().nullable(),
})

interface PlanSources {
  plans: ReadonlyMap<string, PlanFacts>
  /** the Issues of the plan rows that read a figure */
  measured: ReadonlySet<string>
  /** every Issue of each plan: those filed into it and those its rows name */
  members: ReadonlyMap<string, readonly string[]>
}

/** The plans given, off their rows and Issues; a plan the server holds no row, file or Issue of is left out. */
export async function readPlanSources(
  sql: SQL,
  wanted: readonly string[],
  { now, products, open }: { now: Date; products: Products; open: ReadonlySet<string> },
): Promise<PlanSources> {
  if (wanted.length === 0) return { plans: new Map(), measured: new Set(), members: new Map() }
  const ids = sql([...wanted])
  const [later, records, events, steps] = await Promise.all([
    readLater(sql),
    sql`SELECT id, title, name, about, outcome FROM factory.plans WHERE id IN ${ids}` as Promise<unknown[]>,
    sql`SELECT DISTINCT ON (plan_id) plan_id, kind, at FROM factory.plan_events WHERE kind <> 'ranked' AND plan_id IN ${ids}
      ORDER BY plan_id, id DESC` as Promise<unknown[]>,
    sql`SELECT r.project || '/' || r.plan AS plan, r.key, r.open,
        r.head->>'measures' IS NOT NULL OR split_part(COALESCE(r.head->>'template', ''), '@', 1) = 'read' AS measures,
        COALESCE(f.issue_id, 'issue_' || NULLIF(regexp_replace(COALESCE(r.head->>'issue', ''), '\\D', '', 'g'), '')) AS issue
      FROM factory.plan_rows r
      LEFT JOIN factory.planning_filed_rows f ON f.project = r.project AND f.row_key = r.key
      -- as servedFolderRows lists them: a removed open row is pruned, not built
      WHERE r.project || '/' || r.plan IN ${ids} AND (r.open OR r.path LIKE '%/done/%')` as Promise<unknown[]>,
  ])
  const rows = steps.map((row) => StepRow.parse(row))
  const rowIssues = [...new Set(rows.flatMap((row) => row.issue ?? []))]
  const issueRows: unknown[] = await sql`
    SELECT * FROM (
      SELECT i.id, i.state, ${sql.unsafe(PLAN_OUTCOME_SQL)} AS outcome, i.closed_at,
        COALESCE(i.plan, f.plan, r.project || '/' || r.plan, f.project || '/' || ${FILE_PLAN}) AS plan
      FROM factory.issues i
      LEFT JOIN factory.planning_filed_rows f ON f.issue_id = i.id
      LEFT JOIN factory.plan_rows r ON r.project = f.project AND r.key = f.row_key AND r.plan <> ''
    ) x WHERE x.plan IN ${ids}${rowIssues.length > 0 ? sql` OR x.id IN ${sql(rowIssues)}` : sql``}`
  const issues = issueRows.flatMap((raw) => {
    const parsed = IssueRow.safeParse(raw)
    return parsed.success ? [parsed.data] : []
  })
  const byIssue = new Map(issues.map((issue) => [issue.id, issue] as const))
  const stored = new Map(records.map((row) => PlanRecord.parse(row)).map((row) => [row.id, row] as const))
  const lastEvent = new Map(events.map((row) => EventRow.parse(row)).map((row) => [row.plan_id, row] as const))

  const plans = new Map<string, PlanFacts>()
  const held = new Map<string, readonly string[]>()
  for (const plan of wanted) {
    const own = rows.filter((row) => row.plan === plan)
    held.set(plan, [
      ...new Set([
        ...own.flatMap((row) => (row.issue && byIssue.has(row.issue) ? [row.issue] : [])),
        ...issues.flatMap((issue) => (issue.plan === plan ? [issue.id] : [])),
      ]),
    ])
    // a plan with no row file (a `plan.yaml`) is its Issues
    const members =
      own.length > 0
        ? own.map((row) => {
            const issue = row.issue ? byIssue.get(row.issue) : undefined
            return { measurement: row.measures, issue, open: issue ? issue.state !== 'closed' : row.open }
          })
        : issues
            .filter((issue) => issue.plan === plan)
            .map((issue) => ({ measurement: false, issue, open: issue.state !== 'closed' }))
    const record = stored.get(plan)
    const event = lastEvent.get(plan)
    if (!record && members.length === 0) continue
    const counted = members.filter(
      ({ open: isOpen, issue }) => isOpen || !issue || issue.outcome === null || SHIPPED.has(issue.outcome),
    )
    const build = counted.filter((row) => !row.measurement)
    const stateRows = counted.map((row): PlanStateRow => ({
      open: row.open,
      measurement: row.measurement,
      underway: UNDER_WAY.has(row.issue?.state ?? ''),
      holder: null,
      why: null,
      since: null,
      date: null,
      closedAt: row.issue?.closed_at ?? null,
    }))
    const closed = event?.kind === 'closed'
    const parked = !closed && (later.has(plan) || (event !== undefined && STATUS_AFTER[event.kind] === 'paused'))
    const state = closed
      ? 'over'
      : planStateOf({ now, parked: parked ? { kind: 'paused' } : null, rows: stateRows }).state
    const closes = stateRows.flatMap((row) => row.closedAt?.getTime() ?? [])
    const [project = '', folder = ''] = plan.split('/')
    const product = productOfStored(products, { about: record?.about ?? null, project, open })
    const title = folder === FILE_PLAN ? product : (record?.title ?? folder)
    plans.set(plan, {
      name: record?.name ?? shortNameOf(title, folder === FILE_PLAN ? product : folder),
      product,
      state,
      outcome: record?.outcome ?? record?.title ?? null,
      built: build.filter((row) => !row.open).length,
      total: build.length,
      // a close nobody dated (rows filed done, with no Issue) is long past
      overSince: state !== 'over' ? null : closed ? event.at : new Date(Math.max(0, ...closes)),
    })
  }
  const measured = new Set(rows.flatMap((row) => (row.measures && row.issue ? [row.issue] : [])))
  return { plans, measured, members: held }
}

/** The name, state and build rows of the plans given; a plan the server holds nothing of is left out. */
export async function readPlanStates(
  sql: SQL,
  refs: readonly string[],
  { now, productsFile }: { now: Date; productsFile: unknown },
): Promise<PlanSources['plans']> {
  const projects = await loadProjects(sql)
  const products = productsOf(productsFile, { order: [], of: () => 'Other' }, projects)
  const open = new Set(projects.filter((project) => !project.work).map((project) => project.name))
  return (await readPlanSources(sql, refs, { now, products, open })).plans
}

/** What the library and the search's product filter are both made from. */
async function readSources(sql: SQL, options: { now: Date; productsFile: unknown; specs?: boolean }) {
  const { now } = options
  const since = new Date(now.getTime() - COMMENT_SHOWN_MS)
  const [rows, specRows, projects] = await Promise.all([
    artifactRows(sql, since, ['report', 'concept']),
    options.specs ? artifactRows(sql, since, ['spec']) : [],
    loadProjects(sql),
  ])
  const products = productsOf(options.productsFile, { order: [], of: () => 'Other' }, projects)
  const open = new Set(projects.filter((project) => !project.work).map((project) => project.name))
  const entries = entriesOf(rows)
  // a spec is never a document nor a page of one: each stands alone among the agents' own
  const specs: Entry[] = specRows.map((page) => ({ page, pages: [page] }))
  const plansOf = (of: readonly Entry[]): string[] => [
    ...new Set(of.flatMap((e) => e.pages.flatMap((p) => (p.plans ?? []).map((one) => one.plan)))),
  ]
  const wanted = plansOf(entries)
  const known = new Set(wanted)
  const [{ plans: own, measured }, ofSpecs] = await Promise.all([
    readPlanSources(sql, wanted, { now, products, open }),
    // a spec's plan names its product and nothing more: what its rows measure never takes a document off the list
    readPlanSources(
      sql,
      plansOf(specs).filter((plan) => !known.has(plan)),
      { now, products, open },
    ),
  ])
  const plans = new Map([...own, ...ofSpecs.plans])

  /**
   * The products a document stands under, the one it is named by first: its plan's, then its stored product (a repo's
   * folder name is named through the product file), else its repo's, then that of every other plan one of its pages is linked to.
   */
  const standsUnder = ({ page, pages }: Entry): string[] => {
    const linked = pages.flatMap((p) => p.plans ?? []).flatMap(({ plan }) => plans.get(plan)?.product ?? [])
    // a stored plan product may be a repo's folder name (written before the product file named it): name it through the file too
    const stored = page.plan_product === null ? null : products.productOf(page.plan_product)
    const named = linked[0] ?? stored ?? (page.repo === null ? null : products.productOf(page.repo))
    return [...new Set(named === null ? linked : [named, ...linked])]
  }
  return { entries, specs, plans, measured, standsUnder }
}

/** Every artifact, each page of a collection too, to the products its document stands under. */
export async function readDocumentProducts(
  sql: SQL,
  options: { now: Date; productsFile: unknown },
): Promise<ReadonlyMap<string, readonly string[]>> {
  const { entries, standsUnder } = await readSources(sql, options)
  return new Map(
    entries.flatMap((entry) => {
      const products = standsUnder(entry)
      return entry.pages.map((page) => [page.id, products] as const)
    }),
  )
}

export async function readLibrary(
  sql: SQL,
  options: {
    now: Date
    /** `config/products.json` as read */
    productsFile: unknown
    shelf: typeof Shelf
    product?: string | undefined
    /** list the past documents by month */
    past?: boolean
    /** list the agents' own documents */
    agents?: boolean
  },
): Promise<LibraryModel> {
  const { now, shelf } = options
  const { entries, specs, plans, measured, standsUnder } = await readSources(sql, { ...options, specs: true })

  /** a lead's figure of a measure row: a line at its plan, not a document of the list */
  const isMeasurement = ({ page, pages }: Entry): boolean =>
    page.collection_id === null &&
    page.issue_id !== null &&
    measured.has(page.issue_id) &&
    !pages.some((p) => asked(p) || p.owner_commented)
  const isListed = ({ page, pages }: Entry): boolean =>
    shelf.isDocument({
      kind: page.kind,
      title: page.title,
      issueId: page.issue_id,
      asked: pages.some((p) => p.comments_by !== null),
      ownerCommented: pages.some((p) => p.owner_commented),
      collected: page.collection_id !== null,
    })

  const agentsOwn = [...entries.filter((entry) => isMeasurement(entry) || !isListed(entry)), ...specs].filter(
    (entry) => (options.product === undefined ? true : standsUnder(entry).includes(options.product)),
  )
  const sessions = [
    ...new Set([...entries, ...(options.agents ? specs : [])].flatMap((entry) => entry.page.session ?? [])),
  ]
  const facts = await readSessionFacts(sql, sessions)

  const documentOf = (entry: Entry) => {
    const { page, pages } = entry
    const under = standsUnder(entry)
    const linked = new Map(pages.flatMap((p) => p.plans ?? []).map((one) => [one.plan, one] as const))
    const openedAt = latest(...pages.map((p) => p.opened_at))
    const writtenAt = latest(...pages.map((p) => p.revised_at ?? p.created_at))
    const document: LibraryDocument = {
      id: page.id,
      title: page.title,
      kind: shelf.kindOf({ kind: page.kind, title: page.title, asked: pages.some(asked) }),
      sentence: page.sentence ?? '',
      minutes: shelf.minutesOf(page.words ?? 0),
      at: writtenAt.toISOString(),
      mark: markOf(pages),
      openedAt: openedAt.getTime() > 0 ? openedAt.toISOString() : null,
      writer: page.session ? { session: page.session, ...facts.get(page.session) } : null,
      plans: [...linked.values()],
      product: under[0] ?? null,
      writtenFor: page.plan_steps,
      pages: pages.length,
    }
    const unanswered = pages.reduce((sum, p) => sum + p.unanswered, 0)
    const pinned = pages.some((p) => p.pinned)
    const sum = (of: (p: ArtifactRow) => number): number => pages.reduce((total, p) => total + of(p), 0)
    const commentedAt = latest(...pages.map((p) => p.commented_at))
    // his comment or the answer to it, whichever came last
    const heardAt = latest(commentedAt, ...pages.map((p) => p.answered_at))
    return {
      document,
      under,
      writtenAt,
      asks: pages.some(asked),
      unanswered,
      applied: sum((p) => p.applied),
      deferred: sum((p) => p.deferred),
      declined: sum((p) => p.declined),
      commentedAt,
      heardAt,
      since: pages.flatMap((p) => p.unanswered_since ?? []).sort((a, b) => a.getTime() - b.getTime())[0],
      shelved: {
        id: document.id,
        kind: document.kind,
        writtenAt,
        touchedAt: latest(
          writtenAt,
          ...pages.flatMap((p) => [p.created_at, p.opened_at, p.seen_at, p.collection_seen_at, p.commented_at]),
        ),
        plans: [...linked.keys()].filter((plan) => plans.has(plan)),
        held: pages.some(asked) || unanswered > 0 || pinned,
      },
    }
  }

  const byProduct = ({ under }: { under: readonly string[] }): boolean =>
    options.product === undefined || under.includes(options.product)
  const newestFirst = (a: LibraryDocument, b: LibraryDocument): number =>
    b.at.localeCompare(a.at) || b.id.localeCompare(a.id)

  const all = entries.filter((entry) => !isMeasurement(entry) && isListed(entry)).map(documentOf)
  const placed = shelf.shelve(
    all.map((one) => one.shelved),
    plans,
    now,
  )
  const shown = all.filter(byProduct)

  const groups = new Map<string, LibraryPlan>()
  const groupOfPlan = (plan: string): LibraryPlan => {
    const known = plans.get(plan)
    const group = groups.get(plan) ?? {
      plan,
      name: known?.name ?? plan,
      product: known?.product ?? null,
      state: known?.state ?? null,
      built: known?.built ?? 0,
      total: known?.total ?? 0,
      documents: [],
      measurements: [],
    }
    groups.set(plan, group)
    return group
  }
  const loose = new Map<string | null, LibraryPlan>()
  const past: LibraryDocument[] = []
  for (const { document } of shown.sort((a, b) => newestFirst(a.document, b.document))) {
    const under = placed.get(document.id) ?? []
    if (under.length === 0) past.push(document)
    for (const plan of under) {
      if (plan === null) {
        const group = loose.get(document.product) ?? {
          plan: null,
          name: null,
          product: document.product,
          state: null,
          built: 0,
          total: 0,
          documents: [],
          measurements: [],
        }
        group.documents.push(document)
        loose.set(document.product, group)
      } else if (options.product === undefined || plans.get(plan)?.product === options.product) {
        groupOfPlan(plan).documents.push(document)
      }
    }
  }
  for (const { page } of entries.filter(isMeasurement)) {
    for (const { plan } of page.plans ?? []) {
      const known = plans.get(plan)
      if (!known || (options.product !== undefined && known.product !== options.product)) continue
      if (known.overSince && !groups.has(plan)) continue
      groupOfPlan(plan).measurements.push({
        id: page.id,
        title: page.title,
        sentence: page.sentence ?? '',
        at: (page.revised_at ?? page.created_at).toISOString(),
      })
    }
  }

  const newestOf = (group: LibraryPlan): string =>
    [...group.documents, ...group.measurements]
      .map((one) => one.at)
      .sort()
      .at(-1) ?? ''
  const byNewest = (a: LibraryPlan, b: LibraryPlan): number => newestOf(b).localeCompare(newestOf(a))

  const months = new Map<string, LibraryDocument[]>()
  for (const document of past) {
    const month = document.at.slice(0, 7)
    months.set(month, [...(months.get(month) ?? []), document])
  }
  return {
    at: now.toISOString(),
    again: shown
      .map((one) => one.document)
      .filter((document) => document.openedAt !== null)
      .sort((a, b) => (b.openedAt ?? '').localeCompare(a.openedAt ?? ''))
      .slice(0, AGAIN),
    current: [...[...groups.values()].sort(byNewest), ...[...loose.values()].sort(byNewest)],
    asks: shown.filter((one) => one.asks).map((one) => one.document),
    comments: shown
      .filter((one) => one.unanswered > 0 || now.getTime() - one.heardAt.getTime() < COMMENT_SHOWN_MS)
      .map((one) => ({
        id: one.document.id,
        title: one.document.title,
        count: one.unanswered,
        applied: one.applied,
        deferred: one.deferred,
        declined: one.declined,
        since: (one.since ?? one.heardAt).toISOString(),
      }))
      // the open ones first, the longest waiting on top; then what was answered, the newest first
      .sort((a, b) =>
        a.count > 0 && b.count > 0
          ? a.since.localeCompare(b.since)
          : Number(b.count > 0) - Number(a.count > 0) || b.since.localeCompare(a.since),
      ),
    products: [...new Set(all.flatMap((one) => one.document.product ?? []))].sort((a, b) => a.localeCompare(b)),
    agents: {
      count: agentsOwn.length,
      // no mark: what was written for agents is never new to him
      ...(options.agents
        ? { documents: agentsOwn.map((entry) => ({ ...documentOf(entry).document, mark: null })).sort(newestFirst) }
        : {}),
    },
    past: {
      count: past.length,
      ...(options.past
        ? {
            months: [...months]
              .map(([month, documents]) => ({ month, documents }))
              .sort((a, b) => b.month.localeCompare(a.month)),
          }
        : {}),
    },
  }
}
