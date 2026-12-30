import { ErrorBody, SHIPPED_FROM_MAX_DAYS, ShippedModel, ShippedQuery } from '@software-factory/contract'
import type { SQL } from 'bun'
import { Elysia } from 'elysia'
import type { KeptPicture } from '../read/ship-shown.ts'
import { loadProjects } from '../read/project-page.ts'
import { productNamed } from '../read/roadmap.ts'
import { cursorAt, readShipped } from '../read/shipped.ts'
import { errorResponses } from './errors.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** What the shipped list reads from. */
export interface ShippedDeps {
  sql: SQL
  /** the products file; unset, `config/products.json` */
  productsFile?: string
  /** whether a ship's picture is still kept (`Pictures.has`); absent, no line has one */
  keptPicture?: KeptPicture
  now?: () => Date
}

const unavailable = Response.json(
  ErrorBody.parse({ error: 'the shipped read is not wired in this process', code: 'unavailable' }),
  { status: 503 },
)

const invalid = (error: string, code: string) => Response.json(ErrorBody.parse({ error, code }), { status: 422 })

const DAY_MS = 86_400_000
const WINDOW_DAYS = { '24h': 1, '7d': 7, '14d': 14, '30d': 30 } as const

/**
 * `GET /v1/shipped`: the list behind "shipped". Not the read token's (`policy.ts`); a work repo is one count for every
 * caller. Unbound (the OpenAPI document alone), it answers 503.
 */
export const shippedRoutes = (deps: ShippedDeps | undefined) =>
  new Elysia({ prefix: '/v1' }).get(
    '/shipped',
    async ({ query }) => {
      if (!deps) return unavailable
      const now = (deps.now ?? (() => new Date()))()
      if (query.window !== undefined && query.from !== undefined)
        return invalid('window or from, not both', 'invalid_window')
      if (query.outcome !== undefined && (query.seenBy ?? query.thread ?? query.first) !== undefined)
        return invalid('outcome: not with seenBy, thread or first', 'invalid_window')
      const from =
        query.from === undefined
          ? new Date(now.getTime() - WINDOW_DAYS[query.window ?? '24h'] * DAY_MS)
          : new Date(query.from)
      const to = query.to === undefined ? undefined : new Date(query.to)
      // a minute of grace: a page asks for "30 days back" by its own clock
      if (from.getTime() < now.getTime() - SHIPPED_FROM_MAX_DAYS * DAY_MS)
        return invalid(`from: at most ${SHIPPED_FROM_MAX_DAYS} days back`, 'invalid_window')
      if (to && from.getTime() > to.getTime()) return invalid('from: an instant no later than to', 'invalid_window')
      if (query.cursor !== undefined && cursorAt(query.cursor) === null)
        return invalid('cursor: the next of an earlier answer', 'invalid_cursor')
      return Response.json(
        ShippedModel.parse(
          await readShipped(deps.sql, {
            now,
            from,
            to,
            product: await productNamed(deps.productsFile ?? DEFAULT_PRODUCTS_FILE, query.product, async () =>
              loadProjects(deps.sql),
            ),
            seenBy: query.seenBy,
            q: query.q,
            newest: query.order === 'newest',
            cursor: query.cursor,
            thread: query.thread,
            picturesFirst: query.first === 'picture',
            outcome: query.outcome,
            productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE,
            keptPicture: deps.keptPicture,
          }),
        ),
      )
    },
    {
      query: ShippedQuery,
      response: { 200: ShippedModel, ...errorResponses(422, 503) },
      detail: {
        operationId: 'read.shipped',
        summary:
          "the changes that shipped: from `from` or over `window` (24h, the default, 7d, 14d or 30d; at most 31 days back) to `to` (default now), the same ones GET /v1/now counts: each with product, project, plan, who can see it, the address to look at and whether a picture is kept; what others, the owner and a library's users see first, then not said, then agents. Changes nobody sees are counted and listed only with `seenBy=nobody`; `seenBy=person` is what others and the owner see, `seenBy=unchecked` what no ship tried live, `seenBy=all` every change, the ones nobody sees too; `q` keeps titles with those words, `order=newest` lists by time alone; work repos are one count. `first=picture` puts, within a group, the changes with a picture first, and a change that only updates a dependency after every other. 200 lines, then `next` as `cursor`; `outcome=dropped`: the lines are the changes closed dropped, newest first, each with why as its line; `thread`: a chat's results alone (its plans' and filed Issues' ships with a picture or an address), newest first",
      },
    },
  )
