import {
  type Measurement,
  Measured,
  PLAN_CARD_PICTURES,
  PLAN_SHIPPED_OUTCOMES,
  type PlanClosingCard,
  type PlanVerdict,
} from '@software-factory/contract'
import { isReadRow, type FolderRow } from '@software-factory/contract/plan-folder'
import type { SQL } from 'bun'
import * as z from 'zod'
import { projectOf } from '../kernel/project-of.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { issuePlanOf, planRowsFiled, type RowSources } from './plan-rows.ts'
import { shipShown, type KeptPicture } from './ship-shown.ts'
import { plain } from './words.ts'
import { changeTitle } from './plain.ts'
import { shortOf } from './short-name.ts'

/**
 * The closing card of a finished plan, all from the record: the figures its measurement rows stored, the rows that were
 * dropped, cancelled or never measured, the open Issues that joined it without being a row, and the Errands and Decisions
 * of its Issues still open. What he has now is the plan's outcome, beside the card. Read-only SQL.
 */

const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

/** One row of a finished plan: whether it measures, and the Issue it was filed as (null: none). */
interface ClosingRow {
  title: string
  short: string
  measures: boolean
  issue: string | null
}

/** One Issue of a finished plan, as the record holds it. */
interface ClosingIssue {
  id: string
  title: string
  short: string
  /** it was given a name, which then stands before the row's */
  named: boolean
  open: boolean
  /** how it closed (`shipped_elsewhere` included); null while open */
  outcome: string | null
  /** why it was closed or cancelled */
  reason: string | null
  /** the figures of its latest ship or close that stated any */
  figures: readonly Measurement[]
}

interface ClosingFacts {
  rows: readonly ClosingRow[]
  /** every Issue of the plan, its rows' among them */
  issues: readonly ClosingIssue[]
  asks: PlanClosingCard['left']
  pictures: PlanClosingCard['pictures']
}

/** Missed: a figure was missed or a build row never came. Else unclear over met; a plan that measures nothing says so. */
function verdictOf(
  card: Pick<PlanClosingCard, 'figures' | 'notReached'>,
  buildMissed: boolean,
  measures: boolean,
): PlanVerdict {
  if (buildMissed || card.figures.some((figure) => figure.verdict === 'missed')) return 'missed'
  if (!measures) return 'not_measured'
  const unsure = card.figures.some((figure) => figure.verdict === 'unclear')
  return unsure || card.notReached.length > 0 ? 'unclear' : 'met'
}

function closingCardOf({ rows, issues, asks, pictures }: ClosingFacts): PlanClosingCard {
  const byId = new Map(issues.map((issue) => [issue.id, issue]))
  const figures: Measurement[] = []
  const notReached: PlanClosingCard['notReached'] = []
  let buildMissed = false
  for (const row of rows) {
    const issue = row.issue === null ? undefined : byId.get(row.issue)
    const lost = issue && !issue.open && issue.outcome !== null && !SHIPPED.has(issue.outcome) ? issue : undefined
    if (row.measures) figures.push(...(issue?.figures ?? []))
    if (lost) {
      buildMissed ||= !row.measures
      const why = lost.outcome === 'cancelled' ? 'cancelled' : 'dropped'
      notReached.push({ title: row.title, short: lost.named ? lost.short : row.short, why, reason: lost.reason })
    } else if (row.measures && (issue?.figures.length ?? 0) === 0) {
      const short = issue?.named ? issue.short : row.short
      notReached.push({ title: row.title, short, why: 'not_measured', reason: null })
    }
  }
  const ofRows = new Set(rows.flatMap((row) => row.issue ?? []))
  const elsewhere = issues
    .filter((issue) => issue.open && !ofRows.has(issue.id))
    .map((issue) => ({ issue: issue.id, title: issue.title, short: issue.short }))
  const card = { figures, notReached, elsewhere, left: asks, pictures }
  return {
    verdict: verdictOf(
      card,
      buildMissed,
      rows.some((row) => row.measures),
    ),
    ...card,
  }
}

const Head = z.object({ title: z.string().optional(), name: z.string().optional() })
const IssueRow = z.object({
  id: z.string(),
  repo: z.string(),
  open: z.boolean(),
  outcome: z.string().nullable(),
  title: z.string(),
  name: z.string().nullable(),
  reason: z.string().nullable(),
  measured: z.unknown(),
  shipped_at: z.coerce.date().nullable(),
  shipped: z.unknown(),
})
const AskRow = z.object({ issue_id: z.string(), kind: z.enum(['errand', 'decision']), text: z.string() })

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

/** The open Errands and Decisions of the Issues given (at least one), oldest first. */
export async function openAsks(sql: SQL, ids: readonly string[]): Promise<z.infer<typeof AskRow>[]> {
  const rows: unknown[] = await sql`
    SELECT issue_id, 'errand' AS kind, summary AS text, raised_at AS at FROM factory.errands
    WHERE done_at IS NULL AND turned_away_at IS NULL AND reached_owner_at IS NOT NULL AND issue_id IN ${sql([...ids])}
    UNION ALL
    SELECT issue_id, 'decision', question, asked_at FROM factory.decisions
    WHERE answered_at IS NULL AND withdrawn_at IS NULL AND issue_id IN ${sql([...ids])}
    ORDER BY at, issue_id`
  return rows.map((raw) => AskRow.parse(raw))
}

