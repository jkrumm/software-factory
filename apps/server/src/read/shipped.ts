import { joinedChats } from '../adapters/postgres/joined-chats.ts'
import { FILING_ACTS } from '../kernel/filing-acts.ts'
import type { SQL } from 'bun'
import * as z from 'zod'
import {
  emptySeen,
  RESULT_MAX,
  SHIPPED_ORDER,
  SHIPPED_PAGE,
  type ShippedGroup,
  type ShippedLine,
  type ShippedModel,
} from '@software-factory/contract'
import { issuePlanRows } from '../adapters/postgres/issue-plan.ts'
import type { IssueId } from '../kernel/ids.ts'
import { readProductRows } from './now.ts'
import type { KeptPicture } from './ship-shown.ts'
import { seenOf, shippedSince } from './ship-split.ts'
import { plain } from './words.ts'

/**
 * The list behind "shipped" (`GET /v1/shipped`): the now read's changes (`shippedSince`, `readProductRows`) between two
 * instants, what a person can see first. A window with no `to` of its own takes everything from `from`, as the now read's
 * headline does. Read-only SQL.
 */

export interface ShippedOptions {
  now: Date
  from: Date
  /** absent: up to now, a close stamped later (clock skew) included */
  to?: Date | undefined
  product?: string | undefined
  seenBy?: ShippedGroup | undefined
  cursor?: string | undefined
  /** a chat: its results alone, newest first, in one page */
  thread?: number | undefined
  /** within a group, the changes with a kept picture first */
  picturesFirst?: boolean | undefined
  productsFile: string
  /** absent, no line has a picture */
  keptPicture?: KeptPicture | undefined
}

interface Change {
  id: IssueId
  at: number
  product: string
  project: string
  group: ShippedGroup
  /** 1: its ship named a picture, and the list puts those first; else 0 */
  pictured: number
}

const RANK: Record<ShippedGroup, number> = Object.fromEntries(
  [...SHIPPED_ORDER, 'nobody'].map((group, rank) => [group, rank]),
) as Record<ShippedGroup, number>

/** The order of the list, and what a cursor names: group, a picture first where asked, newest first, then the Issue. */
const before = (a: Omit<Change, 'product' | 'project'>, b: Omit<Change, 'product' | 'project'>): number =>
  RANK[a.group] - RANK[b.group] || b.pictured - a.pictured || b.at - a.at || a.id.localeCompare(b.id)

const cursorOf = (change: Change): string => `${change.group}|${change.at}|${change.id}|${change.pictured}`

const Cursor = z.object({
  group: z.enum([...SHIPPED_ORDER, 'nobody']),
  at: z.coerce.number().int(),
  id: z.string().min(1),
  pictured: z.coerce.number().int().min(0).max(1),
})

/** Null: not a cursor of this list. */
export function cursorAt(text: string): Pick<Change, 'group' | 'at' | 'id' | 'pictured'> | null {
  const [group, at, id, pictured] = text.split('|')
  const parsed = Cursor.safeParse({ group, at, id, pictured: pictured ?? 0 })
  return parsed.success ? { ...parsed.data, id: parsed.data.id as IssueId } : null
}

const Named = z.object({ id: z.string(), title: z.string().nullable(), plan: z.string().nullable() })
const Shown = z.object({
  issue_id: z.string(),
  look: z.string().nullable(),
  picture: z.string().nullable(),
  live: z.string().nullable(),
  tried: z.enum(['live', 'tested']).nullable().catch(null),
  result: z.string().nullable(),
})
type Shown = z.infer<typeof Shown>
const OfChat = z.object({ issue_id: z.string() })
const Dropped = z.object({ repo: z.string() })
/** A bound past every stored instant, for a window with no end. */
const NO_END = new Date('9999-01-01T00:00:00Z')

/** What the ships of these Issues show: each part from the newest ship that says it. */
export async function shownOf(sql: SQL, ids: readonly IssueId[]): Promise<Map<string, Shown>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`SELECT issue_id,
      (array_agg(payload->>'look' ORDER BY version DESC) FILTER (WHERE payload->>'look' <> ''))[1] AS look,
      (array_agg(payload->>'picture' ORDER BY version DESC) FILTER (WHERE payload->>'picture' <> ''))[1] AS picture,
      (array_agg(payload->>'live' ORDER BY version DESC) FILTER (WHERE payload->>'live' <> ''))[1] AS live,
      (array_agg(payload->>'tried' ORDER BY version DESC) FILTER (WHERE payload->>'tried' <> ''))[1] AS tried,
      (array_agg(payload->>'result' ORDER BY version DESC) FILTER (WHERE payload->>'result' <> ''))[1] AS result
    FROM factory.issue_events
    WHERE kind = 'shipped' AND result = 'applied' AND issue_id IN ${sql(ids)}
    GROUP BY issue_id`
  return new Map(rows.map((raw) => Shown.parse(raw)).map((row) => [row.issue_id, row]))
}

/**
 * The Issues of the plans a chat holds, and those filed by its agent or by the agent of a chat joined into it. One filed
 * again stands for itself by its replacement, which no act of the chat names.
 */
