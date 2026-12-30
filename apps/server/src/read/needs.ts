import type { SQL } from 'bun'
import * as z from 'zod'
import {
  type ChainModel,
  DECISION_LIMITS,
  ERRAND_NEEDS,
  ErrandCard,
  ErrandExchange,
  GateOption,
  INTAKE_KINDS,
  NEED_KINDS,
  type NeedDefaulted,
  type NeedItem,
  type NeedKind,
  type NeedsModel,
  type OwnerLoad,
  YOURS_KINDS,
  whenWords,
} from '@software-factory/contract'
import { postgresLaterStore } from '../adapters/postgres/later-store.ts'
import { joinByThing, type Joinable, type Rest, restsOn } from '../kernel/matter-groups.ts'
import { readChain } from './chain.ts'
import { readChatAsks } from './yours-chats.ts'
import { doThisOf, gateCommand, REDACTED_DO_THIS } from './do-this.ts'
import { missingOf } from '../kernel/errand-card.ts'
import { type CommentAsk, readCommentAsks } from './comment-asks.ts'
import { holdsOf } from './holds.ts'
import { nextOf, type Planning, type PlanningAsk, planningOf, windowsOf } from './needs-next.ts'
import { readOwnerLoad } from './kpis.ts'
import {
  CHECK_BROKEN_NOTE,
  RUN_STATUSES,
  SCREEN_WAIT_LINES,
  SCREEN_WAITS,
  STILL_NEEDED_NOTE,
  triedLine,
} from '../kernel/run.ts'
import { hostOf } from '../kernel/hands.ts'
import { readLongWaits } from './long-waits.ts'
import { projectOf } from '../kernel/project-of.ts'
import { repoNameOf } from '../kernel/repo-name.ts'
import { productOfStored, productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { type QueueReasons } from './flow.ts'
import { readRoadmap } from './roadmap.ts'
import { type SeatTable, readLeadSeats } from './seats.ts'
import type { TimedSetting } from '../kernel/until.ts'
import { readSetByYou, type ScopedSetting, settingsModel } from './set-by-you.ts'
import { readCovers, readStandingWords } from './standing-words.ts'
import { decisionAtOwner, reviewAtOwner } from './at-owner.ts'

import { DEFAULT_LONG_WAIT_MS } from './needs-settings.ts'
import { plain } from './words.ts'
import { isWorkRepo, loadOpenProjects, type OpenProject, REDACTED_SUMMARY, REDACTED_TITLE } from './work.ts'
import { changeTitle } from './plain.ts'

export { isWorkRepo, REDACTED_SUMMARY, REDACTED_TITLE }

/** An owner gate's id as every surface names it. */
const gateIdOf = (row: number): string => `gate_${row}`

/** The longest summary a request is raised with (`packages/contract/src/checkpoints.ts`): a row says it whole. */
const ERRAND_SUMMARY_MAX = 200

/** Waiting longer than this is stale. */
const STALE_MS = 24 * 3_600_000

/** A need with the scope the redaction needs; the scope never leaves the server. */
export type ScopedNeed = Omit<NeedItem, 'redacted'> & {
  work: boolean
  productWork: boolean
  /** of a Decision: what an answer "from now on" would cover (`standing-words.ts`); the matter carries it */
  covers?: string | undefined
  /** what ends an Errand by itself, for `read yours`; never sent as part of a need */
  closing?: { checks: 'doneWhen' | 'check' | 'none'; expiresAt: string | null }
  /** a Decision's or a gate's default answer, for `matter later`; never sent as part of a need */
  defaultAnswer?: string | null
}
type ScopedDefaulted = Omit<NeedDefaulted, 'redacted'> & { work: boolean }

type Unseated = Omit<ScopedNeed, 'seat' | 'holds' | 'doThis' | 'plan' | 'product' | 'productWork'>

/** One matter of Yours as a count needs it; `work` hides its product from the read token. */
export interface CountedMatter {
  product: string | null
  work: boolean
}

/** The ids of the items whose matter rests (`matter later`): grouped as `read yours` groups them. */
function restingIds(items: readonly Joinable[], rests: readonly Rest[]): Set<string> {
  return new Set(
    joinByThing(items)
      .filter((members) => restsOn(members, rests).length > 0)
      .flatMap((members) => members.map((one) => one.id)),
  )
}

type Countable = Joinable & { product: string | null; productWork: boolean }

/**
 * The one matter rule of every count: the owner's items grouped as `read yours` groups them, without what rests, then
 * each held signal and each chat that asks.
 */
function countedMatters(
  yours: readonly Countable[],
  signals: readonly { product: string | null; productWork: boolean }[],
  chats: readonly { product: string | null }[],
  rests: readonly Rest[],
): { matters: CountedMatter[]; resting: Set<string> } {
  const resting = restingIds(yours, rests)
  const groups = joinByThing(yours)
  const matters = [
    ...groups
      .filter((members) => !resting.has(members[0]?.id ?? ''))
      .map((members) => ({
        product: members.find((one) => one.product !== null)?.product ?? null,
        work: members.some((one) => one.productWork),
      })),
    ...signals.map((signal) => ({ product: signal.product, work: signal.productWork })),
    // a chat is the owner's alone: the read token matches none of them to a product
    ...chats.map((chat) => ({ product: chat.product, work: true })),
  ]
  return { matters, resting }
}

export interface ScopedNeeds {
  at: Date
  load: OwnerLoad
  items: ScopedNeed[]
  defaulted: ScopedDefaulted[]
  /** the matters `read yours` counts (`counts.yours`): what he put off is in none */
  matters: CountedMatter[]
  /** the ids of the items he put off (`matter later`) */
  resting: ReadonlySet<string>
  setByYou: ScopedSetting[]
  planning: Planning | null
  /** opened windows of later plans; absent without a roadmap */
  windows?: readonly Planning[]
  /** open referrals to planning, oldest first */
  planningAsks?: readonly PlanningAsk[]
}

const KIND_ORDER: readonly NeedKind[] = NEED_KINDS

/** What a comment ask says under its title: when its author may take its defaults. */
const askSummary = (by: Date, now: Date): string => {
  const time = whenWords(by)
  return by.getTime() > now.getTime()
    ? `Asks for your comments. Its defaults may be taken from ${time}; opening it clears this line.`
    : `Asks for your comments. Its defaults may have been taken since ${time}; your comment still counts.`
}

function countsOf(items: readonly NeedItem[], yours: number): NeedsModel['counts'] {
  const count = (kind: NeedKind) => items.filter((item) => item.kind === kind).length
  const sum = (kinds: readonly NeedKind[]) => kinds.reduce((total, kind) => total + count(kind), 0)
  return {
    decision: count('decision'),
    review: count('review'),
    comment: count('comment'),
    gate: count('gate'),
    errand: count('errand'),
    held_signal: count('held_signal'),
    long_wait: count('long_wait'),
    yours,
    intake: sum(INTAKE_KINDS),
  }
}

/** The product of each counted matter as the caller may read it, for `needsOfProduct`. */
export const matterProducts = (needs: ScopedNeeds, options: { redact: boolean }): (string | null)[] =>
  needs.matters.map((matter) => (options.redact && matter.work ? null : matter.product))

/** One product's items and their counts; `next`, the defaults taken and what he set stay the whole list's. */
export function needsOfProduct(model: NeedsModel, product: string, matters: readonly (string | null)[]): NeedsModel {
  const items = model.items.filter((item) => item.product === product)
  return { ...model, items, counts: countsOf(items, matters.filter((one) => one === product).length) }
}

/** The needs as the contract has them; for the read token every work-repo item loses its title and summary. */
export function needsModel(needs: ScopedNeeds, options: { redact: boolean }): NeedsModel {
  const items = needs.items.map(
    ({ work, productWork, closing: _closing, defaultAnswer: _answer, covers: _covers, ...item }): NeedItem => {
      const hide = options.redact && work
      const hideProduct = options.redact && productWork
      return {
        ...item,
        plan: hideProduct ? null : item.plan,
        product: hideProduct ? null : item.product,
        ...(hide ? { gate: undefined, thing: undefined, exchange: undefined } : {}),
        title: hide ? REDACTED_TITLE : item.title,
        ...(hide && item.short !== undefined ? { short: REDACTED_TITLE } : {}),
        summary: hide ? REDACTED_SUMMARY : item.summary,
        judge: hide ? null : item.judge,
        doThis: hide ? REDACTED_DO_THIS : item.doThis,
        command: hide ? null : item.command,
        sourceLink: hide ? null : item.sourceLink,
        tried: hide ? null : item.tried,
        // the card is the words of the work too
        ...(hide && item.kind === 'errand' ? { card: null, missing: [] } : {}),
        unrouted: hide ? null : item.unrouted,
        redacted: hide,
      }
    },
  )
  const setByYou = settingsModel(needs.setByYou, options)
  const defaulted = needs.defaulted.map(({ work, ...line }): NeedDefaulted => {
    const hide = options.redact && work
    return {
      ...line,
      question: hide ? REDACTED_TITLE : line.question,
      answer: hide ? REDACTED_SUMMARY : line.answer,
      redacted: hide,
    }
  })
  return {
    defaulted,
    at: needs.at.toISOString(),
    load: needs.load,
    items,
    counts: countsOf(items, needs.matters.length),
    setByYou,
    next: nextOf({
      items,
      planning: needs.planning,
      windows: needs.windows,
      asks: needs.planningAsks,
      redact: options.redact,
    }),
  }
}

/** A quarantined signal's source in a person's word: the origin's, or what the tool watches; never the tool's own name. */
function sourceWords(source: string, origin: string): string {
  if (source === 'kuma') return 'an uptime check'
  if (source === 'launchd') return 'a background job'
  if (source === 'hyperdx') return 'the application'
  if (source === 'github' || source === 'checks') return 'GitHub'
  if (source.startsWith('feedback')) return 'feedback'
  if (source.startsWith('owner')) return 'you'
  return origin
}

/**
 * The repo the Judge's note on an unrouted monitor names: the one open project whose name the note mentions as a whole
 * word; none, or more than one, is no proposal (the owner types the repo).
 */
function proposalOf(note: string | null, open: readonly OpenProject[]): string | null {
  if (note === null) return null
  const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const named = open.filter((p) => new RegExp(`(?<![\\w-])${escaped(p.name)}(?![\\w-])`, 'i').test(note))
  return named.length === 1 ? (named[0]?.name ?? null) : null
}

const DecisionRow = z.object({
  id: z.string(),
  issue_id: z.string(),
  repo: z.string(),
  question: z.string(),
  artifact_id: z.string().nullable(),
  recommendation: z.string(),
  asked_at: z.date(),
  no_answer: z.object({ default: z.string().nullable().optional(), waitMinutes: z.number().nullable().optional() }),
  judge: z.string().nullable(),
  origin: z.string().nullable(),
})

const ReviewRow = z.object({
  issue_id: z.string(),
  repo: z.string(),
  artifact_id: z.string(),
  title: z.string().nullable(),
  kind: z.string().nullable(),
  summary: z.string().nullable(),
  at: z.date(),
  origin: z.string().nullable(),
  /** an owner gate: no default is taken, so the card says so */
  gate: z.boolean(),
})

const ErrandRow = z.object({
  id: z.string(),
  issue_id: z.string().nullable(),
  repo: z.string().nullable(),
  summary: z.string(),
  detail: z.string().nullable(),
  raised_at: z.date(),
  screen_note: z.string().nullable(),
  origin: z.string().nullable(),
  source: z.string().nullable(),
  command: z.string().nullable(),
  host: z.enum(['macbook', 'iphone', 'portal', 'any']).nullable(),
  run_status: z.enum(RUN_STATUSES).nullable(),
  run_exit: z.number().int().nullable(),
  run_at: z.date().nullable(),
  run_attempts: z.number().int(),
  run_head: z.string().nullable(),
  check_at: z.date().nullable(),
  check_note: z.string().nullable(),
  screen_wait: z.enum(SCREEN_WAITS).nullable(),
  need: z.enum(ERRAND_NEEDS).nullable(),
  card: ErrandCard.nullable(),
  joined: z.number().int(),
  joined_issues: z.array(z.string()),
  ask_repo: z.string().nullable(),
  ask_plan: z.string().nullable(),
  thing: z.string().nullable(),
  check_command: z.string().nullable(),
  done_when: z.string().nullable(),
  expires_at: z.date().nullable(),
  exchange: ErrandExchange.nullish(),
})

/** What the last attempt at an Errand said, newest first: a run that came back unsuccessful, or a check that overruled a done. */
function triedOf(row: z.infer<typeof ErrandRow>): string | null {
  const run =
    row.run_status && row.run_at
      ? {
          at: row.run_at,
          line: triedLine({
            status: row.run_status,
            exit: row.run_exit,
            head: row.run_head ?? '',
            attempts: row.run_attempts,
          }),
        }
      : null
  const check =
    (row.check_note?.startsWith(STILL_NEEDED_NOTE) || row.check_note?.startsWith(CHECK_BROKEN_NOTE)) && row.check_at
      ? { at: row.check_at, line: row.check_note }
      : null
  const latest = run && check ? (run.at.getTime() >= check.at.getTime() ? run : check) : (run ?? check)
  if (latest) return plain(latest.line, 300)
  // else what was tried before it reached him, or what was said when it was returned
  const said = row.exchange?.at(-1)?.words
  return said === undefined ? null : plain(said, 300)
}

/** What the asker of a request named beside its words: it says which product and plan the Errand is about, nothing else. */
interface Ask {
  repo: string | null
  plan: string | null
}

const IssuePlanRow = z.object({ id: z.string(), repo: z.string(), plan: z.string().nullable() })
const PlanAboutRow = z.object({ id: z.string(), project: z.string(), about: z.unknown() })

/**
 * The plan and product of each item: the plan of its Issue, else the product of its repo, else null. An Errand no Issue
 * raised takes what its asker named, else the oldest Issue joined to it. `productWork` says whether the two are a work
 * repo's words.
 */
async function attribute(
  sql: SQL,
  items: readonly Unseated[],
  asks: ReadonlyMap<string, Ask>,
  productsFile: unknown,
  open: readonly OpenProject[],
): Promise<(Unseated & Pick<ScopedNeed, 'plan' | 'product' | 'productWork'>)[]> {
  const askOf = (item: Unseated): Ask | undefined => asks.get(item.id)
  const issueOf = (item: Unseated): string | null => {
    const ask = askOf(item)
    return item.issue ?? (ask?.repo || ask?.plan ? null : (item.joinedIssues[0] ?? null))
  }
  const ids = items.flatMap((item) => issueOf(item) ?? [])
  const issueRows: unknown[] =
    ids.length === 0
      ? []
      : await sql`
          -- an Issue's plan as the planning store reads it: filed into it, or filed from a row of it
          SELECT i.id, i.repo, coalesce(i.plan, f.plan, r.project || '/' || r.plan) AS plan
          FROM factory.issues i
          LEFT JOIN factory.planning_filed_rows f ON f.issue_id = i.id
          LEFT JOIN factory.plan_rows r ON r.project = f.project AND r.key = f.row_key AND r.plan <> ''
          WHERE i.id IN ${sql(ids)}`
  const issues = new Map(issueRows.map((raw) => IssuePlanRow.parse(raw)).map((row) => [row.id, row] as const))
  const planRows: unknown[] = await sql`SELECT id, project, about FROM factory.plans`
  const plans = new Map(planRows.map((raw) => PlanAboutRow.parse(raw)).map((row) => [row.id, row] as const))
  const projects = (await loadProjects(sql)).map((p) => ({ name: p.name, repo: p.repo, work: p.work }))
  const products = productsOf(productsFile, { order: [], of: () => 'Other' }, projects)
  const openNames = new Set(open.map((p) => p.name))
  const known = new Set(projects.map((p) => p.name))
  return items.map((item) => {
    const row = issues.get(issueOf(item) ?? '')
    const asked = askOf(item)?.plan ?? null
    const plan = row?.plan || asked || null
    const stored = plan === null ? undefined : plans.get(plan)
    const planProject = plan === null ? null : (stored?.project ?? plan.split('/')[0] ?? plan)
    const repoText = item.repo ?? askOf(item)?.repo ?? row?.repo ?? null
    const repo = repoText === null ? null : (projectOf(projects, repoText)?.name ?? repoNameOf(repoText))
    // a plan the factory does not know, of no project it knows, never overrides a repo
    const byPlan = planProject !== null && (stored !== undefined || (repo === null && known.has(planProject)))
    const product = byPlan
      ? productOfStored(products, { about: stored?.about, project: planProject, open: openNames })
      : repo === null
        ? null
        : products.productOf(repo)
    // hidden when the item's repo or the plan's project is a work (or unknown) one, and a plan only its asker named that
    // the factory has not stored is the asker's own words
    const productWork =
      (item.repo === null ? repo !== null && isWorkRepo(repo, open) : item.work) ||
      (planProject !== null && isWorkRepo(planProject, open)) ||
      (asked !== null && row?.plan == null && stored === undefined)
    return { ...item, plan, product, productWork }
  })
}

const GateRow = z.object({
  id: z.coerce.number().int(),
  issue_id: z.string(),
  repo: z.string(),
  question: z.string(),
  default_answer: z.string().nullable(),
  answers: z.array(GateOption).nullable(),
  due: z.date().nullable(),
  created_at: z.date(),
  origin: z.string().nullable(),
})

const DefaultedRow = z.object({
  id: z.coerce.number().int(),
  issue_id: z.string(),
  repo: z.string(),
  question: z.string(),
  answer: z.string(),
  at: z.date(),
})

/** What an open owner gate says under its question: the default and its date, or that nothing runs out. */
const gateSummary = (answer: string | null, due: Date | null): string => {
  if (answer === null) return 'No default: its Issue and what is behind it stay held until you answer.'
  if (due === null) return `Default "${answer}", with no date: held until you answer.`
  return `Default "${answer}" is taken ${whenWords(due)}.`
}

const SignalRow = z.object({
  id: z.string(),
  repo: z.string().nullable(),
  title: z.string(),
  text: z.string(),
  received_at: z.date(),
  issue_id: z.string().nullable(),
  screen_note: z.string().nullable(),
  origin: z.string(),
  source: z.string(),
  link: z.string().nullable(),
  /** the monitor of a signal that is a monitor down with no route */
  unrouted_monitor: z.string().nullable(),
})

/**
 * The rows that are the owner's to act on: Decisions (the owner's step is open, or a default still runs down its wait), Concepts and Specs under review, Reports that ask for his comments (`comment-asks.ts`), open owner gates of open Issues (oldest first), open Errands (a lead's, whose Issue is still
 * open, and requests no Issue raised). `read needs` draws them and `read overview` counts them, so the two give one number.
 * Age takes nothing off. Read-only SQL.
 */
async function readYoursRows(sql: SQL): Promise<{
  decisions: unknown[]
  reviews: unknown[]
  asks: CommentAsk[]
  gates: unknown[]
  errands: unknown[]
}> {
  const gates: unknown[] = await sql`
    SELECT g.id, g.issue_id, i.repo, g.ref AS question, g.default_answer, g.answers, g.due, g.created_at,
      (SELECT f.payload->>'origin' FROM factory.issue_events f WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1) AS origin
    FROM factory.planning_gates g JOIN factory.issues i ON i.id = g.issue_id AND i.state <> 'closed'
    WHERE g.kind = 'owner' AND g.passed_at IS NULL
    ORDER BY g.created_at, g.id`
  const decisions: unknown[] = await sql`
    SELECT d.id, d.issue_id, d.repo, d.question, d.artifact_id, d.recommendation, d.asked_at, d.no_answer,
      (SELECT j.detail FROM factory.decision_steps j WHERE j.decision_id = d.id AND j.step = 'judge') AS judge,
      (SELECT f.payload->>'origin' FROM factory.issue_events f WHERE f.issue_id = d.issue_id AND f.kind = 'filed' AND f.version = 1) AS origin
    FROM factory.decisions d
    WHERE ${decisionAtOwner(sql)}
    ORDER BY d.asked_at DESC, d.id DESC`
  const reviews: unknown[] = await sql`
    SELECT i.id AS issue_id, i.repo, e.wait->'holds'->>'id' AS artifact_id, a.title, a.kind,
      e.wait->'holds'->>'summary' AS summary, e.at,
      (SELECT f.payload->>'origin' FROM factory.issue_events f WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1) AS origin,
      COALESCE(i.checkpoint = 'gate', false) AS gate
    FROM factory.issues i
    JOIN LATERAL (
      SELECT x.wait, x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
    ) e ON true
    LEFT JOIN factory.artifacts a ON a.id = e.wait->'holds'->>'id'
    WHERE ${reviewAtOwner(sql)}
    ORDER BY e.at DESC, i.id DESC`
  const errands: unknown[] = await sql`
    SELECT r.id, r.issue_id, i.repo, r.summary, r.detail, r.raised_at, r.screen_note, r.source, r.command, r.host,
      r.run_status, r.run_exit, r.run_at, r.run_attempts, r.run_head, r.check_at, r.check_note, r.screen_wait,
      r.need, r.card, r.ask_repo, r.ask_plan, r.thing, r.exchange, r.check_command, r.done_when, r.expires_at,
      (SELECT count(*)::int FROM factory.errand_joins j WHERE j.errand_id = r.id) AS joined,
      ARRAY(SELECT j.issue_id FROM factory.errand_joins j WHERE j.errand_id = r.id ORDER BY j.joined_at, j.issue_id) AS joined_issues,
      (SELECT f.payload->>'origin' FROM factory.issue_events f WHERE f.issue_id = r.issue_id AND f.kind = 'filed' AND f.version = 1) AS origin
    FROM factory.errands r LEFT JOIN factory.issues i ON i.id = r.issue_id
    WHERE r.done_at IS NULL AND r.reached_owner_at IS NOT NULL AND (r.issue_id IS NULL OR r.unwaited OR i.state <> 'closed')
    ORDER BY r.raised_at DESC, r.id DESC`
  return { decisions, reviews, asks: await readCommentAsks(sql), gates, errands }
}

const YoursIdRow = z.object({ id: z.coerce.string() })
const YoursReviewRow = z.object({ artifact_id: z.string() })
const YoursErrandRow = z.object({
  id: z.string(),
  need: z.string().nullable(),
  thing: z.string().nullable(),
  command: z.string().nullable(),
  raised_at: z.date(),
})

/** A signal the screen held that stands as no Errand. */
async function readHeldSignals(sql: SQL): Promise<unknown[]> {
  return sql`
    SELECT id, repo, title, text, received_at, issue_id, screen_note, origin, source, link,
      CASE WHEN alert->'facts'->>'unrouted' = 'true' THEN coalesce(alert->>'monitor', alert->>'subject') END AS unrouted_monitor
    FROM factory.intake_signals WHERE state = 'held'
      -- one he was told of stands as its Errand, not twice
      AND NOT EXISTS (SELECT 1 FROM factory.intake_monitor_notices n WHERE n.signal_id = intake_signals.id)
    ORDER BY received_at DESC, id DESC`
}

/** How many matters wait on the owner: the count of `read yours` (`head.count`), without what its matters say. */
export async function countYours(sql: SQL, now: Date): Promise<number> {
  const [{ decisions, reviews, asks, gates, errands }, signals, chats, rests] = await Promise.all([
    readYoursRows(sql),
    readHeldSignals(sql),
    readChatAsks(sql, undefined),
    postgresLaterStore(sql).open(now),
  ])
  // a count names no product
  const unnamed = { product: null, productWork: false }
  const bare = (id: string): Countable => ({ ...unnamed, id, command: null, since: '' })
  const items: Countable[] = [
    ...decisions.map((raw) => bare(YoursIdRow.parse(raw).id)),
    ...reviews.map((raw) => bare(YoursReviewRow.parse(raw).artifact_id)),
    ...asks.map((ask) => bare(ask.artifact)),
    ...gates.map((raw) => bare(gateIdOf(Number(YoursIdRow.parse(raw).id)))),
    ...errands.map((raw) => {
      const row = YoursErrandRow.parse(raw)
      return { ...unnamed, ...row, since: row.raised_at.toISOString() }
    }),
  ]
  return countedMatters(
    items,
    signals.map(() => unnamed),
    chats,
    rests,
  ).matters.length
}

/**
 * Everything on the owner's list; within a kind, the item that holds the most first (`holds`), then newest (owner gates: oldest first). Three groups:
 * what is his (`readYoursRows`), intake (held signals, and the long timed waits other Issues wait behind, `longWaitMs` and
 * up, whose time has passed) and what he set himself (`set-by-you.ts`, never counted). Read-only SQL.
 */
export async function readNeeds(
  sql: SQL,
  now: Date,
  options: {
    longWaitMs?: number
    /** the server's settings that were written with an end */
    timed?: readonly TimedSetting[]
    seatTable?: SeatTable
    /** the unredacted chain the caller read with the same `now` and `queue`; absent, it is read here */
    chain?: ChainModel
    /** the counting epoch, for the owner's load figures; absent or null, the whole window counts */
    epoch?: Date | null
    /** why each queued Issue stays queued, for the roadmap's rows; absent or null, a drain holds nothing in them */
    queue?: QueueReasons | null
    /** `config/products.json` as read, for a caller that wants each item's product and no roadmap */
    productsFile?: unknown
    /** what the roadmap is read from; absent, `next` has no planning line */
    roadmap?: Omit<Parameters<typeof readRoadmap>[1], 'now' | 'queue' | 'chain'>
  } = {},
): Promise<ScopedNeeds> {
  // A timer that is still running is information, not a request: Flow shows the waiting Issue. It reaches the owner only once
  // its time has passed and the Issue is still not awake.
  const [open, timedWaits, { decisions, reviews, asks, gates, errands }, defaultedRows, signals, chats, rests] =
    await Promise.all([
      loadOpenProjects(sql),
      readLongWaits(sql, options.longWaitMs ?? DEFAULT_LONG_WAIT_MS),
      readYoursRows(sql),
      sql`
      SELECT g.id, g.issue_id, i.repo, g.ref AS question, g.outcome AS answer, g.defaulted_at AS at
      FROM factory.planning_gates g JOIN factory.issues i ON i.id = g.issue_id AND i.state <> 'closed'
      WHERE g.kind = 'owner' AND g.answered_by = 'factory'
      ORDER BY g.defaulted_at DESC, g.id DESC` as Promise<unknown[]>,
      readHeldSignals(sql),
      readChatAsks(sql, options.productsFile ?? options.roadmap?.productsFile),
      postgresLaterStore(sql).open(now),
    ])
  const longWaits = timedWaits.filter((wait) => Date.parse(wait.until) <= now.getTime())

  const base = (since: Date) => ({
    since: since.toISOString(),
    ageMs: Math.max(0, now.getTime() - since.getTime()),
    stale: now.getTime() - since.getTime() > STALE_MS,
  })

  const named = new Map(
    errands.map((raw) => {
      const row = ErrandRow.parse(raw)
      return [row.id, { repo: row.ask_repo, plan: row.ask_plan }] as const
    }),
  )
  const unseated: Unseated[] = [
    ...decisions.map((raw): Unseated => {
      const row = DecisionRow.parse(raw)
      const wait = row.no_answer.default ? row.no_answer.waitMinutes : null
      return {
        ...base(row.asked_at),
        kind: 'decision',
        id: row.id,
        issue: row.issue_id,
        repo: row.repo,
        title: plain(row.question, DECISION_LIMITS.question),
        summary: plain(row.recommendation, 200),
        defaultAt: typeof wait === 'number' ? new Date(row.asked_at.getTime() + wait * 60_000).toISOString() : null,
        judge: row.judge === null ? null : plain(row.judge, 200),
        link: { type: 'decision', id: row.id },
        artifact: row.artifact_id,
        origin: row.origin,
        source: null,
        command: null,
        host: null,
        sourceLink: null,
        unrouted: null,
        tried: null,
        screenWait: null,
        need: null,
        joined: 0,
        joinedIssues: [],
        wait: null,
        work: isWorkRepo(row.repo, open),
      }
    }),
    ...reviews.map((raw): Unseated => {
      const row = ReviewRow.parse(raw)
      const noun = row.kind === 'spec' ? 'A spec' : row.kind === 'concept' ? 'A concept' : 'An artifact'
      return {
        ...base(row.at),
        kind: 'review',
        id: row.artifact_id,
        issue: row.issue_id,
        repo: row.repo,
        title: plain(row.title ?? row.summary ?? `${noun} waits for your verdict`, 120),
        summary: plain(
          `${row.summary ?? `${noun} waits for your verdict.`}${row.gate ? ' An owner gate: no default is taken, and what is after it waits.' : ''}`,
          200,
        ),
        defaultAt: null,
        judge: null,
        link: { type: 'artifact', id: row.artifact_id },
        artifact: null,
        origin: row.origin,
        source: null,
        command: null,
        host: null,
        sourceLink: null,
        unrouted: null,
        tried: null,
        screenWait: null,
        need: null,
        joined: 0,
        joinedIssues: [],
        wait: null,
        work: isWorkRepo(row.repo, open),
      }
    }),
    ...asks.map((ask): Unseated => ({
      ...base(ask.since),
      kind: 'comment',
      id: ask.artifact,
      issue: ask.issue,
      repo: ask.repo,
      title: plain(ask.title, 120),
      summary: askSummary(ask.by, now),
      defaultAt: ask.by.toISOString(),
      judge: null,
      link: { type: 'artifact', id: ask.artifact },
      artifact: null,
      origin: ask.origin,
      source: null,
      command: null,
      host: null,
      sourceLink: null,
      unrouted: null,
      tried: null,
      screenWait: null,
      need: null,
      joined: 0,
      joinedIssues: [],
      wait: null,
      work: isWorkRepo(ask.repo, open),
    })),
    ...gates.map((raw): Unseated => {
      const row = GateRow.parse(raw)
      const gateId = gateIdOf(row.id)
      return {
        ...base(row.created_at),
        kind: 'gate',
        id: gateId,
        issue: row.issue_id,
        repo: row.repo,
        title: plain(row.question, DECISION_LIMITS.question),
        summary: plain(gateSummary(row.default_answer, row.due), 200),
        gate: {
          question: row.question,
          default: row.default_answer,
          ...(row.answers && {
            answers: row.answers.map((option) => ({
              ...option,
              command: gateCommand(gateId, option.answer),
            })),
          }),
        },
        defaultAt: row.default_answer !== null && row.due !== null ? row.due.toISOString() : null,
        judge: null,
        link: { type: 'issue', id: row.issue_id },
        artifact: null,
        origin: row.origin,
        source: null,
        command: null,
        host: null,
        sourceLink: null,
        unrouted: null,
        tried: null,
        screenWait: null,
        need: null,
        joined: 0,
        joinedIssues: [],
        wait: null,
        work: isWorkRepo(row.repo, open),
      }
    }),
    ...errands.map((raw): Unseated => {
      const row = ErrandRow.parse(raw)
      return {
        ...base(row.raised_at),
        kind: 'errand',
        id: row.id,
        issue: row.issue_id,
        repo: row.repo,
        title: plain(row.summary, ERRAND_SUMMARY_MAX),
        summary: plain(row.detail ?? row.summary, 200),
        defaultAt: null,
        judge: row.screen_note === null ? null : plain(row.screen_note, 300),
        link: { type: 'errand', id: row.id },
        artifact: null,
        origin: row.origin,
        source: row.source,
        command: row.command,
        // a lead's Errand names no host: it is read from its words, as a request's is at intake
        host: row.host ?? hostOf(`${row.summary}\n${row.detail ?? ''}`),
        sourceLink: null,
        unrouted: null,
        tried: triedOf(row),
        screenWait: row.screen_wait === null ? null : SCREEN_WAIT_LINES[row.screen_wait],
        need: row.need,
        ...(row.thing === null ? {} : { thing: row.thing }),
        closing: {
          checks: row.done_when !== null ? 'doneWhen' : row.check_command !== null ? 'check' : 'none',
          expiresAt: row.expires_at === null ? null : row.expires_at.toISOString(),
        },
        ...(row.exchange?.length ? { exchange: row.exchange } : {}),
        card: row.card,
        missing: missingOf(row.card),
        joined: row.joined,
        joinedIssues: row.joined_issues,
        wait: null,
        // a request no Issue raised names no repo, so it may be about a work repo: the read token never sees its words
        work: row.repo === null || isWorkRepo(row.repo, open),
      }
    }),
    ...signals.map((raw): Unseated => {
      const row = SignalRow.parse(raw)
      return {
        ...base(row.received_at),
        kind: 'held_signal',
        id: row.id,
        issue: row.issue_id,
        repo: row.repo,
        title: plain(row.title, 120),
        summary: plain(row.text, 200),
        defaultAt: null,
        judge: row.screen_note === null ? null : plain(row.screen_note, 300),
        link: { type: 'signal', id: row.id },
        artifact: null,
        origin: row.origin,
        source: sourceWords(row.source, row.origin),
        command: null,
        host: null,
        sourceLink: row.link,
        unrouted:
          row.unrouted_monitor === null
            ? null
            : {
                source: sourceWords(row.source, row.origin),
                monitor: plain(row.unrouted_monitor, 120),
                proposal: proposalOf(row.screen_note, open),
              },
        tried: null,
        screenWait: null,
        need: null,
        joined: 0,
        joinedIssues: [],
        wait: null,
        // a signal with no repo yet may be about a work repo, as a request with none
        work: row.repo === null || isWorkRepo(row.repo, open),
      }
    }),
    ...longWaits.map((wait): Unseated => ({
      ...base(wait.since),
      kind: 'long_wait',
      id: wait.issue,
      issue: wait.issue,
      repo: wait.repo,
      title: changeTitle(wait.title),
      short: wait.short,
      summary: `Deferred to a later time; ${wait.held === 1 ? '1 open Issue waits' : `${wait.held} open Issues wait`} behind it.`,
      defaultAt: null,
      judge: null,
      link: { type: 'issue', id: wait.issue },
      artifact: null,
      origin: wait.origin,
      source: null,
      command: null,
      host: null,
      sourceLink: null,
      unrouted: null,
      tried: null,
      screenWait: null,
      need: null,
      joined: 0,
      joinedIssues: [],
      wait: { reason: 'timer', until: wait.until, held: wait.held },
      work: isWorkRepo(wait.repo, open),
    })),
  ]
  const [seats, chain] = await Promise.all([
    readLeadSeats(
      sql,
      unseated.flatMap((item) => (item.issue ? [item.issue] : [])),
      options.seatTable,
    ),
    options.chain ?? readChain(sql, now, { queue: options.queue ?? undefined }),
  ])
  const holds = holdsOf(chain)
  const defaultAnswers = new Map(
    decisions.map((raw) => {
      const row = DecisionRow.parse(raw)
      return [row.id, row.no_answer.default ?? null] as const
    }),
  )
  const productsFile = options.productsFile ?? options.roadmap?.productsFile
  const attributed = await attribute(sql, unseated, named, productsFile, open)
  const [covers, settings, words, roadmap, load, planningAsks] = await Promise.all([
    readCovers(
      sql,
      attributed.flatMap((item) => (item.kind === 'decision' && !item.productWork ? [item.id] : [])),
      productsFile,
      open,
    ),
    readSetByYou(sql, open, now, options.timed),
    readStandingWords(sql, productsFile, open),
    options.roadmap
      ? readRoadmap(sql, { ...options.roadmap, now, queue: options.queue, seatTable: options.seatTable, chain })
      : null,
    readOwnerLoad(sql, now, options.epoch ?? null),
    readPlanningAsks(sql),
  ])
  const setByYou = [...settings, ...words]
  const items = attributed.map((item): ScopedNeed => ({
    ...item,
    covers: covers.get(item.id),
    defaultAnswer: item.kind === 'decision' ? (defaultAnswers.get(item.id) ?? null) : (item.gate?.default ?? null),
    doThis: doThisOf({
      kind: item.kind,
      id: item.id,
      issue: item.issue,
      repo: item.repo,
      defaultAt: item.defaultAt === null ? null : new Date(item.defaultAt),
      defaultAnswer: item.kind === 'decision' ? (defaultAnswers.get(item.id) ?? null) : (item.gate?.default ?? null),
      now,
      answers: item.gate?.answers,
      command: item.command,
      host: item.host,
      need: item.need,
      card: item.card,
      unrouted: item.unrouted,
      wait: item.wait,
    }),
    holds: item.kind !== 'comment' && item.issue ? holdingOf(holds, item.issue) : NOTHING_HELD,
    seat: (item.issue && seats.get(item.issue)) || null,
  }))
  const weight = (item: ScopedNeed): number => item.holds.issues.length + item.holds.rows
  // stable: within a kind and an equal weight, the SQL's order stands (newest first; owner gates oldest first, never by weight)
  const counted = countedMatters(
    items.filter((item) => (YOURS_KINDS as readonly string[]).includes(item.kind)),
    items.filter((item) => item.kind === 'held_signal'),
    chats,
    rests,
  )
  return {
    at: now,
    matters: counted.matters,
    resting: counted.resting,
    defaulted: defaultedRows.map((raw): ScopedDefaulted => {
      const row = DefaultedRow.parse(raw)
      return {
        id: gateIdOf(row.id),
        issue: row.issue_id,
        repo: row.repo,
        question: plain(row.question, 120),
        answer: plain(row.answer, 200),
        at: row.at.toISOString(),
        work: isWorkRepo(row.repo, open),
      }
    }),
    load,
    setByYou,
    planningAsks,
    planning: roadmap ? planningOf(roadmap) : null,
    windows: roadmap ? windowsOf(roadmap) : [],
    items: items.sort(
      (a, b) =>
        KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || (a.kind === 'gate' ? 0 : weight(b) - weight(a)),
    ),
  }
}

const AskRow = z.object({ referral: z.string(), from: z.string(), about: z.string(), ask: z.string(), by: z.string() })

/** The referrals to planning (`domains/team/record.ts` `PLANNING`) that nobody took or declined, oldest first. */
async function readPlanningAsks(sql: SQL): Promise<PlanningAsk[]> {
  const rows: unknown[] = await sql`
    SELECT r.key AS referral, r.member AS "from", r.payload->>'about' AS about, r.payload->>'ask' AS ask,
      r.payload->>'by' AS by
    FROM factory.team_events r
    WHERE r.kind = 'referred' AND r.payload->>'to' = 'planning'
      AND NOT EXISTS (
        SELECT 1 FROM factory.team_events a
        WHERE a.kind IN ('taken', 'declined') AND a.member = 'planning' AND a.payload->>'referral' = r.key)
    ORDER BY r.at, r.id`
  return rows.map((raw) => AskRow.parse(raw))
}

type Holds = ScopedNeed['holds']
const NOTHING_HELD: Holds = { issues: [], rows: 0, wentAhead: { issues: [], rows: 0 } }

/** What the Issue holds now: the chain's open edges. `wentAhead` is always empty, and stays for its readers. */
function holdingOf(holds: ReturnType<typeof holdsOf>, issue: string): Holds {
  const now = holds(issue)
  return {
    issues: [...new Set(now.issues.map((held) => held.issue))],
    rows: new Set(now.rows.map((held) => held.row)).size,
    wentAhead: { issues: [], rows: 0 },
  }
}
