import type { SQL } from 'bun'
import * as z from 'zod'
import {
  emptySeen,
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
}

const RANK: Record<ShippedGroup, number> = Object.fromEntries(
  [...SHIPPED_ORDER, 'nobody'].map((group, rank) => [group, rank]),
) as Record<ShippedGroup, number>

/** The order of the list, and what a cursor names: group, newest first, then the Issue. */
const before = (a: Omit<Change, 'product' | 'project'>, b: Omit<Change, 'product' | 'project'>): number =>
  RANK[a.group] - RANK[b.group] || b.at - a.at || a.id.localeCompare(b.id)

const cursorOf = (change: Change): string => `${change.group}|${change.at}|${change.id}`

const Cursor = z.object({
  group: z.enum([...SHIPPED_ORDER, 'nobody']),
  at: z.coerce.number().int(),
  id: z.string().min(1),
})

/** Null: not a cursor of this list. */
export function cursorAt(text: string): Pick<Change, 'group' | 'at' | 'id'> | null {
  const [group, at, id] = text.split('|')
  const parsed = Cursor.safeParse({ group, at, id })
  return parsed.success ? { ...parsed.data, id: parsed.data.id as IssueId } : null
}

const Named = z.object({ id: z.string(), title: z.string().nullable(), plan: z.string().nullable() })
const Shown = z.object({ issue_id: z.string(), look: z.string().nullable(), picture: z.string().nullable() })
const Dropped = z.object({ repo: z.string() })
/** A bound past every stored instant, for a window with no end. */
const NO_END = new Date('9999-01-01T00:00:00Z')

/** The words of one page's Issues, and what their newest ship that says so shows. */
async function linesOf(sql: SQL, page: readonly Change[], kept: KeptPicture | undefined): Promise<ShippedLine[]> {
  if (page.length === 0) return []
  const ids = page.map((change) => change.id)
  const [named, shown] = await Promise.all([
    // the plan by the one rule of an Issue's plan, as `<project>/<plan>`
    sql`SELECT i.id, i.title, issue_plan.plan FROM ${issuePlanRows(sql)}
      JOIN factory.issues i ON i.id = issue_plan.issue_id
      WHERE issue_plan.issue_id IN ${sql(ids)}`,
    sql`SELECT issue_id,
        (array_agg(payload->>'look' ORDER BY version DESC) FILTER (WHERE payload->>'look' <> ''))[1] AS look,
        (array_agg(payload->>'picture' ORDER BY version DESC) FILTER (WHERE payload->>'picture' <> ''))[1] AS picture
      FROM factory.issue_events
      WHERE kind = 'shipped' AND result = 'applied' AND issue_id IN ${sql(ids)}
      GROUP BY issue_id`,
  ])
  const nameOf = new Map((named as unknown[]).map((raw) => Named.parse(raw)).map((row) => [row.id, row]))
  const showOf = new Map((shown as unknown[]).map((raw) => Shown.parse(raw)).map((row) => [row.issue_id, row]))
  return Promise.all(
    page.map(async (change): Promise<ShippedLine> => {
      const name = nameOf.get(change.id)
      const picture = showOf.get(change.id)?.picture
      return {
        issue: change.id,
        title: plain(name?.title ?? change.id, 120),
        product: change.product,
        project: change.project,
        plan: name?.plan?.slice(name.plan.indexOf('/') + 1) ?? null,
        seenBy: change.group === 'notSaid' ? null : change.group,
        look: showOf.get(change.id)?.look ?? null,
        picture: picture && kept ? await kept(picture) : false,
        at: new Date(change.at).toISOString(),
      }
    }),
  )
}

export async function readShipped(sql: SQL, options: ShippedOptions): Promise<ShippedModel> {
  const { now, from, to, product } = options
  const until = to?.getTime() ?? Infinity
  const rows = await readProductRows(sql, options.productsFile)
  const products = new Set<string>()
  const mine: Omit<Change, 'group'>[] = []
  let otherWork = 0
  for (const issue of await shippedSince(sql, from)) {
    if (issue.at.getTime() >= until) continue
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

  const seen = await seenOf(
    sql,
    mine.map((change) => change.id),
  )
  const changes: Change[] = mine.map((change) => ({ ...change, group: seen.get(change.id)?.word ?? 'notSaid' }))
  const counts = emptySeen()
  for (const change of changes) counts[change.group]++

  const after = options.cursor === undefined ? null : cursorAt(options.cursor)
  const listed = changes
    .filter((change) => (options.seenBy ? change.group === options.seenBy : change.group !== 'nobody'))
    .filter((change) => after === null || before(change, after) > 0)
    .sort(before)
  const page = listed.slice(0, SHIPPED_PAGE)
  const last = page.at(-1)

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
    counts,
    otherWork,
    dropped: droppedRows.length,
    products: [...products].sort((a, b) => a.localeCompare(b, 'en')),
    lines: await linesOf(sql, page, options.keptPicture),
    next: last && listed.length > page.length ? cursorOf(last) : null,
  }
}