async function chatIssues(sql: SQL, thread: number): Promise<Set<string>> {
  const rows: unknown[] = await sql`
    WITH RECURSIVE ${joinedChats(sql, thread)},
    filed (issue_id) AS (
      SELECT a.target FROM factory.thread_acts a JOIN joined j ON a.thread = j.thread
      WHERE a.act IN ${sql([...FILING_ACTS])}
      UNION SELECT e.issue_id FROM factory.planning_edges e JOIN filed f ON e.after_issue = f.issue_id
      WHERE e.kind = 'supersedes'
    )
    SELECT issue_plan.issue_id FROM ${issuePlanRows(sql)}
    JOIN factory.thread_plans p ON p.project || '/' || p.plan = issue_plan.plan
    WHERE p.thread = ${thread} AND p.until IS NULL
    UNION
    SELECT issue_id FROM filed`
  return new Set(rows.map((raw) => OfChat.parse(raw).issue_id))
}

/** The words of one page's Issues, and what their ships show. */
async function linesOf(
  sql: SQL,
  page: readonly Change[],
  showOf: ReadonlyMap<string, Shown>,
  kept: KeptPicture | undefined,
): Promise<ShippedLine[]> {
  if (page.length === 0) return []
  const ids = page.map((change) => change.id)
  // the plan by the one rule of an Issue's plan, as `<project>/<plan>`
  const named: unknown[] = await sql`SELECT i.id, i.title, issue_plan.plan FROM ${issuePlanRows(sql)}
    JOIN factory.issues i ON i.id = issue_plan.issue_id
    WHERE issue_plan.issue_id IN ${sql(ids)}`
  const nameOf = new Map(named.map((raw) => Named.parse(raw)).map((row) => [row.id, row]))
  return Promise.all(
    page.map(async (change): Promise<ShippedLine> => {
      const name = nameOf.get(change.id)
      const shown = showOf.get(change.id)
      const picture = shown?.picture
      const have = picture && kept ? await kept(picture) : false
      const title = plain(name?.title ?? change.id, 120)
      return {
        issue: change.id,
        title,
        line: shown?.result ? plain(shown.result, RESULT_MAX) : title,
        product: change.product,
        project: change.project,
        plan: name?.plan?.slice(name.plan.indexOf('/') + 1) ?? null,
        planRef: name?.plan ?? null,
        seenBy: change.group === 'notSaid' ? null : change.group,
        look: shown?.look ?? null,
        picture: have,
        pictureGone: Boolean(picture) && !have,
        live: shown?.live == null ? null : plain(shown.live, 200),
        tried: shown?.tried ?? null,
        at: new Date(change.at).toISOString(),
      }
    }),
  )
}

export async function readShipped(sql: SQL, options: ShippedOptions): Promise<ShippedModel> {
  const { now, from, to, product } = options
  const until = to?.getTime() ?? Infinity
  const rows = await readProductRows(sql, options.productsFile)
  const ofChat = options.thread === undefined ? null : await chatIssues(sql, options.thread)
  const products = new Set<string>()
  const mine: Omit<Change, 'group' | 'pictured'>[] = []
  let otherWork = 0
  for (const issue of await shippedSince(sql, from)) {
    if (issue.at.getTime() >= until || (ofChat && !ofChat.has(issue.id))) continue
    const row = rows.rowOf(issue.repo)
    const project = rows.projectName(issue.repo)
    // an Issue of no project is left out, as the now read leaves it
    if (row === null || project === undefined) continue
    // the row of the work repos has no name
    if (row === '') {
      if (product === undefined) otherWork++
      continue
    }
    products.add(row)
    if (product !== undefined && row !== product) continue
    mine.push({ id: issue.id, at: issue.at.getTime(), product: row, project })
  }

  const ids = mine.map((change) => change.id)
  const seen = await seenOf(sql, ids)
  // a chat's results are what there is something to look at, and a picture-first list orders by it: read first then
  const shownAll = ofChat || options.picturesFirst ? await shownOf(sql, ids) : null
  const changes: Change[] = mine
    .filter((change) => {
      const shown = shownAll?.get(change.id)
      return ofChat === null || Boolean(shown?.look || shown?.picture)
    })
    .map((change) => ({
      ...change,
      group: seen.get(change.id)?.word ?? 'notSaid',
      pictured: options.picturesFirst && shownAll?.get(change.id)?.picture ? 1 : 0,
    }))
  const counts = emptySeen()
  for (const change of changes) counts[change.group]++

  const after = options.cursor === undefined ? null : cursorAt(options.cursor)
  const listed = ofChat
    ? changes.toSorted((a, b) => b.at - a.at || a.id.localeCompare(b.id))
    : changes
        .filter((change) => (options.seenBy ? change.group === options.seenBy : change.group !== 'nobody'))
        .filter((change) => after === null || before(change, after) > 0)
        .sort(before)
  const page = listed.slice(0, SHIPPED_PAGE)
  const last = ofChat ? undefined : page.at(-1)

  const dropped: unknown[] = await sql`
    SELECT repo FROM factory.issues
    WHERE state = 'closed' AND outcome = 'dropped' AND closed_at >= ${from} AND closed_at < ${to ?? NO_END}`
  const droppedRows = dropped
    .map((raw) => rows.rowOf(Dropped.parse(raw).repo))
    .filter((row) => row !== null && (product === undefined || row === product))

  return {
    at: now.toISOString(),
    from: from.toISOString(),
    to: (to ?? now).toISOString(),
    total: changes.length + otherWork,
    newestAt: changes.length === 0 ? null : new Date(Math.max(...changes.map((change) => change.at))).toISOString(),
    counts,
    otherWork,
    dropped: droppedRows.length,
    products: [...products].sort((a, b) => a.localeCompare(b, 'en')),
    lines: await linesOf(
      sql,
      page,
      shownAll ??
        (await shownOf(
          sql,
          page.map((change) => change.id),
        )),
      options.keptPicture,
    ),
    next: last && listed.length > page.length ? cursorOf(last) : null,
  }
}
