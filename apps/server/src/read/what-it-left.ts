import { joinedChats } from '../adapters/postgres/joined-chats.ts'
import {
  LEFT_PICTURES,
  type LeftDocument,
  type LeftModel,
  type LeftPlan,
  Measured,
  emptyLeft,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { projectOf } from '../kernel/project-of.ts'
import { readPlanSources } from './library.ts'
import { openAsks } from './plan-closing.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { shipShown, type KeptPicture } from './ship-shown.ts'
import { isWorkRepo, type OpenProject } from './work.ts'
import { changeTitle } from './plain.ts'
import { shortOf } from './short-name.ts'
import { plain } from './words.ts'

/**
 * What a plan, an Issue or a chat left (`read left`): its pictures, the pages to open, its documents, its plans, pull
 * requests and what is left for the owner. One shape for all three, read from the record each time. Read-only SQL.
 */

export type LeftOf = { plan: string } | { issue: string } | { chat: number }

/** The address of a checkout's repo on the web (`https://github.com/<owner>/<repo>`), null where it has none. */
export type RepoWeb = (repo: string) => Promise<string | null>

const IssueRow = z.object({
  id: z.string(),
  repo: z.string(),
  title: z.string(),
  name: z.string().nullable(),
  plan: z.string().nullable(),
})
const ShipRow = z.object({ issue_id: z.string(), at: z.coerce.date(), payload: z.unknown() })
const PullRow = z.object({ issue_id: z.string(), pr: z.coerce.number().int() })
const FiguresRow = z.object({ issue_id: z.string(), measured: z.unknown() })
const DocumentRow = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(['concept', 'spec', 'report']),
  created_at: z.coerce.date(),
  words: z.number().int().nullable(),
  repo: z.string().nullable(),
})
const ChatPlanRow = z.object({ ref: z.string() })
const ChatActRow = z.object({ target: z.string() })

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)
const webAddress = (value: string): boolean => /^https?:\/\//i.test(value)

interface Scope {
  /** the plans the card names, `<project>/<plan>` */
  plans: readonly string[]
  /** its Issues; for a plan or a chat, every Issue of the plans */
  issues: readonly string[]
  /** artifacts a chat's agent wrote, beside those of the plans and Issues */
  artifacts: readonly string[]
  /** whose own documents count: an Issue's card lists the Issue's, not every one of its plan */
  documentPlans: readonly string[]
}

async function chatScope(sql: SQL, chat: number): Promise<{ plans: string[]; artifacts: string[] }> {
  const [plans, acts] = (await Promise.all([
    sql`SELECT project || '/' || plan AS ref FROM factory.thread_plans
      WHERE thread = ${chat} AND until IS NULL ORDER BY id`,
    // a join moves the plans to the target chat and leaves the acts on the joined one
    sql`WITH RECURSIVE ${joinedChats(sql, chat)}
      SELECT DISTINCT target FROM factory.thread_acts
      WHERE thread IN (SELECT thread FROM joined) AND target LIKE 'artifact\\_%'`,
  ])) as [unknown[], unknown[]]
  return {
    plans: plans.map((raw) => ChatPlanRow.parse(raw).ref),
    artifacts: acts.map((raw) => ChatActRow.parse(raw).target),
  }
}

/** The plan an Issue belongs to: as filed, else by the row it was filed from or the row that names it. */
async function planOfIssue(sql: SQL, id: string): Promise<string | null> {
  const rows: unknown[] = await sql`
    SELECT COALESCE(i.plan, f.plan, r.project || '/' || r.plan) AS ref
    FROM factory.issues i
    LEFT JOIN factory.planning_filed_rows f ON f.issue_id = i.id
    LEFT JOIN factory.plan_rows r ON r.plan <> '' AND ((r.project = f.project AND r.key = f.row_key)
      OR (r.project = i.repo AND 'issue_' || NULLIF(regexp_replace(COALESCE(r.head->>'issue', ''), '\\D', '', 'g'), '') = i.id))
    WHERE i.id = ${id} LIMIT 1`
  return z.object({ ref: z.string().nullable() }).optional().parse(rows[0])?.ref ?? null
}

