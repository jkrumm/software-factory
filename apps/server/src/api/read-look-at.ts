import {
  ErrorBody,
  KEPT_READS,
  LookAtModel,
  LookAtQuery,
  LookedAnswer,
  LookedBody,
  NotUsefulAnswer,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { Elysia } from 'elysia'
import type * as z from 'zod'
import { markLooked } from '../adapters/postgres/looked-store.ts'
import { markNotUseful } from '../adapters/postgres/owner-mark-store.ts'
import * as shelf from '../app/library-shelf.ts'
import { sharedRun } from '../kernel/fresh-for.ts'
import { readLookAt } from '../read/look-at.ts'
import { readProductsFile } from '../read/roadmap.ts'
import type { KeptPicture } from '../read/ship-shown.ts'
import { callerOf } from './auth.ts'
import { errorResponses } from './errors.ts'
import { polled, screenMode } from './read-models.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** What "Look at" reads from and writes to. */
export interface LookAtDeps {
  sql: SQL
  productsFile?: string
  /** whether a ship's picture is still kept (`Pictures.has`); absent, no entry has one */
  keptPicture?: KeptPicture
  now?: () => Date
}

const unavailable = Response.json(
  ErrorBody.parse({ error: 'the look-at read is not wired in this process', code: 'unavailable' }),
  { status: 503 },
)

const invalid = (error: string) => Response.json(ErrorBody.parse({ error, code: 'invalid_subject' }), { status: 422 })

/**
 * An Issue, a plan (`<project>/<plan>`) or a document. A document keeps its own opened time too
 * (`POST /v1/artifacts/:id/read`), which moves only every ten minutes: a click in the list counts at once.
 */
const SUBJECT = /^(issue_[1-9][0-9]*|artifact_[A-Za-z0-9-]+|[^/]+\/[^/]+)$/

/**
 * The Console's ask is answered with a finished answer for 15 s, then, up to 60 s, with that one while a new one is read
 * behind it. What he opens or calls not useful, or a change the ask names, drops it: the next ask reads anew.
 */
const LOOK_FRESH_MS = 15_000
const LOOK_STALE_MS = 60_000

/** `GET /v1/look-at` and `POST /v1/looked`. The read token gets a work repo's entries without words. */
export const lookAtRoutes = (deps: LookAtDeps | undefined) => {
  const read = async (key: string) => {
    if (!deps) return null
    const { query, redact } = JSON.parse(key.slice(0, key.lastIndexOf('|'))) as {
      query: z.infer<typeof LookAtQuery>
      redact: boolean
    }
    return LookAtModel.parse(
      await readLookAt(deps.sql, {
        now: (deps.now ?? (() => new Date()))(),
        shelf,
        productsFile: await readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE),
        keptPicture: deps.keptPicture,
        at: query.at === undefined ? undefined : new Date(query.at),
        since: query.since === undefined ? undefined : new Date(query.since),
        all: query.all === 'true',
        seen: query.seen === 'true',
        redact,
      }),
    )
  }
  const run = sharedRun(read, {
    keepMs: LOOK_FRESH_MS,
    staleMs: LOOK_STALE_MS,
    keeps: polled.keeps,
    movedBy: KEPT_READS['look-at'],
  })
  return new Elysia({ prefix: '/v1' })
    .get(
      '/look-at',
      async ({ request, query }) => {
        if (!deps) return unavailable
        const asked = JSON.stringify({ query, redact: callerOf(request) === 'read' })
        const model = await run(`${asked}|${screenMode(request)}`)
        return model ? Response.json(model) : unavailable
      },
      {
        query: LookAtQuery,
        response: { 200: LookAtModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.look-at',
          summary:
            'what to check out: at most five and `more`, one a plan and one per version bump with its members: results to try, finished plans with a figure or picture, answered marks, other results, then documents, then upkeep and bumps; `all=true` lists all newest first, `seen=true` what he opened in seven days, `at` the list as it stood then',
        },
      },
    )
    .post(
      '/not-useful',
      async ({ body }) => {
        if (!deps) return unavailable
        if (!SUBJECT.test(body.subject)) return invalid('subject: issue_<n>, artifact_<n> or <project>/<plan>')
        const at = (deps.now ?? (() => new Date()))()
        await markNotUseful(deps.sql, body.subject, at)
        return Response.json(NotUsefulAnswer.parse({ subject: body.subject, notUseful: true }))
      },
      {
        body: LookedBody,
        response: { 200: NotUsefulAnswer, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'result.not-useful',
          'x-cli': { hidden: true },
          summary: 'the owner calls a result not useful: it leaves "Look at"; not-useful/undo takes it back',
        },
      },
    )
    .post(
      '/not-useful/undo',
      async ({ body }) => {
        if (!deps) return unavailable
        if (!SUBJECT.test(body.subject)) return invalid('subject: issue_<n>, artifact_<n> or <project>/<plan>')
        await markNotUseful(deps.sql, body.subject, null)
        return Response.json(NotUsefulAnswer.parse({ subject: body.subject, notUseful: false }))
      },
      {
        body: LookedBody,
        response: { 200: NotUsefulAnswer, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'result.not-useful-undo',
          'x-cli': { hidden: true },
          summary: 'Undo of "not useful" on a result',
        },
      },
    )
    .post(
      '/looked',
      async ({ body }) => {
        if (!deps) return unavailable
        if (!SUBJECT.test(body.subject)) return invalid('subject: issue_<n>, artifact_<n> or <project>/<plan>')
        const at = (deps.now ?? (() => new Date()))()
        await markLooked(deps.sql, body.subject, at)
        return Response.json(LookedAnswer.parse({ subject: body.subject, at: at.toISOString() }))
      },
      {
        body: LookedBody,
        response: { 200: LookedAnswer, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'looked.add',
          'x-cli': { hidden: true },
          summary: 'the owner opened an entry of "Look at": it leaves the list',
        },
      },
    )
}