/** The card of each plan given, by plan. An Issue of a work repo is on none. */
export async function readPlanClosing(
  sql: SQL,
  input: {
    plans: readonly string[]
    issues: readonly { id: string; plan: string }[]
    shared: RowSources
    projects: readonly { name: string; repo: string; work: boolean }[]
    keptPicture?: KeptPicture | undefined
  },
): Promise<Map<string, PlanClosingCard>> {
  const rowsOf = new Map(
    input.plans.map((plan): [string, ClosingRow[]] => [
      plan,
      planRowsFiled(input.shared, [plan]).map(({ key, head, issue }): ClosingRow => {
        const parsed = Head.safeParse(head)
        const title = (parsed.success ? parsed.data.title : undefined) ?? key
        return {
          title: changeTitle(title),
          short: shortOf(parsed.success ? parsed.data.name : undefined, title),
          measures: isReadRow((head ?? undefined) as FolderRow['row'] | undefined),
          issue,
        }
      }),
    ]),
  )
  const planOf = issuePlanOf(input.issues, planRowsFiled(input.shared, input.plans))
  const ids = [...planOf].flatMap(([id, plan]) => (rowsOf.has(plan) ? [id] : []))
  const [issueRows, askRows] =
    ids.length === 0
      ? [[], []]
      : await Promise.all([
          sql`
            SELECT i.id, i.repo, i.state <> 'closed' AS open, ${sql.unsafe(PLAN_OUTCOME_SQL)} AS outcome,
              COALESCE(f.payload->>'title', i.id) AS title, i.name,
              (SELECT e.payload->>'reason' FROM factory.issue_events e
                WHERE e.issue_id = i.id AND e.result = 'applied' AND e.kind IN ('closed', 'cancelled')
                ORDER BY e.version DESC LIMIT 1) AS reason,
              (SELECT e.payload->'measured' FROM factory.issue_events e
                WHERE e.issue_id = i.id AND e.result = 'applied' AND e.kind IN ('shipped', 'closed')
                  AND e.payload->'measured' IS NOT NULL
                ORDER BY e.version DESC LIMIT 1) AS measured,
              s.at AS shipped_at, s.payload AS shipped
            FROM factory.issues i
            LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.result = 'applied'
            LEFT JOIN LATERAL (SELECT e.at, e.payload FROM factory.issue_events e
              WHERE e.issue_id = i.id AND e.result = 'applied' AND e.kind = 'shipped'
              ORDER BY e.version DESC LIMIT 1) s ON true
            WHERE i.id IN ${sql(ids)} ORDER BY i.id` as Promise<unknown[]>,
          openAsks(sql, ids),
        ])
  const found = issueRows.map((raw) => IssueRow.parse(raw))
  const hidden = new Set(found.flatMap((row) => (projectOf(input.projects, row.repo)?.work ? [row.id] : [])))
  const issues = found.filter((row) => !hidden.has(row.id))
  const shown = new Set(issues.map((issue) => issue.id))
  const asks = askRows.filter((ask) => shown.has(ask.issue_id))
  // newest ship first; a file is looked at only until a plan's card is full
  const newest = issues
    .flatMap((row) => (row.shipped_at ? [{ row, at: row.shipped_at.getTime() }] : []))
    .sort((a, b) => b.at - a.at)
  const picturesOf = new Map<string, PlanClosingCard['pictures']>()
  for (const { row } of newest) {
    const plan = planOf.get(row.id)
    if (plan === undefined) continue
    const pictures = picturesOf.get(plan) ?? []
    if (pictures.length >= PLAN_CARD_PICTURES) continue
    const { picture, ...shown } = await shipShown(json(row.shipped), input.keptPicture)
    if (picture)
      picturesOf.set(plan, [
        ...pictures,
        { issue: row.id, title: changeTitle(row.title), short: shortOf(row.name, row.title, row.repo), ...shown },
      ])
  }
  return new Map(
    [...rowsOf].map(([plan, rows]) => [
      plan,
      closingCardOf({
        pictures: picturesOf.get(plan) ?? [],
        // a row built in a work repo goes with its Issue
        rows: rows.filter((row) => row.issue === null || !hidden.has(row.issue)),
        issues: issues
          .filter((issue) => planOf.get(issue.id) === plan)
          .map((issue): ClosingIssue => {
            const figures = Measured.safeParse(json(issue.measured))
            return {
              id: issue.id,
              title: changeTitle(issue.title),
              short: shortOf(issue.name, issue.title, issue.repo),
              named: issue.name !== null,
              open: issue.open,
              outcome: issue.outcome,
              reason: issue.reason === null ? null : plain(issue.reason),
              figures: figures.success ? figures.data : [],
            }
          }),
        asks: asks
          .filter((ask) => planOf.get(ask.issue_id) === plan)
          .map((ask) => ({ kind: ask.kind, issue: ask.issue_id, text: plain(ask.text) })),
      }),
    ]),
  )
}