export async function readLeft(
  sql: SQL,
  input: {
    of: LeftOf
    now: Date
    /** `config/products.json` as read */
    productsFile: unknown
    /** set: the reader may not hear of a work repo, so only what these projects hold is listed */
    open?: readonly OpenProject[] | undefined
    keptPicture?: KeptPicture | undefined
    repoWeb?: RepoWeb | undefined
    minutesOf: (words: number) => number
  },
): Promise<LeftModel> {
  const { of, now, open } = input
  const hidden = (repo: string | null): boolean => open !== undefined && (repo === null || isWorkRepo(repo, open))
  const projects = await loadProjects(sql)

  let wanted: string[] = []
  let artifacts: string[] = []
  if ('plan' in of) wanted = [of.plan]
  else if ('chat' in of) ({ plans: wanted, artifacts } = await chatScope(sql, of.chat))
  else {
    const own = await planOfIssue(sql, of.issue)
    wanted = own === null ? [] : [own]
  }
  wanted = wanted.filter((plan) => !hidden(plan.split('/')[0] ?? null))

  const products = productsOf(input.productsFile, { order: [], of: () => 'Other' }, projects)
  const sources = await readPlanSources(sql, wanted, {
    now,
    products,
    open: new Set(projects.filter((project) => !project.work).map((project) => project.name)),
  })
  const scope: Scope = {
    plans: wanted.filter((plan) => sources.plans.has(plan)),
    issues: 'issue' in of ? [of.issue] : [...new Set(wanted.flatMap((plan) => sources.members.get(plan) ?? []))],
    artifacts,
    documentPlans: 'issue' in of ? [] : wanted,
  }

  // the Issues of the plans too: their figures are the plan's
  const asked = [...new Set([...scope.issues, ...scope.plans.flatMap((plan) => sources.members.get(plan) ?? [])])]
  const issueRows: unknown[] =
    asked.length === 0
      ? []
      : await sql`
          SELECT i.id, i.repo, COALESCE(f.payload->>'title', i.id) AS title, i.name, i.plan
          FROM factory.issues i
          LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.result = 'applied'
          WHERE i.id IN ${sql(asked)}`
  const issues = new Map(
    issueRows
      .map((raw) => IssueRow.parse(raw))
      .filter((row) => !hidden(row.repo))
      .map((row) => [row.id, row] as const),
  )
  // an Issue the caller may not hear of has no words here, and neither does its plan's
  if ('issue' in of && !issues.has(of.issue)) return emptyLeft()
  const own = scope.issues.filter((id) => issues.has(id))
  const all = [...issues.keys()]

  const [shipRows, pullRows, figureRows, documentRows, askRows] = await Promise.all([
    own.length === 0
      ? []
      : (sql`
          SELECT issue_id, at, payload FROM factory.issue_events
          WHERE kind = 'shipped' AND result = 'applied' AND issue_id IN ${sql(own)}
          ORDER BY at DESC, version DESC` as Promise<unknown[]>),
    own.length === 0
      ? []
      : (sql`
          SELECT issue_id, payload->>'pr' AS pr FROM factory.quality_evidence
          WHERE kind = 'ci' AND payload->>'pr' IS NOT NULL AND issue_id IN ${sql(own)}
          ORDER BY at DESC` as Promise<unknown[]>),
    all.length === 0
      ? []
      : (sql`
          SELECT DISTINCT ON (issue_id) issue_id, payload->'measured' AS measured FROM factory.issue_events
          WHERE result = 'applied' AND kind IN ('shipped', 'closed') AND payload->'measured' IS NOT NULL
            AND issue_id IN ${sql(all)}
          ORDER BY issue_id, version DESC` as Promise<unknown[]>),
    readDocuments(sql, { issues: own, plans: scope.documentPlans, artifacts: scope.artifacts }),
    own.length === 0 ? [] : openAsks(sql, own),
  ])

  const ships = await Promise.all(
    shipRows
      .map((raw) => ShipRow.parse(raw))
      .map(async (ship) => ({ ...ship, shown: await shipShown(json(ship.payload), input.keptPicture) })),
  )
  /** an Issue whose ship shows something: a picture or an address; those come first */
  const visible = new Set(
    ships.flatMap((ship) => (ship.shown.picture || ship.shown.look !== null ? [ship.issue_id] : [])),
  )
  const visibleFirst = <T extends { issue_id: string }>(rows: readonly T[]): T[] =>
    [...rows].sort((a, b) => Number(visible.has(b.issue_id)) - Number(visible.has(a.issue_id)))

  // the picture address answers with an Issue's newest ship that carries one, so one per Issue
  const pictured = new Map<string, Date>()
  for (const ship of ships) if (ship.shown.picture && !pictured.has(ship.issue_id)) pictured.set(ship.issue_id, ship.at)

  const pages = new Map<string, LeftModel['pages'][number]>()
  for (const ship of visibleFirst(ships)) {
    const { look, tried } = ship.shown
    if (look === null || !webAddress(look)) continue
    const known = pages.get(look)
    if (!known) pages.set(look, { url: look, tried, issue: ship.issue_id })
    else if (tried === 'live' || known.tried === null) pages.set(look, { ...known, tried })
  }

  const pulls = new Map<string, LeftModel['pulls'][number]>()
  const webs = new Map<string, Promise<string | null>>()
  for (const row of visibleFirst(pullRows.map((raw) => PullRow.parse(raw)))) {
    const repo = issues.get(row.issue_id)?.repo
    if (repo === undefined) continue
    const project = projectOf(projects, repo)
    const name = project?.name ?? repo
    if (pulls.has(`${name}#${row.pr}`)) continue
    const web = webs.get(name) ?? (project && input.repoWeb?.(project.repo)) ?? Promise.resolve(null)
    webs.set(name, web)
    const base = await web
    pulls.set(`${name}#${row.pr}`, {
      number: row.pr,
      url: base === null ? null : `${base}/pull/${row.pr}`,
      issue: row.issue_id,
    })
  }

  const measured = new Map(
    figureRows.map((raw) => FiguresRow.parse(raw)).map((row) => [row.issue_id, row.measured] as const),
  )
  const plans = scope.plans.flatMap((plan): LeftPlan[] => {
    const facts = sources.plans.get(plan)
    if (!facts) return []
    const figures = { met: 0, missed: 0, unclear: 0 }
    for (const id of sources.members.get(plan) ?? []) {
      if (!issues.has(id) || !sources.measured.has(id)) continue
      const parsed = Measured.safeParse(json(measured.get(id)))
      if (parsed.success) for (const figure of parsed.data) figures[figure.verdict] += 1
    }
    const { name, state, built, total } = facts
    return [{ plan, name, state, built, total, figures }]
  })

  const documents = documentRows
    .map((raw) => DocumentRow.parse(raw))
    .filter((row) => !hidden(row.repo))
    .map((row): LeftDocument => ({
      id: row.id,
      title: changeTitle(row.title),
      kind: row.kind,
      minutes: input.minutesOf(row.words ?? 0),
      at: row.created_at.toISOString(),
    }))

  return {
    pictures: [...pictured].slice(0, LEFT_PICTURES).map(([issue, at]) => ({
      issue,
      title: changeTitle(issues.get(issue)?.title ?? issue),
      short: shortOf(issues.get(issue)?.name, issues.get(issue)?.title ?? issue, issues.get(issue)?.repo),
      at: at.toISOString(),
    })),
    pages: [...pages.values()],
    documents,
    plans,
    pulls: [...pulls.values()],
    rest: askRows.map((ask) => ({ kind: ask.kind, issue: ask.issue_id, text: plain(ask.text) })),
    counts: { pictures: pictured.size, pages: pages.size, documents: documents.length },
  }
}

