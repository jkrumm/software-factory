import {
  ErrorBody,
  ISSUE_ID_META,
  ReadHealthList,
  ISSUE_LIST_MAX_LIMIT,
  ReadIssueCards,
  ReadIssueDetail,
  ReadIssueSet,
  IssueSetQuery,
  ReadOverview,
  ReadSessionCard,
  ReadSessionCards,
  STREAM_ASKS,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import { type ReadApi } from '../read/reader.ts'
import { issueRefOf } from '../read/sessions.ts'
import { CursorGone, encodeFrame, streamResponse } from '../read/stream.ts'
import { noteChange, sharedRun } from '../kernel/fresh-for.ts'
import { atWorkFeed } from '../read/at-work-push.ts'
import { nowFeed } from '../read/now-push.ts'
import type { AtWorkReader } from './read-at-work.ts'
import { type NowRunner, PUSHED_NOW } from './read-now.ts'
import { readLine, type Turns } from '../kernel/turns.ts'
import { callerOf } from './auth.ts'
import { errorResponses } from './errors.ts'
import { pollMode, polled } from './read-models.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })

const unavailable = () => failure(503, 'the read API is not wired in this process', 'unavailable')

const gone = (error: CursorGone): Response => failure(410, error.message, 'cursor_gone')

const Id = z.object({ id: z.string() })

/** The read token's callers get a work repo's text redacted (`read/surface.ts`). */
const surfaceOf = (request: Request) => ({ redact: callerOf(request) === 'read' })

/**
 * The read API (`/v1`, `docs/architecture.md`) and the change stream. GET only; the policy lets the owner, an
 * agent and the read token through (`api/policy.ts`, `GET /v1/*`). Unbound (the OpenAPI document alone), the routes answer 503.
 */
export const readRoutes = (
  read: ReadApi | undefined,
  draining?: AbortSignal,
  line: Turns = readLine(),
  atWork?: AtWorkReader,
  counts?: NowRunner,
) => {
  /**
   * `GET /v1/issues` builds every card of the list (the stored events, the quota, the queue reasons): 1,178 of the 4,672
   * slow answers of 2026-12-19, p95 5.8 s at a load of 41. Identical concurrent asks share one run; a Console poll
   * (`x-factory-poll`) is also served a finished answer for 30 s, never one older than a person's write (`noteWrite`).
   * Every other reader (the CLI, a script) reads fresh.
   */
  const issuesRun = sharedRun(async (key: string) => {
    if (!read) return null
    const ask = JSON.parse(key.slice(0, key.lastIndexOf('|'))) as Parameters<ReadApi['issues']>[0]
    return ReadIssueCards.parse(await read.issues(ask))
  }, polled)
  const issueRun = sharedRun(
    async (key: string, signal) => {
      const { id, redact } = JSON.parse(key) as { id: string; redact: boolean }
      const detail = await read?.issue({ id, redact, signal })
      return detail ? ReadIssueDetail.parse(detail) : null
    },
    { line },
  )
  const issueSetRun = sharedRun(
    async (key: string, signal) => {
      const { ids, redact } = JSON.parse(key) as { ids: string[]; redact: boolean }
      const model = await read?.issueSet({ ids, redact, signal })
      return model ? ReadIssueSet.parse(model) : null
    },
    { line },
  )
  return (
    new Elysia({ prefix: '/v1' })
      .get(
        '/overview',
        async ({ request }) =>
          read ? Response.json(ReadOverview.parse(await read.overview(surfaceOf(request)))) : unavailable(),
        {
          response: { 200: ReadOverview, ...errorResponses(503) },
          detail: {
            operationId: 'read.overview',
            summary: 'counts, what waits on the owner, health lines, accounts, the queue state and the open Issues',
          },
        },
      )
      .get(
        '/issues',
        async ({ request, query }) => {
          if (!read) return unavailable()
          const ask = {
            ...surfaceOf(request),
            // asking what became of what a session, loop or member filed lists the closed ones too
            scope:
              query.state ?? (query['filer-session'] === undefined && query['filed-by'] === undefined ? 'open' : 'all'),
            filerSession: query['filer-session'],
            filedBy: query['filed-by'],
            limit: query.limit,
            repo: query.repo,
          }
          // JSON drops the undefined fields, so equal asks make one key
          const cards = await issuesRun(`${JSON.stringify(ask)}|${pollMode(request)}`)
          return cards ? Response.json(cards) : unavailable()
        },
        {
          query: z.object({
            state: z.enum(['open', 'closed', 'all']).optional(),
            limit: z.coerce.number().int().min(1).max(ISSUE_LIST_MAX_LIMIT).optional(),
            repo: z.string().min(1).max(200).optional(),
            'filer-session': z.string().min(1).max(128).optional(),
            'filed-by': z.string().min(1).max(60).optional(),
          }),
          response: { 200: ReadIssueCards, ...errorResponses(400, 503) },
          detail: {
            operationId: 'issue.list',
            summary:
              'Issue cards, newest activity first; --filer-session <id> lists what that session filed, closed ones too unless --state says otherwise; --filed-by <name> lists what that loop or member filed',
          },
        },
      )
      .get(
        '/issues/:id',
        async ({ request, params }) => {
          if (!read) return unavailable()
          const id = issueRefOf(params.id)
          if (!id)
            return failure(
              400,
              `${params.id} is not an Issue (issue_12 or 12); a plan row's key (ren-...) is no Issue id: \`factory plan show <project>\` lists each row with its Issue`,
              'invalid_request',
            )
          const detail = await issueRun(JSON.stringify({ id, ...surfaceOf(request) }), request.signal)
          return detail ? Response.json(detail) : failure(404, `no Issue ${params.id}`, 'not_found')
        },
        {
          params: Id,
          response: { 200: ReadIssueDetail, ...errorResponses(400, 404, 503) },
          detail: {
            operationId: 'issue.show',
            summary:
              'one Issue with its timeline, evidence, asks and sessions (issue_12 or 12); several ids read several',
          },
        },
      )
      .get(
        '/issue-set',
        async ({ request, query }) => {
          if (!read) return unavailable()
          const ids = query.ids.split(',').flatMap((id) => issueRefOf(id) ?? [])
          const model = await issueSetRun(JSON.stringify({ ids, ...surfaceOf(request) }), request.signal)
          return model ? Response.json(model) : unavailable()
        },
        {
          query: IssueSetQuery,
          response: { 200: ReadIssueSet, ...errorResponses(400, 503) },
          detail: {
            operationId: 'issue.show-set',
            summary:
              "several Issues at once in the order asked, each as issue show reads it, with its lead's last sentence",
            // `factory issue show 1 2 3` calls it (`apps/cli/src/issue-show.ts`)
            'x-cli': { hidden: true },
          },
        },
      )
      .get(
        '/sessions',
        async ({ request, query }) => {
          if (!read) return unavailable()
          const page = await read.sessions({
            ...surfaceOf(request),
            issue: query.issue,
            role: query.role,
            live: query.live === '1',
            limit: query.limit,
            ...(query.before === undefined ? {} : { before: new Date(query.before) }),
          })
          if (page === null) return failure(400, `${query.issue} is not an Issue (issue_12 or 12)`, 'invalid_request')
          return Response.json(ReadSessionCards.parse(page))
        },
        {
          query: z.object({
            issue: z.string().meta(ISSUE_ID_META).optional(),
            role: z.string().optional(),
            live: z.enum(['1']).optional(),
            limit: z.coerce.number().int().min(1).max(1000).optional(),
            before: z.string().datetime().optional().meta({
              description:
                'the `next` of the previous page: only attempts first tried before this instant (newest first)',
            }),
          }),
          response: { 200: ReadSessionCards, ...errorResponses(400, 503) },
          detail: {
            operationId: 'read.sessions',
            summary:
              "lead sessions: an Issue's, or the newest 200 (limit up to 1000); live=1 leaves ended ones out; `next` is the `before` of the next page",
          },
        },
      )
      .get(
        '/sessions/:id',
        async ({ request, params }) => {
          if (!read) return unavailable()
          const card = await read.session({ ...surfaceOf(request), id: params.id })
          return card
            ? Response.json(ReadSessionCard.parse(card))
            : failure(404, `no session ${params.id}`, 'not_found')
        },
        {
          params: Id,
          response: { 200: ReadSessionCard, ...errorResponses(404, 503) },
          detail: { operationId: 'read.session', summary: 'one lead session by its key (lead-<n>-<attempt>)' },
        },
      )
      .get(
        '/health',
        async ({ request }) =>
          read ? Response.json(ReadHealthList.parse({ health: await read.health(surfaceOf(request)) })) : unavailable(),
        {
          response: { 200: ReadHealthList, ...errorResponses(503) },
          detail: {
            operationId: 'read.health',
            summary: 'lines that need a look: the door, accounts, loops, a blocked checkout',
          },
        },
      )
      // The stream is server-sent events, not a JSON answer the CLI generator can parse: hidden from the document.
      .get(
        '/stream',
        async ({ request, query }) => {
          if (!read) return unavailable()
          const issue = query.issue === undefined ? undefined : issueRefOf(query.issue)
          if (issue === null) return failure(400, `${query.issue} is not an Issue (issue_12 or 12)`, 'invalid_request')
          const abort = new AbortController()
          request.signal.addEventListener('abort', () => abort.abort())
          try {
            const events = await read.stream({
              since: query.since ?? request.headers.get('last-event-id') ?? undefined,
              issue,
              // an ask with no key in the query below does not compile here
              asks: STREAM_ASKS.filter((ask) => query[ask] === '1'),
              ...(query['at-work'] && atWork
                ? {
                    atWork: atWorkFeed({
                      read: () => atWork('at-work|poll'),
                      heard: noteChange,
                      lockMarks: atWork.lockMarks,
                    }),
                  }
                : {}),
              ...(query.now && counts ? { now: nowFeed({ read: () => counts(PUSHED_NOW), heard: noteChange }) } : {}),
              // the stream also ends at the server's stop: it would never answer by itself
              signal: draining ? AbortSignal.any([abort.signal, draining]) : abort.signal,
            })
            return streamResponse(events, abort, encodeFrame)
          } catch (error) {
            if (error instanceof CursorGone) return gone(error)
            throw error
          }
        },
        {
          query: z.object({
            since: z.string().optional(),
            issue: z.string().meta(ISSUE_ID_META).optional(),
            beat: z.literal('1').optional(),
            'at-work': z.literal('1').optional(),
            now: z.literal('1').optional(),
          }),
          detail: { hide: true },
        },
      )
  )
}
