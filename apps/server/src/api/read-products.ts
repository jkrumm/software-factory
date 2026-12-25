import { ErrorBody, ProductsLiveModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import { Elysia } from 'elysia'
import { readProductsLive } from '../read/product-live.ts'
import { readProductsFile } from '../read/roadmap.ts'
import { errorResponses } from './errors.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

export interface ProductsDeps {
  sql: SQL
  /** the products file; unset, `config/products.json` */
  productsFile?: string
}

const unavailable = Response.json(
  ErrorBody.parse({ error: 'the products read is not wired in this process', code: 'unavailable' }),
  { status: 503 },
)

/** `GET /v1/products/live`: the policy's `GET /v1/*` row lets the owner, an agent and the read token through; no work repo is on it. */
export const productsRoutes = (deps: ProductsDeps | undefined) =>
  new Elysia({ prefix: '/v1' }).get(
    '/products/live',
    async () => {
      if (!deps) return unavailable
      const file = await readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
      return Response.json(await readProductsLive(deps.sql, file))
    },
    {
      response: { 200: ProductsLiveModel, ...errorResponses(503) },
      detail: {
        operationId: 'read.products',
        summary:
          "which change each product's users have and how many wait behind it, per repo, as the product-live loop found them in the last hour: the ref of deploy.public, or the newest ship seen live. A repo that cannot answer is not known (known false) with the reason, never all waiting; library bumps are counted apart. Work repos are never on it",
      },
    },
  )