/** The documents of the Issues and plans given, and the artifacts named, newest first; a retired one is on no list. */
async function readDocuments(
  sql: SQL,
  of: { issues: readonly string[]; plans: readonly string[]; artifacts: readonly string[] },
): Promise<unknown[]> {
  const some = (values: readonly string[]) => sql([...values])
  if (of.issues.length + of.plans.length + of.artifacts.length === 0) return []
  return sql`
    SELECT a.id, a.title, a.kind, a.created_at, t.words, COALESCE(a.repo, i.repo) AS repo
    FROM factory.artifacts a
    LEFT JOIN factory.issues i ON i.id = a.issue_id
    LEFT JOIN factory.artifact_texts t ON t.artifact_id = a.id
    WHERE a.kind IN ('concept', 'spec', 'report') AND a.retired_at IS NULL AND (
      ${of.issues.length > 0 ? sql`a.issue_id IN ${some(of.issues)}` : sql`false`}
      OR ${of.artifacts.length > 0 ? sql`a.id IN ${some(of.artifacts)}` : sql`false`}
      OR ${
        of.plans.length > 0
          ? sql`EXISTS (SELECT 1 FROM factory.artifact_plans p WHERE p.artifact_id = a.id AND p.plan IN ${some(of.plans)})`
          : sql`false`
      })
    ORDER BY a.created_at DESC, a.id DESC`
}
