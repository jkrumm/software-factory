import {
  ErrorBody,
  FIND_KINDS,
  FIND_PER_KIND,
  type FindHit,
  type FindKind,
  FindQuery,
  FindView,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import type { Threads } from '../app/threads.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { readFind } from '../read/find.ts'
import { readProductsFile } from '../read/roadmap.ts'
import { errorResponses } from './errors.ts'
import type { ReadModelDeps } from './read-models.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

const unavailable = (): Response =>
  Response.json(ErrorBody.parse({ error: 'the read models are not wired in this process', code: 'unavailable' }), {
    status: 503,
  })

async function chatHits(threads: Threads | undefined, q: string): Promise<FindHit[] | null> {
  if (!threads) return []
  const found = await threads.find(q)
  if (!found.ok) {
    reportLine('warn', `find: the chats were not read: ${JSON.stringify(found.error)}`, 'find.chats_unread')
    return null
  }
  return found.value.slice(0, FIND_PER_KIND).map((chat) => ({
    kind: 'chat',
    ref: String(chat.thread),
    title: chat.title,
    state: chat.endedAt === null ? 'open' : 'ended',
    at: chat.at.toISOString(),
    product: chat.product,
    where: chat.where === 'message' ? 'text' : chat.where,
    passage: chat.passage,
    message: chat.n,
    quote: null,
  }))
}

/**
 * The hits grouped by kind: the kind that holds the very thing named, then the kinds with a title hit, then `FIND_KINDS`'
 * order. A chat's ref is its stored id, which nobody is shown: a number never names a chat.
 */
export function inOrder(hits: readonly FindHit[], query: string): FindHit[] {
  const asked = query.trim().toLowerCase()
  const ref = asked.replace(/^(?:issue_|#)/, '')
  const rank = (kind: FindKind): number => {
    const own = hits.filter((hit) => hit.kind === kind)
    if (own.some((hit) => hit.title.toLowerCase() === asked || (kind !== 'chat' && hit.ref.toLowerCase() === ref)))
      return 2
    return own.some((hit) => hit.where === 'title') ? 1 : 0
  }
  return FIND_KINDS.toSorted((a, b) => rank(b) - rank(a)).flatMap((kind) => hits.filter((hit) => hit.kind === kind))
}

/** `GET /v1/find`: chats, changes, products, plans, documents and agents at work that hold the words. */
export const findRoutes = (deps: ReadModelDeps | undefined, threads: Threads | undefined) =>
  new Elysia({ prefix: '/v1' }).get(
    '/find',
    async ({ query }) => {
      if (!deps) return unavailable()
      const productsFile = await readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
      const [chats, rest] = await Promise.all([
        chatHits(threads, query.q),
        readFind(deps.sql, query.q, { productsFile }),
      ])
      return Response.json(
        FindView.parse({
          results: inOrder([...(chats ?? []), ...rest], query.q),
          unread: chats === null ? ['chat'] : [],
        }),
      )
    },
    {
      query: FindQuery,
      response: { 200: FindView, ...errorResponses(400, 422, 503) },
      detail: {
        operationId: 'read.find',
        summary: 'search all by words',
        'x-cli': { args: ['q'] },
      },
    },
  )
