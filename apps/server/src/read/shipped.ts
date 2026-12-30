import { joinedChats } from '../adapters/postgres/joined-chats.ts'
import { FILING_ACTS } from '../kernel/filing-acts.ts'
import type { SQL } from 'bun'
import * as z from 'zod'
import {
  emptySeen,
  RESULT_MAX,
  SHIPPED_ORDER,
  SHIPPED_PAGE,
  type ShippedFilter,
  type ShippedGroup,
  type ShippedLine,
  type ShippedModel,
} from '@software-factory/contract'
import { issuePlanRows } from '../adapters/postgres/issue-plan.ts'
import type { IssueId } from '../kernel/ids.ts'
import { bumpKey, foldBumps, lineBeside } from './bump-fold.ts'
import { dependencyOnly } from './dependency-only.ts'
import { readProductRows } from './product-rows.ts'
import type { KeptPicture } from './ship-shown.ts'
import { seenOf, shippedSince } from './ship-split.ts'
import { namedChange, shortOf } from './short-name.ts'
import { plain } from './words.ts'

/**
 * The list behind "shipped" (`GET /v1/shipped`): the now read's changes (`shippedSince`, `readProductRows`) between two
 * instants, what a person can see first. Equal version bumps are one line with its members, except in a chat's results.
 * The counts and the total count changes, not lines. A window with no `to` of its own takes everything from `from`, as the now read's
 * headline does. Read-only SQL.
 */

export interface ShippedOptions {
  now: Date
  from: Date
  /** absent: up to now, a close stamped later (clock skew) included */
  to?: Date | undefined
  product?: string | undefined
  seenBy?: ShippedFilter | undefined
  /** words of the title */
  q?: string | undefined
  /** by time alone */
  newest?: boolean | undefined
  cursor?: string | undefined
  /** a chat: its results alone, newest first, in one page */
  thread?: number | undefined
  /** within a group, the changes with a kept picture first */
  picturesFirst?: boolean | undefined
  /** the lines are the changes closed dropped */
  outcome?: 'dropped' | undefined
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
  /** with pictures first: 1 has one, -1 a dependency update (`dependency-only.ts`), which comes last; else 0 */
  pictured: number
  /** the changes of one version bump it stands for, newest first; absent: itself alone */
  fold?: { title: string; of: readonly Change[] }
}

/** Equal version bumps as one change: in the widest group among them, at the newest time, by the one with a picture. */
function folded(
  changes: readonly Change[],
  titleOf: ReadonlyMap<string, Named>,
  showOf: ReadonlyMap<string, Shown>,
): Change[] {
  const bumps = foldBumps(changes, {
    key: (change) => bumpKey(titleOf.get(change.id)?.title ?? ''),
    id: (change) => change.id,
    at: (change) => change.at,
    product: (change) => change.product,
    pictured: (change) => Boolean(showOf.get(change.id)?.picture),
  })
  return bumps.map(({ stands, newest, members, title }) => {
    if (title === null) return stands
    return {
      ...stands,
      at: newest.at,
      group: members.toSorted((a, b) => RANK[a.group] - RANK[b.group])[0]?.group ?? stands.group,
      pictured: Math.max(...members.map((one) => one.pictured)),
      fold: { title, of: members },
    }
  })
}

const RANK: Record<ShippedGroup, number> = Object.fromEntries(
  [...SHIPPED_ORDER, 'nobody'].map((group, rank) => [group, rank]),
) as Record<ShippedGroup, number>

/** The order of the list, and what a cursor names: a dependency update last and a picture first where asked, group, newest first, then the Issue. */
const before = (a: Omit<Change, 'product' | 'project'>, b: Omit<Change, 'product' | 'project'>): number =>
  Number(a.pictured < 0) - Number(b.pictured < 0) ||
  RANK[a.group] - RANK[b.group] ||
  b.pictured - a.pictured ||
  b.at - a.at ||
  a.id.localeCompare(b.id)

/** Newest first, then the Issue. */
const byTime = (a: Pick<Change, 'at' | 'id'>, b: Pick<Change, 'at' | 'id'>): number =>
  b.at - a.at || a.id.localeCompare(b.id)

