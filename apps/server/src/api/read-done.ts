import { DONE_FROM_MAX_DAYS, DoneModel, DoneQuery, ErrorBody } from '@software-factory/contract'
import type { SQL } from 'bun'
import { Elysia } from 'elysia'
import { defaultFrom, readDone } from '../read/done.ts'
import { readProjectGroups } from '../read/project-groups.ts'
import { readProductsFile } from '../read/roadmap.ts'
import { callerOf } from './auth.ts'
import { errorResponses } from './errors.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** What the done read reads from: the database, the owner's groups and the products file (both as the roadmap's). */
export interface DoneDeps {
  sql: SQL
  /** the owner's Herdr groups file; absent or unreadable, every project is in Other */
  projectGroupsFile?: string
  /** the products file; unset, `config/products.json` */
  productsFile?: string
  now?: () => Date
}

const unavailable = Response.json(
  ErrorBody.parse({ error: 'the done read is not wired in this process', code: 'unavailable' }),
  {
    status: 503,
  },
)

const invalid = (message: string) =>
  Response.json(ErrorBody.parse({ error: message, code: 'invalid_window' }), { status: 422 })

/**
 * `GET /v1/done?from=&to=`, in a plugin of its own so the hot read-models file stays out of the merge. The policy lets the
 * owner, an agent and the read token through (`GET /v1/*`); the read token gets a work repo's lines without their titles.
 * Unbound (the OpenAPI document alone), it answers 503.
 */
export const doneRoutes = (deps: DoneDeps | undefined) =>
  new Elysia({ prefix: '/v1' }).get(
    '/done',
    async ({ request, query }) => {
      if (!deps) return unavailable
      const now = (deps.now ?? (() => new Date()))()
      const from = query.from === undefined ? defaultFrom(now) : new Date(query.from)
      const to = query.to === undefined ? now : new Date(query.to)
      const oldest = now.getTime() - DONE_FROM_MAX_DAYS * 86_400_000
      if (from.getTime() < oldest) return invalid(`from: at most ${DONE_FROM_MAX_DAYS} days back`)
      if (to.getTime() > now.getTime()) return invalid('to: an instant no later than now')
      if (from.getTime() > to.getTime()) return invalid('from: an instant no later than to')
      const [groups, productsFile] = await Promise.all([
        readProjectGroups(deps.projectGroupsFile),
        readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE),
      ])
      return Response.json(
        DoneModel.parse(
          await readDone(deps.sql, { now, from, to, groups, productsFile, redact: callerOf(request) === 'read' }),
        ),
      )
    },
    {
      query: DoneQuery,
      response: { 200: DoneModel, ...errorResponses(400, 422, 503) },
      detail: {
        operationId: 'read.done',
        summary:
          "what was done in a fixed window, the same for every device and caller: `from` (an ISO instant, at most 31 days back; default 07:00 yesterday, host time) to `to` (default now, never later). Totals {shipped, dropped, failed}; `planned` is one line per shipped plan-row Issue (product, project, row key, title, Issue, time) grouped by product; `upkeep` is every other shipped Issue as one count with its classes. The read token gets a work repo's lines without titles. Reads and moves no visit marker",
      },
    },
  )
