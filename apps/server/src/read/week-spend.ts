import {
  NOT_KNOWN,
  type SubscriptionWeek,
  WEEK_KINDS,
  type WeekAccount,
  type WeekKind,
  type WeekProduct,
  type WeekSeat,
  type WeekShare,
  type WeekSpendModel,
  WORK_REPO,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { projectOf } from '../kernel/project-of.ts'
import { repoNameOf } from '../kernel/repo-name.ts'
import { boundedRead } from './bounded.ts'
import { followFigures, readFollowShips } from './fix-follow.ts'
import { type Products, productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { percentile } from './stats.ts'
import { USAGE_TIMEOUT_MS } from './usage.ts'

/**
 * Where the subscription week went, in percent of a week: `usage.session_week_share` (usage-tracker's stored weights)
 * joined to the Issues over the sessions their leads' hooks reported. What an account really used, and so what expired,
 * comes from the accounts' reset ledger (and the newest reading for the running week), never from that sum: what the sum does not explain is "not known",
 * and so is every part that cannot be joined. Only Max sessions are in it.
 */

const DAY_MS = 86_400_000
const WEEK_MS = 7 * DAY_MS
/** How far before the oldest week the usage is read: a finished change began before the week it finished in. */
const BEFORE_DAYS = 14
/** A reset in the ledger is the window's end when it is this close: the picker's reset times move by seconds. */
const SAME_RESET_MS = 2 * 3_600_000

/** A week of one account of the plan, in weeks of a Max account (usage-tracker's `WEEK_UNITS`). */
const WEEK_UNITS: Readonly<Record<string, number>> = { max: 1, ultra: 2 }

const REVIEW_AGENTS = new Set(['reviewer', 'review-verifier'])
const HELPER_LANES = new Set(['subagent', 'fan_worker', 'agw_workflow'])

const Latest = z.object({ account: z.string(), used: z.number(), resets_at: z.coerce.date(), read_at: z.coerce.date() })
/** One observed weekly reset, as the accounts' reset ledger has it (`@software-factory/accounts` history). */
export interface LedgerReset {
  id: string
  /** epoch ms of the reset */
  at: number
  /** the reset time (epoch s) the window ended with */
  reset_at: number | null
  /** the percent used when it was reset */
  weekly: number | null
  /** it came before its scheduled time */
  manual: boolean
}

interface Ended {
  account: string
  ended_at: Date
  used: number
  early: boolean
  /** an early reset that also moved the schedule: a window ends there */
  moved: boolean
}

/** The ledger's resets; an early one moved the schedule when the reset after it (else the running window) names another time. */
function endedOf(ledger: readonly LedgerReset[], latest: readonly z.infer<typeof Latest>[]): Ended[] {
  const sorted = [...ledger].sort((a, b) => a.at - b.at)
  return sorted.flatMap((reset, i) => {
    if (reset.weekly === null) return []
    const next =
      sorted.slice(i + 1).find((r) => r.id === reset.id && r.reset_at !== null)?.reset_at ??
      (latest.find((l) => l.account === reset.id)?.resets_at.getTime() ?? Number.NaN) / 1000
    const moved = reset.manual && reset.reset_at !== null && Math.abs(next - reset.reset_at) > SAME_RESET_MS / 1000
    return [{ account: reset.id, ended_at: new Date(reset.at), used: reset.weekly, early: reset.manual, moved }]
  })
}
const Share = z.object({
  account: z.string(),
  kind: z.string().nullable(),
  session: z.coerce.string(),
  day: z.string(),
  family: z.string(),
  pct: z.coerce.number(),
  unweighed: z.boolean(),
})
type Share = z.infer<typeof Share>
const Session = z.object({
  id: z.coerce.string(),
  claude: z.string(),
  issue: z.string().nullable(),
  repo: z.string().nullable(),
  lane: z.string(),
  role: z.string().nullable(),
  agent: z.string().nullable(),
})
type Session = z.infer<typeof Session>
const Reported = z.object({ claude: z.string(), issue_id: z.string() })
const Work = z.object({
  id: z.string(),
  repo: z.string(),
  kind: z.string().nullable(),
  plan: z.string().nullable(),
  outcome: z.string().nullable(),
  closed_at: z.coerce.date().nullable(),
  tier: z.string().nullable(),
  effort: z.string().nullable(),
})
type Work = z.infer<typeof Work>

interface Span {
  account: string
  back: number
  from: number
  to: number
}

/** A reset that ends a window: a scheduled one, or an early one that set another time for the next. */
const endsWindow = (reset: Ended) => !reset.early || reset.moved

/**
 * Each account's windows, the running one (`back` 0) and the ones before it: back from its next scheduled reset, each
 * starting at the ledger reset that ended the one before, or a week earlier where the ledger has none.
 */
function spansOf(latest: readonly z.infer<typeof Latest>[], ended: readonly Ended[], now: Date, weeks: number): Span[] {
  return latest.flatMap(({ account, resets_at }) => {
    let to = resets_at.getTime()
    while (to <= now.getTime()) to += WEEK_MS
    const ends = ended.filter((e) => e.account === account && endsWindow(e)).map((e) => e.ended_at.getTime())
    return Array.from({ length: weeks + 1 }, (_, back) => {
      const stored = ends.filter((at) => at < to - SAME_RESET_MS && at > to - WEEK_MS - SAME_RESET_MS)
      const from = stored.length > 0 ? Math.max(...stored) : to - WEEK_MS
      const span = { account, back, from, to }
      to = from
      return span
    })
  })
}

/** What a session was. The first rule that fits wins: a lead's reviewer is a review, its other subagents are helpers. */
function kindOf(session: Session | undefined, work: Work | undefined): WeekKind {
  if (!session) return 'not known'
  if (session.role === 'reviewer' || (session.agent !== null && REVIEW_AGENTS.has(session.agent))) return 'reviews'
  if (HELPER_LANES.has(session.lane)) return 'helpers'
  if (session.role?.startsWith('member-')) return 'upkeep'
  if (session.lane === 'interactive' && session.role === null) return 'his own sittings'
  if (!work) return 'not known'
  return work.kind === 'chore' || work.plan?.endsWith('/upkeep') ? 'upkeep' : 'built'
}

const add = (into: Map<string, number>, key: string, value: number) => into.set(key, (into.get(key) ?? 0) + value)

/** The shares in percent of `total`, largest first, with what they leave of `used` as "not known". */
function sharesOf(parts: ReadonlyMap<string, number>, used: number, total: number): WeekShare[] {
  const known = [...parts].filter(([key]) => key !== NOT_KNOWN)
  const rest = used - known.reduce((sum, [, value]) => sum + value, 0)
  return [
    ...known.map(([key, value]) => ({ key, percent: (value / total) * 100 })).sort((a, b) => b.percent - a.percent),
    // a remainder of float noise is no share
    { key: NOT_KNOWN, percent: rest > 1e-9 ? (rest / total) * 100 : 0 },
  ]
}

interface Rows {
  latest: z.infer<typeof Latest>[]
  ended: Ended[]
  /** the product a repo belongs to (`config/products.json`), and whether its name is a work repo's */
  products: Products
  projects: Awaited<ReturnType<typeof loadProjects>>
}

interface Used {
  shares: Share[]
  sessions: Map<string, Session>
}

/** The Max rows of the view since `since`, and the sessions behind them. */
async function loadShares(sql: SQL, since: Date, timeoutMs: number): Promise<Used | null> {
  return boundedRead(sql, timeoutMs, async (tx) => {
    const [row] = await tx`
      SELECT to_regclass('usage.sessions') IS NOT NULL AND to_regclass('usage.session_week_share') IS NOT NULL AS present`
    if (!z.object({ present: z.boolean() }).parse(row).present) return null
    const shares = Share.array().parse(
      await tx`
        SELECT v.account, v.account_kind AS kind, v.session_id AS session, v.day::text AS day, v.family,
          coalesce(sum(v.week_pct), 0)::float8 AS pct, bool_or(v.week_pct IS NULL) AS unweighed
        FROM usage.session_week_share v
        WHERE v.day >= ${since.toISOString().slice(0, 10)}::date
        GROUP BY 1, 2, 3, 4, 5`,
    )
    const ids = [...new Set(shares.map((share) => share.session))]
    const sessions = Session.array().parse(
      await tx`
        SELECT s.id, split_part(s.source_session_id, ':', 1) AS claude, s.issue_id AS issue, s.repo, s.lane,
          s.lane_detail->>'role' AS role, s.lane_detail->>'subagent_type' AS agent
        FROM usage.sessions s WHERE s.id = ANY(${tx.array(ids, 'BIGINT')})`,
    )
    return { shares, sessions: new Map(sessions.map((s) => [s.id, s])) }
  })
}

/** The Issue of each session: the one whose lead's hooks reported its Claude session, else the one usage tagged it with. */
async function loadWork(sql: SQL, sessions: readonly Session[]) {
  const claude = [...new Set(sessions.map((s) => s.claude))]
  const reported = Reported.array().parse(
    await sql`
      SELECT DISTINCT payload->>'claudeSessionId' AS claude, issue_id FROM factory.lead_hook_events
      WHERE payload->>'claudeSessionId' = ANY(${sql.array(claude, 'TEXT')}) AND issue_id IS NOT NULL`,
  )
  const byClaude = new Map(reported.map((r) => [r.claude, r.issue_id]))
  const issueOf = new Map<string, string>()
  for (const s of sessions) {
    const issue = byClaude.get(s.claude) ?? (s.issue === null ? undefined : `issue_${s.issue}`)
    if (issue !== undefined) issueOf.set(s.id, issue)
  }
  const ids = [...new Set(issueOf.values())]
  const rows = Work.array().parse(
    await sql`
      SELECT i.id, i.repo, i.kind, i.plan, i.outcome, i.closed_at, l.tier, l.effort
      FROM factory.issues i
      LEFT JOIN LATERAL (
        SELECT e.payload->'seat'->>'tier' AS tier, e.payload->'seat'->>'effort' AS effort FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.kind = 'lead_started' AND e.result = 'applied' ORDER BY e.version LIMIT 1) l ON true
      WHERE i.id = ANY(${sql.array(ids, 'TEXT')})`,
  )
  return { issueOf, issues: new Map(rows.map((r) => [r.id, r])) }
}

const Finished = z.object({
  repo: z.string(),
  closed_at: z.coerce.date(),
})
const Watched = z.object({ issue_id: z.string(), answer: z.string() })

interface Quality {
  /** every change finished done since the oldest week shown, for the ships per product */
  finished: readonly z.infer<typeof Finished>[]
  /** the first watch of a change: passed or not */
  watched: ReadonlyMap<string, boolean>
  follow: Awaited<ReturnType<typeof readFollowShips>>
  now: Date
}

/** What became of the changes the weeks count, as `factory read seats` reads it: the first watch and the 72 hour fix-follow. */
async function loadQuality(sql: SQL, ids: readonly string[], since: Date, now: Date): Promise<Quality> {
  const finished = Finished.array().parse(
    await sql`
      SELECT repo, closed_at FROM factory.issues WHERE outcome IN ('done', 'healed') AND closed_at >= ${since}`,
  )
  const watched = Watched.array().parse(
    ids.length === 0
      ? []
      : await sql`
          SELECT DISTINCT ON (issue_id) issue_id, answer FROM factory.quality_watches
          WHERE watch = 1 AND answer IN ('passed', 'regressed') AND issue_id = ANY(${sql.array([...ids], 'TEXT')})
          ORDER BY issue_id`,
  )
  return {
    finished,
    watched: new Map(watched.map((w) => [w.issue_id, w.answer === 'passed'])),
    follow: await readFollowShips(sql, { from: since, to: now, issues: ids }),
    now,
  }
}

interface PriceOffer {
  kind: string
  from: number
  to: number
  words?: string
}

interface Context extends Rows, Used {
  offers: readonly PriceOffer[]
  quality: Quality
  issueOf: ReadonlyMap<string, string>
  issues: ReadonlyMap<string, Work>
  redact: boolean
}

/** One account's window of a week: what it gave, in percent of one Max week, and the shares that fall in it. */
interface Window {
  span: Span
  account: WeekAccount
  /** what of it was used; the whole window when no reading says, so that what nothing explains is "not known" */
  used: number
  unused: number | null
  left: number
  shares: Share[]
  /** no ledger reset and no usage falls in it */
  empty: boolean
}

function accountWindow(span: Span, context: Context): Window {
  const mine = context.shares.filter((s) => {
    const noon = Date.parse(`${s.day}T12:00:00Z`)
    return s.account === span.account && noon >= span.from && noon < span.to
  })
  const kind = context.shares.find((s) => s.account === span.account && s.kind !== null)?.kind
  const units = (kind && WEEK_UNITS[kind]) || 1
  const resets = context.ended.filter(
    (e) =>
      e.account === span.account &&
      e.ended_at.getTime() > span.from + SAME_RESET_MS &&
      e.ended_at.getTime() <= span.to + SAME_RESET_MS,
  )
  const running = span.back === 0
  const closing = running
    ? undefined
    : resets.find((e) => endsWindow(e) && Math.abs(e.ended_at.getTime() - span.to) <= SAME_RESET_MS)
  const early = resets.filter((e) => e.early && e !== closing).reduce((sum, e) => sum + e.used, 0)
  const last = running
    ? context.latest.find((l) => l.account === span.account && l.resets_at.getTime() > span.to - SAME_RESET_MS)?.used
    : closing?.used
  // a window a reset moved away from expired nothing: what was left was replaced
  const expired = running || last === undefined ? null : closing?.early ? 0 : 100 - last
  const usedPercent = last === undefined ? null : early + last
  const said = mine.reduce((sum, s) => sum + s.pct, 0)
  const used = usedPercent === null ? Math.max(said, 100 * units) : usedPercent * units
  const scale = said > used ? used / said : 1
  return {
    span,
    account: {
      account: span.account,
      from: new Date(span.from).toISOString(),
      to: new Date(span.to).toISOString(),
      units,
      usedPercent,
      unusedPercent: expired,
      scaled: scale < 1 ? scale : null,
    },
    used,
    unused: expired === null ? null : expired * units,
    left: running && last !== undefined ? (100 - last) * units : 0,
    shares: mine,
    empty: resets.length === 0 && mine.length === 0,
  }
}

/** Every share at the scale of the window it falls in, once: the week's parts and a change's figure are then the same. */
function scaleShares(windows: readonly Window[]): void {
  for (const window of windows) {
    const scale = window.account.scaled
    if (scale !== null) for (const share of window.shares) share.pct *= scale
  }
}

/** The product a session's repo (a name or a path) belongs to; a repo in no product stands for itself. */
function productName(repo: string, context: Context): string {
  // the usage records may name a repo with an owner before it (`someone/app`), an Issue names it bare
  const bare = repoNameOf(repo)
  const name = projectOf(context.projects, repo)?.name ?? bare.slice(bare.lastIndexOf('/') + 1)
  // asked of the name that would leave the server: a work project nested below an open one is work
  if (context.redact && context.products.isWork(name)) return WORK_REPO
  return context.products.productOf(name)
}

function weekOf(back: number, windows: readonly Window[], context: Context): SubscriptionWeek {
  const { sessions, issueOf, issues } = context
  const products = new Map<string, number>()
  const kinds = new Map<string, number>(WEEK_KINDS.map((kind) => [kind, 0]))
  const models = new Map<string, number>()
  const mine = windows.filter((w) => w.span.back === back)

  for (const share of mine.flatMap((w) => w.shares)) {
    const session = sessions.get(share.session)
    const work = issues.get(issueOf.get(share.session) ?? '')
    const repo = session?.repo ?? work?.repo ?? null
    add(products, repo === null ? NOT_KNOWN : productName(repo, context), share.pct)
    add(kinds, kindOf(session, work), share.pct)
    add(models, /^[a-z]+$/.test(share.family) ? share.family : NOT_KNOWN, share.pct)
  }

  const used = mine.reduce((sum, w) => sum + w.used, 0)
  const read = mine.flatMap((w) => (w.unused === null ? [] : [w.unused]))
  const unused = read.length === 0 ? null : read.reduce((sum, value) => sum + value, 0)
  const left = mine.reduce((sum, w) => sum + w.left, 0)
  const total = used + (unused ?? 0) + left
  const parts = (of: ReadonlyMap<string, number>) => (total > 0 ? sharesOf(of, used, total) : [])
  return {
    back,
    running: back === 0,
    accounts: mine.map((w) => w.account).sort((a, b) => a.account.localeCompare(b.account)),
    unusedPercent: unused === null || total === 0 ? null : (unused / total) * 100,
    leftPercent: total > 0 ? (left / total) * 100 : 0,
    byProduct: productsWithShips(parts(products), mine, context),
    byKind: parts(kinds),
    byModel: parts(models),
    seats: total > 0 ? seatsOf(mine, windows, total, context) : [],
    offers: offersOf(mine, context.offers),
  }
}

function offersOf(week: readonly Window[], offers: readonly PriceOffer[]): string[] {
  const to = Math.max(...week.map((w) => w.span.to))
  return offers.flatMap((offer) =>
    offer.kind === 'price' && offer.words && offer.from < to && offer.to > to - WEEK_MS ? [offer.words] : [],
  )
}

/** Each product's share with the changes it finished done in the week; one that finished changes and used nothing has a row too. */
function productsWithShips(shares: readonly WeekShare[], week: readonly Window[], context: Context): WeekProduct[] {
  const to = Math.max(...week.map((w) => w.span.to))
  const ships = new Map<string, number>()
  for (const change of context.quality.finished) {
    const closed = change.closed_at.getTime()
    if (closed > to - WEEK_MS && closed <= to) add(ships, productName(change.repo, context), 1)
  }
  const named = new Set(shares.map((share) => share.key))
  const unused = [...ships.keys()].filter((key) => !named.has(key)).map((key) => ({ key, percent: 0 }))
  return [...shares, ...unused].map((share) => ({ ...share, ships: ships.get(share.key) ?? 0 }))
}

/** The changes finished in the week (the seven days up to its last reset): the median percent each seat's took. */
function seatsOf(week: readonly Window[], all: readonly Window[], total: number, context: Context): WeekSeat[] {
  const to = Math.max(...week.map((w) => w.span.to))
  const took = new Map<string, number>()
  const unweighed = new Set<string>()
  for (const share of all.flatMap((w) => w.shares)) {
    const issue = context.issueOf.get(share.session)
    if (issue === undefined) continue
    add(took, issue, share.pct)
    if (share.unweighed) unweighed.add(issue)
  }
  const bySeat = new Map<string, { id: string; pct: number }[]>()
  for (const [id, pct] of took) {
    const work = context.issues.get(id)
    const closed = work?.closed_at?.getTime()
    if (!work || closed === undefined || closed <= to - WEEK_MS || closed > to) continue
    if ((work.outcome !== 'done' && work.outcome !== 'healed') || unweighed.has(id) || work.tier === null) continue
    const seat = [work.tier, work.effort].filter(Boolean).join(' ')
    bySeat.set(seat, [...(bySeat.get(seat) ?? []), { id, pct: (pct / total) * 100 }])
  }
  const { watched, follow, now } = context.quality
  return [...bySeat]
    .map(([seat, list]) => {
      const ids = new Set(list.map((change) => change.id))
      const passes = [...ids].flatMap((id) => watched.get(id) ?? [])
      const followed = followFigures(
        follow.filter((ship) => ids.has(ship.issue_id)),
        now,
      )
      return {
        seat,
        changes: list.length,
        medianPercent:
          percentile(
            list.map((change) => change.pct),
            0.5,
          ) ?? 0,
        firstWatched: passes.length,
        firstPassed: passes.filter(Boolean).length,
        fixedDue: followed.due72h,
        fixedAgain: followed.followed72h,
      }
    })
    .sort((a, b) => b.changes - a.changes || a.seat.localeCompare(b.seat))
}

/**
 * The running week and the `weeks` full ones before it. `redact` names a work repo `work-repo`. A usage database that
 * cannot be read is said in `unavailable`, with no figures; the factory's own reads are not caught.
 */
export async function readWeekSpend(
  sql: SQL,
  input: {
    now: Date
    weeks: number
    redact: boolean
    resets: readonly LedgerReset[]
    /** `config/products.json` as read; absent, every repo is its own product */
    productsFile?: unknown
    timeoutMs?: number
    /** the provider's offers (`offers.json`), times in epoch ms */
    offers?: readonly PriceOffer[]
    /** since when there are no figures should this read find none: the caller's last good one */
    lastReadAt?: Date
  },
): Promise<WeekSpendModel> {
  const generatedAt = input.now.toISOString()
  const latest = Latest.array().parse(
    await sql`
      SELECT DISTINCT ON (account) account, weekly_used AS used, weekly_resets_at AS resets_at, read_at
      FROM factory.capacity_readings WHERE weekly_used IS NOT NULL AND weekly_resets_at IS NOT NULL
      ORDER BY account, id DESC`,
  )
  // the oldest the weeks shown can reach (the next reset is up to a week ahead), and what a finished change began before it
  const since = new Date(input.now.getTime() - (input.weeks + 1) * WEEK_MS - BEFORE_DAYS * DAY_MS)
  let usage: Used | null
  try {
    usage = await loadShares(sql, since, input.timeoutMs ?? USAGE_TIMEOUT_MS)
  } catch {
    usage = null
  }
  if (!usage) {
    const unavailableSince = (input.lastReadAt ?? input.now).toISOString()
    return { generatedAt, unavailable: 'the usage database cannot be read', unavailableSince, weeks: [] }
  }
  const ended = endedOf(input.resets, latest).filter((e) => e.ended_at > since)
  const projects = await loadProjects(sql)
  const work = await loadWork(sql, [...usage.sessions.values()])
  const context: Context = {
    ...usage,
    ...work,
    quality: await loadQuality(sql, [...work.issues.keys()], since, input.now),
    latest,
    ended,
    projects,
    products: productsOf(input.productsFile, { order: [], of: () => 'Other' }, projects),
    redact: input.redact,
    offers: input.offers ?? [],
  }
  // windows further back than shown, as far as the usage is read (accounts reset up to a week apart): a change's
  // figure sums shares of windows only, so every one of them is at its window's scale
  const further = input.weeks + BEFORE_DAYS / 7 + 1
  const all = spansOf(latest, ended, input.now, further).map((span) => accountWindow(span, context))
  // an account no longer read (removed, renamed) keeps its last reading for ever: it gets no window without data
  const read = new Set(latest.filter((l) => input.now.getTime() - l.read_at.getTime() < WEEK_MS).map((l) => l.account))
  const windows = all.filter((w) => read.has(w.account.account) || !w.empty)
  scaleShares(windows)
  const backs = latest.length === 0 ? [] : Array.from({ length: input.weeks + 1 }, (_, back) => back)
  return {
    generatedAt,
    unavailable: null,
    unavailableSince: null,
    weeks: backs.map((back) => weekOf(back, windows, context)),
  }
}