const cursorOf = (change: Change): string => `${change.group}|${change.at}|${change.id}|${change.pictured}`

const Cursor = z.object({
  group: z.enum([...SHIPPED_ORDER, 'nobody']),
  at: z.coerce.number().int(),
  id: z.string().min(1),
  pictured: z.coerce.number().int().min(-1).max(1),
})

/** Null: not a cursor of this list. */
export function cursorAt(text: string): Pick<Change, 'group' | 'at' | 'id' | 'pictured'> | null {
  const [group, at, id, pictured] = text.split('|')
  const parsed = Cursor.safeParse({ group, at, id, pictured: pictured ?? 0 })
  return parsed.success ? { ...parsed.data, id: parsed.data.id as IssueId } : null
}

const Named = z.object({
  id: z.string(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  repo: z.string().nullable(),
  plan: z.string().nullable(),
})
type Named = z.infer<typeof Named>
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
const Dropped = z.object({
  id: z.custom<IssueId>((id) => typeof id === 'string'),
  repo: z.string(),
  at: z.date(),
  reason: z.string().nullable(),
})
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

/** The title and plan of each Issue, the plan by the one rule of an Issue's plan, as `<project>/<plan>`. */
async function namesOf(sql: SQL, ids: readonly IssueId[]): Promise<Map<string, Named>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`SELECT i.id, i.title, i.name, i.repo, issue_plan.plan FROM ${issuePlanRows(sql)}
    JOIN factory.issues i ON i.id = issue_plan.issue_id
    WHERE issue_plan.issue_id IN ${sql(ids)}`
  return new Map(rows.map((raw) => Named.parse(raw)).map((row) => [row.id, row]))
}

