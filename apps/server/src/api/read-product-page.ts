import {
  ErrorBody,
  nearestKeys,
  ProductBoard,
  ProductModel,
  ProductPinAnswer,
  ProductsModel,
  WayModel,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import { pinnedProducts, pinProduct } from '../adapters/postgres/owner-mark-store.ts'
import * as shelf from '../app/library-shelf.ts'
import { slateOf } from '../app/planning-slate.ts'
import type { Threads } from '../app/threads.ts'
import { sharedRun } from '../kernel/fresh-for.ts'
import { chatsOf, readChatFacts, readChatPlanStates } from '../read/chats.ts'
import { readFaults } from '../read/faults.ts'
import { readLibrary } from '../read/library.ts'
import { readNeeds } from '../read/needs.ts'
import { nowReader } from '../read/now.ts'
import { readPlanRoadmap } from '../read/plan-roadmap.ts'
import { readProductBoard } from '../read/product-board.ts'
import { productsOf } from '../read/products.ts'
import { readProductsLive } from '../read/product-live.ts'
import { readProjectGroups } from '../read/project-groups.ts'
import { readProjectIndex } from '../read/project-index.ts'
import { readProductsFile } from '../read/roadmap.ts'
import { readWay } from '../read/way.ts'
import { readYours } from '../read/yours.ts'
import { errorResponses } from './errors.ts'
import { faultSources, type ReadModelDeps } from './read-models.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** How old the board grows before the server's pass reads it anew; a request never waits for that. */
const BOARD_EVERY_MS = 30_000

const unavailable = () =>
  Response.json(ErrorBody.parse({ error: 'the products read is not wired in this process', code: 'unavailable' }), {
    status: 503,
  })

/** `hint` is what else the caller may type; a pin takes the key alone, so it gives none. */
const unknownProduct = (found: ProductBoard, key: string, hint = ''): Response => {
  const nearest = nearestKeys(
    found.products.map((one) => one.key),
    key,
  )
  return Response.json(
    ErrorBody.parse({
      error: `no product has the key "${key}"; the nearest: ${nearest.join(', ')}${hint}`,
      code: 'unknown_product',
      details: { nearest },
    }),
    { status: 404 },
  )
}

/**
 * The product a word names: by its key, else its name, else the name of one of its projects, each without regard to
 * case. A project of two products answers the first of the products file (`productsOf`).
 */
async function productAsked(found: ProductBoard, word: string, productsPath: string) {
  const projects = found.products.flatMap((one) => one.repos.map((name) => ({ name, repo: '', work: false })))
  const products = productsOf(await readProductsFile(productsPath), { order: [], of: () => 'Other' }, projects)
  const wanted = word.toLowerCase()
  const project = projects.find((one) => one.name.toLowerCase() === wanted)
  // the board's own keys and names: `products.named` would let a project's name stand before a product's
  return (
    found.products.find((one) => one.key.toLowerCase() === wanted) ??
    found.products.find((one) => one.name.toLowerCase() === wanted) ??
    found.products.find((one) => project && one.name === products.productOf(project.name))
  )
}

/** Every read the board is made of, then the board. */
function boardReader(deps: ReadModelDeps, threads: Threads | undefined) {
  const productsFile = deps.productsFile ?? DEFAULT_PRODUCTS_FILE
  const factory = nowReader({ ...deps, productsFile, faults: (now) => readFaults(faultSources(deps), now) })
  return async (): Promise<ProductBoard> => {
    const { sql } = deps
    const now = (deps.now ?? (() => new Date()))()
    const [queue, groups, file] = await Promise.all([
      deps.queueReasons?.().catch(() => null),
      readProjectGroups(deps.projectGroupsFile),
      readProductsFile(productsFile),
    ])
    const horizon = { now, queue, productsFile: file, seatTable: deps.seatTable }
    const chats = async () => {
      if (!threads) return []
      const listed = await threads.list()
      // no chats at all is not the same as chats that could not be read: the kept board is served instead
      if (!listed.ok) throw new Error(`the chats were not read: ${listed.error.kind}`)
      const facts = await readChatFacts(
        sql,
        listed.value,
        (refs) => readChatPlanStates(sql, refs, { ...horizon, slate: slateOf }),
        async () => queue ?? null,
      )
      return chatsOf({ now, chats: facts }).threads
    }
    // two at a time: the reads of one board must not take the pool from the screens that are being asked
    const [model, faults] = await Promise.all([factory({ now, window: '24h' }), readFaults(faultSources(deps), now)])
    const [roadmap, index] = await Promise.all([
      readPlanRoadmap(sql, { ...horizon, slate: slateOf }),
      readProjectIndex(sql, { now, groups, queue: queue ?? undefined }),
    ])
    const [needs, library] = await Promise.all([
      readNeeds(sql, now, {
        longWaitMs: deps.longWaitMs,
        seatTable: deps.seatTable,
        epoch: deps.epoch,
        productsFile: file,
      }),
      readLibrary(sql, { now, shelf, productsFile: file }),
    ])
    const [yours, live, way, listed] = await Promise.all([
      readYours(sql, needs, deps.blobs, file),
      readProductsLive(sql, file),
      readWay(sql, { now, window: '7d', productsFile }),
      chats(),
    ])
    return ProductBoard.parse(
      await readProductBoard(
        sql,
        {
          factory: model,
          roadmap,
          faults,
          yours,
          library,
          index,
          live,
          way: WayModel.parse(way),
          chats: listed,
        },
        { now, productsFile, keptPicture: deps.keptPicture },
      ),
    )
  }
}

const headOf = ({
  at: _at,
  from: _from,
  plans: _plans,
  cameOut: _cameOut,
  chatList: _chatList,
  documents: _documents,
  faultList: _faultList,
  matters: _matters,
  parts: _parts,
  ...head
}: z.infer<typeof ProductModel>) => head

/**
 * `GET /v1/products` and `/v1/products/:key`: both from one board, kept and renewed by the server's pass where this
 * process stores readings, so every caller is answered from memory. Unbound (the OpenAPI document alone), 503.
 */
export const productPageRoutes = (deps: ReadModelDeps | undefined, threads: Threads | undefined) => {
  const read = deps && boardReader(deps, threads)
  const fresh = sharedRun(async (_key: string) => (read ? read() : null))
  const board =
    deps?.readings?.reading({
      name: 'product-board',
      everyMs: BOARD_EVERY_MS,
      keys: ['all'],
      parse: (value) => ProductBoard.parse(value),
      freshAfterWrite: true,
      behindAfterWrite: true,
      read: async () => (read ? read() : null),
    }) ?? fresh
  const pin = async (key: string, pinned: boolean): Promise<Response> => {
    const found = await board('all')
    if (!found || !deps) return unavailable()
    if (!found.products.some((one) => one.key === key)) return unknownProduct(found, key)
    await pinProduct(deps.sql, key, pinned ? (deps.now ?? (() => new Date()))() : null)
    return Response.json(ProductPinAnswer.parse({ key, pinned }))
  }
  const pinsNow = async () => (deps ? await pinnedProducts(deps.sql) : new Set<string>())
  return new Elysia({ prefix: '/v1' })
    .post('/products/:key/pin', async ({ params }) => pin(params.key, true), {
      params: z.object({ key: z.string() }),
      response: { 200: ProductPinAnswer, ...errorResponses(404, 503) },
      detail: { operationId: 'product.pin', 'x-cli': { hidden: true }, summary: 'keep a product in the rail' },
    })
    .post('/products/:key/unpin', async ({ params }) => pin(params.key, false), {
      params: z.object({ key: z.string() }),
      response: { 200: ProductPinAnswer, ...errorResponses(404, 503) },
      detail: {
        operationId: 'product.unpin',
        'x-cli': { hidden: true },
        summary: 'take a product off the pinned ones',
      },
    })
    .get(
      '/products',
      async () => {
        const found = await board('all')
        if (!found) return unavailable()
        const pins = await pinsNow()
        const products = found.products.map((one) => ({ ...headOf(one), pinned: pins.has(one.key) }))
        return Response.json(ProductsModel.parse({ at: found.at, from: found.from, products }))
      },
      {
        response: { 200: ProductsModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.product-heads',
          summary:
            "every product's head: for the table of products and the rail, its key and name, how it stands in one sentence, counts in the words of read now, 24 hourly values of shipped, at work and queued, what is his, faults, chats, new documents, hygiene findings, open plans and the next one; at is when it was read. Work repos are never on it",
        },
      },
    )
    .get(
      '/products/:key',
      async ({ params }) => {
        const found = await board('all')
        if (!found) return unavailable()
        const product = await productAsked(found, params.key, deps?.productsFile ?? DEFAULT_PRODUCTS_FILE)
        if (!product) return unknownProduct(found, params.key, "; a project's name works too")
        const pins = await pinsNow()
        return Response.json(ProductModel.parse({ ...product, pinned: pins.has(product.key) }))
      },
      {
        params: z.object({ key: z.string() }),
        response: { 200: ProductModel, ...errorResponses(404, 503) },
        detail: {
          operationId: 'read.product',
          summary:
            'one product by its key in config/products.json, its name or the name of one of its projects: its head as read product-heads gives it, its open plans with progress, what came out last with pictures, its chats, new documents, faults, what is his, and per repo what is live and what its checks found',
        },
      },
    )
}
