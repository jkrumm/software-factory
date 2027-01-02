/**
 * The work a chat ordered or holds (`ThreadView.work`): the changes its agent filed, and the steps of the plans it holds.
 * One filed again stands as its replacement. The entries of many chats cost a fixed number of queries, so the list of
 * chats counts them; what one page says about each is read for that page alone. Read-only SQL.
 */
import {
  type AtWork,
  AT_WORK_STATIONS,
  REASONS,
  reasonOf,
  THREAD_WORK_DONE_MAX,
  type ThreadWorkCounts,
  type ThreadWorkView,
  type WaitCause,
  type WaitKind,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { StoredWait } from './stored-wait.ts'
import { decisionAtOwner, reviewAtOwner } from './at-owner.ts'
import { splitDecided } from './decided.ts'
import { stateSentence } from './describe.ts'
import { FILING_ACTS } from '../kernel/filing-acts.ts'
import type { PortError } from '../kernel/result.ts'
import type { QueueReasons } from './flow.ts'
import { holdsOf } from './now.ts'
import { DEFAULT_PRODUCTS_FILE } from './products.ts'
import { namedBy, queuedCause, readWaitNames, startedCause } from './wait-cause.ts'
import { issuePlanRows } from '../adapters/postgres/issue-plan.ts'
import { chainOf, joinedRoots, standing } from '../adapters/postgres/joined-chats.ts'
import { type SeatTable, readLeadSeats } from './seats.ts'
import type { KeptPicture } from './ship-shown.ts'
import { shownOf } from './shipped.ts'
import { plain } from './words.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'
import type { IssueId } from '../kernel/ids.ts'
import { namedChange } from './short-name.ts'

const TITLE_MAX = 200

const nullDate = z.coerce.date().nullable()
const FiledRow = z.object({ thread: z.number().int(), issue_id: z.string(), at: z.date() })
const Times = z.object({
  issue_id: z.string(),
  filed_at: nullDate,
  begun_at: nullDate,
  live_at: nullDate,
  decided: z.array(z.string()).nullable(),
})
const RowFile = z.object({
  thread: z.number().int(),
  project: z.string(),
  plan: z.string(),
  key: z.string(),
  open: z.boolean(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  issue_id: z.string().nullable(),
})
const PlanIssue = z.object({ thread: z.number().int(), plan: z.string(), issue_id: z.string() })
const Replaced = z.object({ origin: z.string(), issue_id: z.string() })
const IssueRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  wait_reason: z.string().nullable(),
  outcome: z.enum(['done', 'dropped', 'healed', 'cancelled']).nullable(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  plan: z.string().nullable(),
  closed_at: nullDate,
  since: nullDate,
  /** of a timed wait: when it ends */
  wait_until: nullDate,
  /** the stored wait of a waiting Issue */
  wait: StoredWait.nullable(),
})
type IssueRow = z.infer<typeof IssueRow>
const Question = z.object({ issue_id: z.string(), question: z.string() })

export type WorkGroup = ThreadWorkView['group']

/** One thing a chat ordered or holds: a change (`issue`), or a plan step with no Issue yet (`key`). */
export interface WorkEntry {
  issue: IssueRow | null
  key: string | null
  /** `<project>/<plan>`; null for a single change */
  plan: string | null
  title: string
  /** a step with no Issue: the name its row file gives */
  name?: string | null
  group: WorkGroup
  /** the first open question, errand or owner gate of its change */
  question: string | null
  /** when the chat filed it, or the one it was filed again from; null: the chat did not file it */
  filedAt: Date | null
}

const earliest = (a: Date | null, b: Date | null): Date | null => (a === null || (b !== null && b < a) ? b : a)

/** The open questions for the owner of these Issues, the first of each. */
async function questionsOf(sql: SQL, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`
    SELECT d.issue_id, d.question FROM factory.decisions d WHERE d.issue_id IN ${sql(ids)} AND ${decisionAtOwner(sql)}
      AND NOT EXISTS (SELECT 1 FROM factory.matters_later l
        WHERE l.matter_id = d.id AND l.ended_at IS NULL AND (l.until IS NULL OR l.until > now()))
    UNION ALL SELECT e.issue_id, e.summary FROM factory.errands e WHERE e.issue_id IN ${sql(ids)} AND e.done_at IS NULL
      AND e.reached_owner_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM factory.matters_later l
        WHERE l.matter_id = e.id AND l.ended_at IS NULL AND (l.until IS NULL OR l.until > now()))
    UNION ALL SELECT g.issue_id, g.ref FROM factory.planning_gates g
      WHERE g.issue_id IN ${sql(ids)} AND g.kind = 'owner' AND g.passed_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM factory.matters_later l
        WHERE l.matter_id = 'gate_' || g.id AND l.ended_at IS NULL AND (l.until IS NULL OR l.until > now()))`
  const found = new Map<string, string>()
  for (const raw of rows) {
    const { issue_id, question } = Question.parse(raw)
    if (!found.has(issue_id)) found.set(issue_id, question)
  }
  return found
}

/** The Issues of these whose review wait holds an artifact for him, one he has not put off. */
async function reviewsOf(sql: SQL, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows: { id: string }[] = await sql`
    SELECT i.id FROM factory.issues i
    JOIN LATERAL (
      SELECT x.wait FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
    ) e ON true
    LEFT JOIN factory.artifacts a ON a.id = e.wait->'holds'->>'id'
    WHERE i.id IN ${sql(ids)} AND ${reviewAtOwner(sql)} AND NOT EXISTS (SELECT 1 FROM factory.matters_later l
      WHERE l.matter_id = e.wait->'holds'->>'id' AND l.ended_at IS NULL AND (l.until IS NULL OR l.until > now()))`
  return new Set(rows.map((row) => row.id))
}

const TalkRow = z.object({ thread: z.number().int() })

/** `asks`: something of it is a matter of Yours, so a chat never says "Asks you" about what that list leaves out. */
function groupOf(issue: IssueRow, asks: boolean): WorkGroup {
  if (issue.state === 'closed') return 'done'
  if (asks) return 'asks'
  return issue.state === 'working' || issue.state === 'watching' ? 'atWork' : 'waits'
}

/**
 * The work of each of these chats; a chat joined into one adds what it filed. A work repo's plan rows are in none (a chat lands no plan
 * there), and a talk has none: what he orders there is filed at its product and only a line says so.
 */
export async function readChatWork(sql: SQL, asked: readonly number[]): Promise<Map<number, WorkEntry[]>> {
  const out = new Map<number, WorkEntry[]>(asked.map((thread) => [thread, []]))
  if (asked.length === 0) return out
  const talkRows: unknown[] = await sql`
    SELECT thread FROM factory.threads
    WHERE thread IN ${sql([...asked])} AND cardinality(products) = 0 AND new_product IS NULL`
  const talks = new Set(talkRows.map((raw) => TalkRow.parse(raw).thread))
  const threads = asked.filter((thread) => !talks.has(thread))
  if (threads.length === 0) return out
  const held = sql`held AS (
    SELECT thread, project, plan FROM factory.thread_plans WHERE until IS NULL AND thread IN ${sql([...threads])}
  )`
  const [filedRows, fileRows, planRows, open] = (await Promise.all([
    sql`WITH RECURSIVE ${joinedRoots(sql, threads)}
      SELECT j.root AS thread, a.target AS issue_id, min(a.at) AS at FROM factory.thread_acts a
      JOIN joined j ON a.thread = j.thread
      WHERE a.act IN ${sql([...FILING_ACTS])} AND starts_with(a.target, 'issue_')
      GROUP BY j.root, a.target`,
    sql`WITH ${held}
      SELECT h.thread, r.project, r.plan, r.key, r.open, r.head->>'title' AS title, r.head->>'name' AS name,
        COALESCE('issue_' || (r.head->>'issue'), f.issue_id) AS issue_id
      FROM held h
      JOIN factory.plan_rows r ON r.project = h.project AND r.plan = h.plan
      LEFT JOIN factory.planning_filed_rows f ON f.project = r.project AND f.row_key = r.key`,
    sql`WITH ${held}
      SELECT h.thread, issue_plan.plan, issue_plan.issue_id FROM ${issuePlanRows(sql)}
      JOIN held h ON h.project || '/' || h.plan = issue_plan.plan`,
    loadOpenProjects(sql),
  ])) as [unknown[], unknown[], unknown[], Awaited<ReturnType<typeof loadOpenProjects>>]

  const filed = filedRows.map((raw) => FiledRow.parse(raw))
  const files = fileRows.map((raw) => RowFile.parse(raw))
  const ofPlan = planRows.map((raw) => PlanIssue.parse(raw))
  const named = [
    ...new Set([...filed, ...ofPlan].map((row) => row.issue_id).concat(files.flatMap((row) => row.issue_id ?? []))),
  ]
  // one filed again stands as its replacement, however often it was; one replaced twice stands as both
  const replaced: unknown[] =
    named.length === 0
      ? []
      : await sql`
          WITH RECURSIVE ${chainOf(sql, sql`SELECT 0, substring(id from 7)::bigint, id FROM factory.issues WHERE id IN ${sql(named)}`)}
          SELECT 'issue_' || c.message AS origin, c.issue AS issue_id FROM chain c WHERE ${standing(sql)}
          ORDER BY c.message, substring(c.issue from 7)::bigint`
  const standsAs = Map.groupBy(
    replaced.map((raw) => Replaced.parse(raw)),
    (row) => row.origin,
  )
  const endsOf = (id: string): string[] => standsAs.get(id)?.map((row) => row.issue_id) ?? [id]
  const ids = [...new Set(named.flatMap(endsOf))]
  const [issueRows, questions, reviews] = await Promise.all([
    ids.length === 0
      ? Promise.resolve([] as unknown[])
      : (sql`
          SELECT i.id, i.repo, i.state, i.wait_reason, i.outcome, i.title, i.name, issue_plan.plan, i.closed_at, s.at AS since,
            i.wait->>'until' AS wait_until, i.wait
          FROM factory.issues i
          JOIN ${issuePlanRows(sql)} ON issue_plan.issue_id = i.id
          LEFT JOIN LATERAL (
            SELECT x.at FROM factory.issue_events x
            WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state IS DISTINCT FROM x.from_state
            ORDER BY x.version DESC LIMIT 1
          ) s ON true
          WHERE i.id IN ${sql(ids)}` as Promise<unknown[]>),
    questionsOf(sql, ids),
    reviewsOf(sql, ids),
  ])
  const issues = new Map(issueRows.map((raw) => IssueRow.parse(raw)).map((row) => [row.id, row]))

  for (const thread of threads) {
    const entries = new Map<string, WorkEntry>()
    const addOne = (
      issue: IssueRow | undefined,
      plan: string | null,
      key: string | null,
      filedAt: Date | null,
    ): void => {
      if (!issue) return
      const before = entries.get(issue.id)
      const question = questions.get(issue.id) ?? null
      entries.set(issue.id, {
        issue,
        key: key ?? before?.key ?? null,
        plan: plan ?? before?.plan ?? issue.plan,
        title: issue.title ?? issue.id,
        group: groupOf(issue, question !== null || reviews.has(issue.id)),
        question: issue.state === 'closed' ? null : question,
        // two filings may end in one Issue: the first is when it was ordered
        filedAt: earliest(filedAt, before?.filedAt ?? null),
      })
    }
    const add = (id: string, plan: string | null, key: string | null, filedAt: Date | null = null): void => {
      for (const end of endsOf(id)) addOne(issues.get(end), plan, key, filedAt)
    }
    for (const row of filed) if (row.thread === thread) add(row.issue_id, null, null, row.at)
    for (const row of ofPlan) if (row.thread === thread) add(row.issue_id, row.plan, null)
    const unfiled: WorkEntry[] = []
    for (const row of files) {
      if (row.thread !== thread || isWorkRepo(row.project, open)) continue
      const plan = `${row.project}/${row.plan}`
      if (row.issue_id !== null) add(row.issue_id, plan, row.key)
      else
        unfiled.push({
          issue: null,
          key: row.key,
          plan,
          title: row.title ?? row.key,
          name: row.name,
          group: row.open ? 'waits' : 'done',
          question: null,
          filedAt: null,
        })
    }
    out.set(thread, [...entries.values(), ...unfiled])
  }
  return out
}

export const workCounts = (entries: readonly WorkEntry[]): ThreadWorkCounts => {
  const counts: ThreadWorkCounts = { asks: 0, atWork: 0, waits: 0, done: 0 }
  for (const entry of entries) counts[entry.group]++
  return counts
}

/** A wait that stopped on something broken: the change stands still until it is seen to. */
export const isStalled = (entry: WorkEntry): boolean =>
  entry.group === 'waits' &&
  entry.issue?.state === 'waiting' &&
  reasonOf({ state: 'waiting', waitReason: entry.issue.wait_reason })?.word === REASONS.blocked.word

const GROUPS: readonly WorkGroup[] = ['asks', 'atWork', 'waits', 'done']

/** Asks first, then at work, then waits, each the longest first; then done, the newest first, at most `THREAD_WORK_DONE_MAX`. */
function inOrder(entries: readonly WorkEntry[]): WorkEntry[] {
  const at = (entry: WorkEntry): number =>
    (entry.group === 'done' ? entry.issue?.closed_at : entry.issue?.since)?.getTime() ?? 0
  const sorted = entries.toSorted(
    (a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || (a.group === 'done' ? at(b) - at(a) : at(a) - at(b)),
  )
  const open = sorted.filter((entry) => entry.group !== 'done')
  return [...open, ...sorted.filter((entry) => entry.group === 'done').slice(0, THREAD_WORK_DONE_MAX)]
}

export interface WorkSources {
  /** asked only when a change of the chat has an agent at work */
  atWork: () => Promise<AtWork | null>
  queue: () => Promise<QueueReasons | null | PortError>
  seatTable?: SeatTable | undefined
  keptPicture?: KeptPicture | undefined
  productsFile?: string | undefined
}

/** Why an entry that waits waits, as data; a row with no Issue yet, and a queued one with the queue unread, say none. */
function waitCauseOf(
  { group, issue }: WorkEntry,
  reasons: QueueReasons | null,
  waitNames: Awaited<ReturnType<typeof readWaitNames>>,
): WaitCause | undefined {
  if (group !== 'waits' || !issue) return
  const product = waitNames.productOf(issue.repo)
  const { change } = waitNames
  if (issue.state === 'waiting' && issue.wait_reason !== null) {
    return waitNames.mask(
      startedCause({ reason: issue.wait_reason as WaitKind, ...issue.wait, product, change, closed: waitNames.closed }),
    )
  }
  if (issue.state !== 'settling' && (issue.state !== 'queued' || !reasons)) return
  const reason = reasons?.get(issue.id)
  const holds = holdsOf(issue.state, reasons ?? new Map(), issue.id)
  return waitNames.mask(queuedCause({ kind: holds[0] ?? reason?.kind ?? null, reason, product, change }))
}

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`

const stationOfState = (state: string): ThreadWorkView['station'] => {
  if (state === 'watching') return 'proving'
  if (state === 'waiting') return 'set_aside'
  return state === 'working' ? 'unknown' : 'queued'
}

/**
 * When each was filed, when its first lead began and when its first ship tried live was accepted, with the choices its
 * ships state.
 */
async function timesOf(sql: SQL, ids: readonly string[]): Promise<Map<string, z.infer<typeof Times>>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`
    SELECT issue_id, min(at) AS filed_at,
      min(at) FILTER (WHERE to_state = 'working') AS begun_at,
      min(at) FILTER (WHERE kind = 'shipped' AND payload->>'tried' = 'live') AS live_at,
      (SELECT jsonb_agg(d.line ORDER BY s.version, d.n) FROM factory.issue_events s
        CROSS JOIN LATERAL jsonb_array_elements_text(s.payload->'decided') WITH ORDINALITY AS d(line, n)
        WHERE s.issue_id = e.issue_id AND s.kind = 'shipped' AND s.result = 'applied' AND s.payload ? 'decided') AS decided
    FROM factory.issue_events e WHERE result = 'applied' AND issue_id IN ${sql([...ids])}
    GROUP BY e.issue_id`
  return new Map(rows.map((raw) => Times.parse(raw)).map((row) => [row.issue_id, row]))
}

/** The entries of one chat as its page says them, in order. */
export async function readWorkViews(
  sql: SQL,
  entries: readonly WorkEntry[],
  sources: WorkSources,
): Promise<ThreadWorkView[]> {
  const listed = inOrder(entries)
  const ids = listed.flatMap((entry) => entry.issue?.id ?? [])
  const working = listed.some((entry) => entry.issue?.state === 'working')
  const queued = listed.some((entry) => entry.issue?.state === 'queued')
  const [atWork, queue, seats, shown, times] = await Promise.all([
    working ? sources.atWork() : null,
    queued ? sources.queue() : null,
    readLeadSeats(sql, ids, sources.seatTable),
    shownOf(sql, ids as IssueId[]),
    timesOf(sql, ids),
  ])
  const reasons = queue && 'get' in queue ? queue : null
  const agents = new Map(atWork?.agents.map((agent) => [agent.issue, agent]))
  const waitNames = await readWaitNames(sql, {
    productsFile: sources.productsFile ?? DEFAULT_PRODUCTS_FILE,
    ids: listed.flatMap((entry) => [
      ...namedBy(reasons?.get(entry.issue?.id ?? '')),
      ...(entry.issue?.wait?.after ?? []),
    ]),
    names: false,
  })
  return Promise.all(
    listed.map(async (entry): Promise<ThreadWorkView> => {
      const waitCause = waitCauseOf(entry, reasons, waitNames)
      const { issue } = entry
      const ship = issue ? shown.get(issue.id) : undefined
      const agent = issue?.state === 'working' ? agents.get(issue.id) : undefined
      const seat = issue ? seats.get(issue.id) : undefined
      const when = issue ? times.get(issue.id) : undefined
      const closed = issue ? issue.state === 'closed' : entry.group === 'done'
      const shippedIt = closed && (issue === null || issue.outcome === 'done' || issue.outcome === 'healed')
      const station = closed
        ? shippedIt
          ? 'shipped'
          : 'closed'
        : (agent && AT_WORK_STATIONS.find((one) => one === agent.station)) || stationOfState(issue?.state ?? 'queued')
      const since = closed ? issue?.closed_at : issue?.since
      const picture = ship?.picture
      return {
        ref: {
          issue: issue?.id ?? null,
          key: entry.key,
          plan: entry.plan,
          ...namedChange(issue ? issue.name : entry.name, entry.title, issue?.repo ?? null),
        },
        group: entry.group,
        station,
        since: agent?.since ?? since?.toISOString() ?? null,
        orderedAt: (entry.filedAt ?? when?.filed_at)?.toISOString() ?? null,
        begunAt: when?.begun_at?.toISOString() ?? null,
        liveAt: when?.live_at?.toISOString() ?? null,
        say: agent?.say ?? null,
        usualMinutes: agent?.usualMinutes ?? null,
        ...(waitCause ? { waitCause } : {}),
        cause:
          entry.group !== 'waits'
            ? null
            : issue === null
              ? 'Not filed yet.'
              : stateSentence({
                  state: issue.state,
                  reason: issue.wait_reason,
                  outcome: issue.outcome,
                  queue: reasons?.get(issue.id) ?? null,
                }),
        seat: seat ? { tier: seat.tier, effort: seat.effort, name: `${capital(seat.tier)}, ${seat.effort}` } : null,
        question: entry.question === null ? null : plain(entry.question, TITLE_MAX),
        outcome: issue?.outcome ?? null,
        result: ship?.result ? plain(ship.result, TITLE_MAX) : null,
        picture: picture && sources.keptPicture ? await sources.keptPicture(picture) : false,
        ...(isStalled(entry) ? { stalled: true } : {}),
        ...(when?.decided ? { decided: when.decided.map((text) => ({ text, ...splitDecided(text) })) } : {}),
      }
    }),
  )
}