/** The words of one page's Issues, and what their ships show. */
async function linesOf(
  sql: SQL,
  page: readonly Change[],
  showOf: ReadonlyMap<string, Shown>,
  nameOf: ReadonlyMap<string, Named>,
  kept: KeptPicture | undefined,
  /** why each was dropped: its line instead of a ship's sentence */
  why?: ReadonlyMap<string, string>,
): Promise<ShippedLine[]> {
  const ids = page.flatMap((change) => change.fold?.of.map((one) => one.id) ?? [change.id])
  const useless = new Set(
    ids.length === 0
      ? []
      : ((await sql`SELECT subject FROM factory.not_useful WHERE subject IN ${sql(ids)}`) as { subject: string }[]).map(
          (row) => row.subject,
        ),
  )
  return Promise.all(
    page.map(async (change): Promise<ShippedLine> => {
      const name = nameOf.get(change.id)
      const shown = showOf.get(change.id)
      const picture = shown?.picture
      const have = picture && kept ? await kept(picture) : false
      const members = change.fold?.of.map((one) => ({
        issue: one.id,
        product: one.product,
        look: showOf.get(one.id)?.look ?? null,
        at: new Date(one.at).toISOString(),
      }))
      const { title, short } = change.fold
        ? { title: change.fold.title, short: shortOf(null, change.fold.title) }
        : namedChange(name?.name, name?.title ?? change.id, name?.repo ?? null)
      const result = (change.fold?.of ?? [change])
        .map((one) => why?.get(one.id) ?? showOf.get(one.id)?.result)
        .find(Boolean)
      const several = new Set(members?.map((member) => member.product)).size > 1
      return {
        issue: change.id,
        title,
        short,
        line: lineBeside(result && plain(result, RESULT_MAX), title),
        ...(members ? { members } : {}),
        product: several ? '' : change.product,
        project: change.project,
        plan: change.fold ? null : (name?.plan?.slice(name.plan.indexOf('/') + 1) ?? null),
        planRef: change.fold ? null : (name?.plan ?? null),
        seenBy: change.group === 'notSaid' ? null : change.group,
        look: shown?.look ?? null,
        picture: have,
        pictureGone: Boolean(picture) && !have,
        ...(useless.has(change.id) ? { notUseful: true } : {}),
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
  // what every ship shows: whether it was tried live, a chat's results and the order with pictures first read it
  const shownAll = await shownOf(sql, ids)
  const changes: Change[] = mine
    .filter((change) => {
      const shown = shownAll.get(change.id)
      return ofChat === null || Boolean(shown?.look || shown?.picture)
    })
    .map((change) => ({
      ...change,
      group: seen.get(change.id)?.word ?? 'notSaid',
      pictured: options.picturesFirst && shownAll.get(change.id)?.picture ? 1 : 0,
    }))
  const counts = emptySeen()
  for (const change of changes) counts[change.group]++
  const unchecked = changes.filter((change) => shownAll.get(change.id)?.tried !== 'live').length

  const found: unknown[] = await sql`
    SELECT i.id, i.repo, i.closed_at AS at,
      (SELECT e.payload->>'reason' FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.result = 'applied' AND e.to_state = 'closed'
        ORDER BY e.version DESC LIMIT 1) AS reason
    FROM factory.issues i
    WHERE i.state = 'closed' AND i.outcome = 'dropped' AND i.closed_at >= ${from} AND i.closed_at < ${to ?? NO_END}`
  let droppedWork = 0
  const droppedOf: Change[] = []
  const why = new Map<string, string>()
  for (const raw of found) {
    const issue = Dropped.parse(raw)
    const row = rows.rowOf(issue.repo)
    const project = rows.projectName(issue.repo)
    if (row === null || project === undefined) continue
    if (row === '') {
      if (product === undefined) droppedWork++
      continue
    }
    if (product !== undefined && row !== product) continue
    droppedOf.push({ id: issue.id, at: issue.at.getTime(), product: row, project, group: 'notSaid', pictured: 0 })
    if (issue.reason) why.set(issue.id, plain(issue.reason, RESULT_MAX))
  }
  const drops = options.outcome === 'dropped'

  const after = options.cursor === undefined ? null : cursorAt(options.cursor)
  // a fold takes the names of every change, and which of them has a picture
  const of = drops ? droppedOf : changes
  const nameOf = await namesOf(
    sql,
    of.map((change) => change.id),
  )
  const showOf = new Map(drops ? [] : shownAll)
  const words = options.q?.toLowerCase()
  const wanted = (change: Change): boolean => {
    if (words !== undefined) {
      const name = nameOf.get(change.id)
      if (!`${name?.name ?? ''} ${name?.title ?? ''}`.toLowerCase().includes(words)) return false
    }
    switch (options.seenBy) {
      case undefined:
        return drops || change.group !== 'nobody'
      case 'all':
        return true
      case 'person':
        return change.group === 'others' || change.group === 'him'
      case 'unchecked':
        return showOf.get(change.id)?.tried !== 'live'
      default:
        return change.group === options.seenBy
    }
  }
  // with pictures first, a dependency update has nothing to show: it ranks after every other change
  const dependencies = options.picturesFirst
    ? await dependencyOnly(
        sql,
        of.map((change) => ({ id: change.id, title: nameOf.get(change.id)?.title ?? '' })),
      )
    : new Set<string>()
  const ranked = of.map((change) => (dependencies.has(change.id) ? { ...change, pictured: -1 } : change))
  const order = options.newest ? byTime : before
  const listed = ofChat
    ? changes.toSorted(byTime)
    : folded(ranked.filter(wanted), nameOf, showOf)
        .filter((change) => after === null || order(change, after) > 0)
        .sort(order)
  const page = listed.slice(0, SHIPPED_PAGE)
  const last = ofChat ? undefined : page.at(-1)
  const unread = page.flatMap((change) => (showOf.has(change.id) ? [] : change.id))
  // a dropped change has no ship to show, one it had before a reopen included
  if (!drops) for (const [id, shown] of await shownOf(sql, unread)) showOf.set(id, shown)

  return {
    at: now.toISOString(),
    from: from.toISOString(),
    to: (to ?? now).toISOString(),
    total: changes.length + otherWork,
    newestAt: changes.length === 0 ? null : new Date(Math.max(...changes.map((change) => change.at))).toISOString(),
    counts,
    otherWork,
    unchecked,
    dropped: droppedOf.length + droppedWork,
    droppedWork,
    products: [...products].sort((a, b) => a.localeCompare(b, 'en')),
    lines: await linesOf(sql, page, showOf, nameOf, options.keptPicture, drops ? why : undefined),
    next: last && listed.length > page.length ? cursorOf(last) : null,
  }
}
