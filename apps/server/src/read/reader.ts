import {
  drainLapsed,
  holdKindOf,
  ISSUE_LIST_DEFAULT_LIMIT,
  ISSUE_LIST_MAX_LIMIT,
  READ_API_VERSION,
  type ReadAccountQuota,
  type ReadHealthLine,
  type ReadIssueCards,
  type ReadIssueDetail,
  type ReadIssueSet,
  type ReadOverview,
  type ReadSessionCard,
  type ReadUptime,
  workCountsOf,
  type StreamAsk,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { readAccounts } from './accounts.ts'
import { readAsks } from './asks.ts'
import { stoppingSql } from './bounded.ts'
import { countYours } from './needs.ts'
import { countCards, issueDetail, issueDetails, type IssueScope, listCards } from './issues.ts'
import type { QueueReasons } from './flow.ts'
import { type LineSources, readHealthLines } from './lines.ts'
import { redactHealth, redactIssueCard, redactIssueDetail, redactOverview, redactSessionCard } from './surface.ts'
import { deriveLeads, issueRefOf, loadAttempts, loadBriefs, type SessionDeps } from './sessions.ts'
import type { AtWorkFeed } from './at-work-push.ts'
import type { NowFeed } from './now-push.ts'
import { follow, resolveCursor, type StreamEvent } from './stream.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'
import { sayLine } from './say.ts'
import { lastSentences } from './sentences.ts'

export interface ReadDeps extends SessionDeps, LineSources {
  /** how often the change stream looks for news */
  streamPollMs: number
  /** why each queued Issue stays queued (the capacity use case reads the host); absent or failing, a queued card says the general sentence */
  queueReasons?: () => Promise<QueueReasons | null>
  /** the monitors' last good count, or null (off, never read, too old); absent is null */
  uptime?: () => ReadUptime | null
}

/** `redact`: the caller holds the read token, and a work repo loses its text (`surface.ts`). */
export interface Surface {
  redact: boolean
}

/** Sessions `/v1/sessions` looks at without an Issue: the newest, a page of this many unless `limit` says otherwise. */
const SESSION_LIMIT = 200
const SESSION_LIMIT_MAX = 1000

/** One page of session cards; `next` is the `before` of the following page, null when this one reached the oldest. */
export interface SessionPage {
  sessions: ReadSessionCard[]
  next: string | null
}

const clampLimit = (limit: number | undefined): number =>
  Math.min(Math.max(limit ?? ISSUE_LIST_DEFAULT_LIMIT, 1), ISSUE_LIST_MAX_LIMIT)

/** The read API as the routes use it: every answer is built here, whole, from the stored facts. */
export interface ReadApi {
  overview(input: Surface): Promise<ReadOverview>
  issues(
    input: Surface & { scope: IssueScope; limit?: number; repo?: string; filerSession?: string; filedBy?: string },
  ): Promise<ReadIssueCards>
  /** `issue_12` or `12`; null when there is no such Issue or the text is no Issue; `signal` aborted, no further query is sent */
  issue(input: Surface & { id: string; signal?: AbortSignal }): Promise<ReadIssueDetail | null>
  /** several Issues in the order asked (`issue_<n>`), each with its running lead's last sentence; `signal` as of `issue` */
  issueSet(input: Surface & { ids: readonly string[]; signal?: AbortSignal }): Promise<ReadIssueSet>
  sessions(
    input: Surface & { issue?: string; role?: string; live?: boolean; limit?: number; before?: Date },
  ): Promise<SessionPage | null>
  session(input: Surface & { id: string }): Promise<ReadSessionCard | null>
  health(input: Surface): Promise<ReadHealthLine[]>
  accounts(): Promise<ReadAccountQuota[]>
  /** opens the stream after validating its cursor, so a bad one is an error before any byte is sent */
  stream(input: {
    since?: string
    issue?: string
    signal: AbortSignal
    asks?: readonly StreamAsk[]
    atWork?: AtWorkFeed
    now?: NowFeed
  }): Promise<AsyncGenerator<StreamEvent>>
}

const Sentence = z.object({ session: z.string(), text: z.string(), at: z.coerce.date() })

/** Each session's last sentence as its one line; a session that said nothing has no entry. */
async function saidOf(sql: SQL, sessions: readonly string[]): Promise<Map<string, { words: string; at: string }>> {
  const rows = (await lastSentences(sql, sessions)).map((row) => Sentence.parse(row))
  return new Map(
    rows.flatMap((row) => {
      const words = sayLine(row.text)
      return words === null ? [] : [[row.session, { words, at: row.at.toISOString() }] as const]
    }),
  )
}

export function createReader(deps: ReadDeps): ReadApi {
  const { sql, clock } = deps

  const quotaOf = async (from = sql): Promise<Map<string, ReadAccountQuota>> =>
    new Map((await readAccounts(from, clock.now())).map((account) => [account.account, account]))

  const queueOf = async (): Promise<QueueReasons | null> => (await deps.queueReasons?.().catch(() => null)) ?? null

  async function overview({ redact }: Surface): Promise<ReadOverview> {
    const now = clock.now()
    const openProjects = redact ? await loadOpenProjects(sql) : []
    const accounts = await readAccounts(sql, now)
    const quota = new Map(accounts.map((account) => [account.account, account]))
    const open: { id: string; state: string; wait_reason: string | null }[] = await sql`
      SELECT id, state, wait_reason FROM factory.issues WHERE state <> 'closed'`
    // one capacity read serves both the counts and the cards
    let asked: Promise<QueueReasons | null> | undefined
    const queueOnce = (): Promise<QueueReasons | null> => (asked ??= queueOf())
    const reasons = open.some((row) => row.state === 'queued') ? await queueOnce() : null
    const work = workCountsOf(
      open.map((row) => ({
        state: row.state,
        waitReason: row.wait_reason,
        queueKind: holdKindOf(reasons?.get(row.id)),
      })),
    )
    const [{ asks, humanQueue }, yours, health, issues, states] = await Promise.all([
      readAsks(sql, now),
      countYours(sql, now),
      readHealthLines(sql, { now, accounts, sources: deps }),
      listCards(deps, { scope: 'open', limit: ISSUE_LIST_MAX_LIMIT, quota, queue: queueOnce, redact }),
      sql`SELECT project, state, until FROM factory.capacity_queue_states` as Promise<
        { project: string; state: 'run' | 'drain'; until: Date | null }[]
      >,
    ])
    // a drain past its end holds nothing
    const liveStates = states.map((row) => (drainLapsed(row, now) ? { ...row, state: 'run' as const } : row))
    const body: ReadOverview = {
      version: READ_API_VERSION,
      now: now.toISOString(),
      builtAt: now.toISOString(),
      counts: {
        work,
        yours,
        asks: asks.length,
        humanQueue: humanQueue.filter((ask) => !ask.stale).length,
        health: health.length,
      },
      asks,
      humanQueue,
      health,
      accounts,
      uptime: deps.uptime?.() ?? null,
      issues,
      queue: {
        effective: liveStates.find((row) => row.project === '')?.state ?? 'run',
        spawns: [],
        // a work project's name is its words: under the read token its scope is not listed
        projects: Object.fromEntries(
          liveStates
            .filter((row) => row.project !== '' && !(redact && isWorkRepo(row.project, openProjects)))
            .map((row) => [row.project, row.state]),
        ),
      },
    }
    return redact ? redactOverview(body) : body
  }

  async function sessions(
    input: Surface & { issue?: string; role?: string; live?: boolean; limit?: number; before?: Date },
  ): Promise<SessionPage | null> {
    const ref = input.issue === undefined ? undefined : issueRefOf(input.issue)
    if (ref === null) return null
    const limit = Math.min(Math.max(input.limit ?? SESSION_LIMIT, 1), SESSION_LIMIT_MAX)
    const attempts = await loadAttempts(sql, ref ? [ref] : null, limit, input.live, input.before ?? null)
    const briefs = await loadBriefs(sql, [...new Set(attempts.map((a) => a.issue_id))])
    const { leads } = await deriveLeads(deps, { attempts, briefs, quota: await quotaOf() })
    const cards = leads
      .map((lead) => (input.redact ? redactSessionCard(lead.card) : lead.card))
      .filter(
        (card) => (input.role === undefined || card.role === input.role) && (!input.live || card.state !== 'dead'),
      )
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || a.id.localeCompare(b.id))
    // an Issue's own list is whole; a full page of the newest attempts has an older page behind it
    const oldest = ref ? null : attempts.length >= limit ? attempts[attempts.length - 1] : null
    return { sessions: cards, next: oldest ? oldest.first_try_at.toISOString() : null }
  }

  return {
    overview,
    sessions,

    async issues({ redact, scope, limit, repo, filerSession, filedBy }) {
      const filter = {
        scope,
        limit: clampLimit(limit),
        ...(repo === undefined ? {} : { repo }),
        ...(filerSession === undefined ? {} : { filerSession }),
        ...(filedBy === undefined ? {} : { filedBy }),
      }
      const cards = await listCards(deps, { ...filter, quota: await quotaOf(), queue: queueOf, redact })
      // a short list is all of it: only a full one asks the database for the number behind it
      const total = cards.length < filter.limit ? cards.length : Math.max(cards.length, await countCards(sql, filter))
      return { issues: redact ? cards.map(redactIssueCard) : cards, total, omitted: total - cards.length }
    },

    async issue({ redact, id, signal }) {
      const ref = issueRefOf(id)
      if (!ref) return null
      const own = signal ? { ...deps, sql: stoppingSql(sql, signal) } : deps
      const detail = await issueDetail(own, { id: ref, quota: await quotaOf(own.sql), queue: queueOf, redact })
      if (!detail) return null
      return redact ? redactIssueDetail(detail) : detail
    },

    async issueSet({ redact, ids, signal }) {
      const own = signal ? { ...deps, sql: stoppingSql(sql, signal) } : deps
      const found = await issueDetails(own, { ids, quota: await quotaOf(own.sql), queue: queueOf, redact })
      const said = await saidOf(
        own.sql,
        // a work repo's words are not the read token's; `visible` is the card's work flag
        [...found.values()].flatMap((detail) => (detail.lead && !(redact && detail.visible) ? [detail.lead] : [])),
      )
      return {
        at: clock.now().toISOString(),
        issues: ids.map((id) => {
          const detail = found.get(id)
          return {
            id,
            issue: detail ? (redact ? redactIssueDetail(detail) : detail) : null,
            said: (detail?.lead && said.get(detail.lead)) || null,
          }
        }),
      }
    },

    async session({ redact, id }) {
      const match = /^lead-([1-9][0-9]*)-[1-9][0-9]*$/.exec(id)
      if (!match?.[1]) return null
      const found = await sessions({ redact, issue: match[1] })
      return found?.sessions.find((card) => card.id === id) ?? null
    },

    async health({ redact }) {
      const now = clock.now()
      const lines = await readHealthLines(sql, { now, accounts: await readAccounts(sql, now), sources: deps })
      return redact ? lines.map(redactHealth) : lines
    },

    accounts: () => readAccounts(sql, clock.now()),

    async stream({ since, issue, signal, asks = [], atWork, now }) {
      const cursor = await resolveCursor(sql, since)
      return follow(sql, { cursor, issue: issue ?? null, pollMs: deps.streamPollMs, signal, asks, atWork, now })
    },
  }
}
