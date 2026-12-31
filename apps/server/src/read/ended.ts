/**
 * The changes closed that had a lead's attempt: the agents that ended, of the last 24 hours and of the last 30 days a
 * page at a time. Read-only SQL.
 */
import {
  ENDED_DAYS_KEPT,
  ENDED_PAGE,
  type EndedDaysModel,
  type EndedDaysQuery,
  type EndedModel,
  type EndedRow,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { findWords } from '../kernel/find-words.ts'
import { boundedRead } from './bounded.ts'
import { orderedByOfIssues } from './ordered-by.ts'
import { readProductRows } from './product-rows.ts'
import { REDACTED_TITLE } from './work.ts'
import { issueNumberOf, workingMsOf } from './sessions.ts'
import { namedChange, storedPlanName } from './short-name.ts'

const DAY_MS = 24 * 60 * 60 * 1000
const SEARCH_TIMEOUT_MS = 2_000

const Closed = z.object({
  id: z.string(),
  repo: z.string(),
  plan: z.string().nullable(),
  name: z.string().nullable(),
  title: z.string(),
  outcome: z.string().nullable(),
  closed_at: z.date(),
  reason: z.string().nullable(),
  plan_name: z.string().nullable(),
  plan_title: z.string().nullable(),
})
const Turn = z.object({
  session: z.string(),
  issue_id: z.string(),
  kind: z.enum(['turn_started', 'turn_ended', 'session_ended', 'pane_gone']),
  at: z.date(),
  /** where the attempt itself ended at the latest: the close, its terminal's close or its loss */
  until: z.date(),
})
type Turn = z.infer<typeof Turn>
const IdRow = z.object({ id: z.string() })
const RepoRow = z.object({ repo: z.string() })
type ProductRows = Awaited<ReturnType<typeof readProductRows>>

/** What a change needs to be listed and paged, before its row is built. */
const Candidate = z.object({ id: z.string(), repo: z.string(), outcome: z.string().nullable(), closed_at: z.date() })
type Candidate = z.infer<typeof Candidate>

export async function readEnded(sql: SQL, input: { now: Date; productsFile: string }): Promise<EndedModel> {
  const since = new Date(input.now.getTime() - DAY_MS)
  const found: unknown[] = await sql`
    SELECT i.id FROM factory.issues i
    WHERE i.state = 'closed' AND i.closed_at > ${since}
      AND EXISTS (SELECT 1 FROM factory.lead_attempts a WHERE a.issue_id = i.id)
    ORDER BY i.closed_at DESC, i.id DESC`
  const ids = found.map((raw) => IdRow.parse(raw).id)
  const products = await readProductRows(sql, input.productsFile)
  return { at: input.now.toISOString(), rows: await endedRows(sql, ids, products) }
}

const byNewest = (a: { at: number; number: number }, b: { at: number; number: number }): number =>
  b.at - a.at || b.number - a.number

/** The candidates of the 30 days whose title, name or said sentence holds every word; no words: all of them. */
async function candidates(sql: SQL, since: Date, q: string | undefined): Promise<Candidate[]> {
  const asked = q?.trim() ?? ''
  const words = findWords(asked)
  if (asked !== '' && words.length === 0) return []
  const tsquery = words.map((word) => `${word}:*`).join(' & ')
  const rows: unknown[] = await boundedRead(sql, SEARCH_TIMEOUT_MS, async (tx) => {
    // as for Find: compiling takes longer than the read
    await tx`SET LOCAL jit = off`
    const matched =
      words.length === 0
        ? tx``
        : tx`AND i.id IN (
            SELECT t.id FROM factory.issues t WHERE factory.find_words(t.title) @@ to_tsquery('simple', ${tsquery}::text)
            UNION
            SELECT n.id FROM factory.issues n WHERE n.state = 'closed' AND n.closed_at > ${since}
              AND factory.find_words(n.name) @@ to_tsquery('simple', ${tsquery}::text)
            UNION
            SELECT s.issue_id FROM factory.session_story s
            WHERE s.kind = 'sentence' AND s.issue_id IS NOT NULL
              AND factory.find_words(s.text) @@ to_tsquery('simple', ${tsquery}::text))`
    return tx`
      SELECT i.id, i.repo, i.outcome, i.closed_at FROM factory.issues i
      WHERE i.state = 'closed' AND i.closed_at > ${since}
        AND EXISTS (SELECT 1 FROM factory.lead_attempts a WHERE a.issue_id = i.id) ${matched}` as Promise<unknown[]>
  })
  return rows.map((raw) => Candidate.parse(raw))
}

/** The calendar day of an instant in a zone, `YYYY-MM-DD`; throws on a zone the runtime does not know. */
export function dayIn(zone: string): (at: Date) => string {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
  return (at) => format.format(at)
}

export async function readEndedDays(
  sql: SQL,
  input: { now: Date; productsFile: string; ask: EndedDaysQuery; day: (at: Date) => string },
): Promise<EndedDaysModel> {
  const { ask, day } = input
  const since = new Date(input.now.getTime() - ENDED_DAYS_KEPT * DAY_MS)
  const [found, all, products] = await Promise.all([
    candidates(sql, since, ask.q),
    // the filter's choices come from the 30 days, not from what the search leaves
    sql`
      SELECT DISTINCT i.repo FROM factory.issues i
      WHERE i.state = 'closed' AND i.closed_at > ${since}
        AND EXISTS (SELECT 1 FROM factory.lead_attempts a WHERE a.issue_id = i.id)` as Promise<unknown[]>,
    readProductRows(sql, input.productsFile),
  ])
  const searched = Boolean(ask.q?.trim())
  const narrowed = found
    .filter((row) => {
      // a work repo's words are not shown, so no word finds its change either
      if (searched && !products.rowOf(row.repo)) return false
      return !ask.product || products.shownAs(row.repo) === ask.product
    })
    .map((row) => ({ ...row, at: row.closed_at.getTime(), number: issueNumberOf(row.id) }))
    .toSorted(byNewest)
  const isDropped = (row: Candidate): boolean => row.outcome !== 'done'
  const listed = ask.outcome ? narrowed.filter((row) => isDropped(row) === (ask.outcome === 'dropped')) : narrowed
  const paged = ask.day ? listed.filter((row) => day(row.closed_at) === ask.day) : listed
  const [at, number] = (ask.cursor ?? '').split('_').map(Number)
  const from = ask.cursor ? paged.findIndex((row) => byNewest(row, { at: at ?? 0, number: number ?? 0 }) > 0) : 0
  const page = from === -1 ? [] : paged.slice(from, from + ENDED_PAGE)
  const last = page.at(-1)
  const more = last !== undefined && from + page.length < paged.length
  return {
    at: input.now.toISOString(),
    rows: await endedRows(
      sql,
      page.map((row) => row.id),
      products,
    ),
    next: more ? `${last.at}_${last.number}` : null,
    days: [...Map.groupBy(listed, (row) => day(row.closed_at))].map(([name, rows]) => ({
      day: name,
      ended: rows.length,
      dropped: rows.filter(isDropped).length,
    })),
    dropped: narrowed.filter(isDropped).length,
    products: [...new Set(all.map((raw) => products.shownAs(RepoRow.parse(raw).repo)))].toSorted((a, b) =>
      a.localeCompare(b),
    ),
  }
}

/** The rows of these changes, in the order of `ids`. */
async function endedRows(sql: SQL, ids: readonly string[], products: ProductRows): Promise<EndedRow[]> {
  if (ids.length === 0) return []
  const found: unknown[] = await sql`
    SELECT i.id, i.repo, i.plan, i.name, i.outcome, i.closed_at, p.name AS plan_name, p.title AS plan_title,
      COALESCE(i.title, f.payload->>'title', i.id) AS title,
      (SELECT e.payload->>'reason' FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.result = 'applied' AND e.kind IN ('closed', 'cancelled')
        ORDER BY e.version DESC LIMIT 1) AS reason
    FROM factory.issues i
    LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    LEFT JOIN factory.plans p ON p.id = i.plan
    WHERE i.id IN ${sql([...ids])}`
  const byId = new Map(found.map((raw) => Closed.parse(raw)).map((row) => [row.id, row]))
  const closed = ids.flatMap((id) => byId.get(id) ?? [])
  const [chats, turnRows] = await Promise.all([
    orderedByOfIssues(
      sql,
      closed.filter((row) => row.plan === null),
    ),
    sql`
      SELECT e.session, e.issue_id, e.kind, e.at, LEAST(i.closed_at, f.terminals_at, a.gone_at) AS until
      FROM factory.lead_hook_events e
      JOIN factory.issues i ON i.id = e.issue_id AND e.at <= i.closed_at
      LEFT JOIN factory.lead_attempts a ON a.issue_id = e.issue_id AND a.attempt = e.attempt
      LEFT JOIN factory.lead_finalizations f ON f.issue_id = e.issue_id AND f.attempt = e.attempt
      WHERE e.issue_id IN ${sql([...ids])} AND e.kind IN ('turn_started', 'turn_ended', 'session_ended', 'pane_gone')
      ORDER BY e.at, e.seq` as Promise<unknown[]>,
  ])
  const turns = Map.groupBy(
    turnRows.map((raw) => Turn.parse(raw)),
    (turn) => turn.issue_id,
  )
  return closed.map((row) => {
    const sessions = Map.groupBy(turns.get(row.id) ?? [], (turn: Turn) => turn.session)
    const shipped = row.outcome === 'done'
    // as on Work's list: a work repo's change, or one of no known project, carries no words
    const product = products.rowOf(row.repo)
    const other = !product
    const from =
      row.plan === null
        ? (chats.get(row.id)?.title ?? null)
        : storedPlanName(row.plan, { name: row.plan_name, title: row.plan_title })
    return {
      issue: row.id,
      number: issueNumberOf(row.id),
      ...(other ? { title: REDACTED_TITLE, short: REDACTED_TITLE } : namedChange(row.name, row.title, row.repo)),
      product: products.shownAs(row.repo),
      from: other ? null : from,
      workedMs: [...sessions.values()].reduce((sum, own) => sum + workingMsOf(own, own[0]?.until ?? row.closed_at), 0),
      endedAt: row.closed_at.toISOString(),
      outcome: shipped ? 'shipped' : 'dropped',
      reason: shipped || other ? null : row.reason,
    }
  })
}
