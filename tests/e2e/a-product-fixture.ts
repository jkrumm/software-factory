import type { LibraryModel, NowModel, ProductsLiveModel } from '@software-factory/contract'
import { wayFixture } from './delivery-fixture.ts'
import type { ShotAnswer, ShotRequest } from './shot-answers.ts'

// Named to sort first: the shot proxy asks the fixtures in file-name order, and a product's page answers these routes
// for itself before the other rooms' fixtures do.
//
// What the seeded world has none of on a product's page: a live change, documents and hours in which something shipped.
// The shots and the pictures read it, so the page stands as it does on a day with work.

/** The first repo of `product` with a change live since 18 days and others behind it. */
export function liveFixture(body: ProductsLiveModel, product: string, now = Date.now()): ProductsLiveModel {
  const [first] = body.products.find((one) => one.product === product)?.repos ?? []
  if (first)
    Object.assign(first, {
      known: true,
      change: { issue: 'issue_9000', title: 'The room link shows who is still voting' },
      since: new Date(now - 18 * 86_400_000).toISOString(),
      behind: 406,
      bumps: 3,
      problem: null,
    })
  return body
}

/** Ships in some of the product's hours, so its clock agrees with the list of what came out. */
export function shippedNowFixture(body: NowModel, product: string): NowModel {
  const row = body.products.find((one) => one.product === product)
  if (!row) return body
  row.shippedPerBucket = body.buckets.map((_, at) => (at % 5 === 2 ? 1 + (at % 3) : 0))
  row.shipped24h = row.shippedPerBucket.reduce((sum, n) => sum + n, 0)
  return body
}

export function libraryFixture(product: string): LibraryModel {
  const document = (at: number, title: string) => ({
    id: `artifact_${at}`,
    title,
    kind: 'study' as const,
    sentence: 'What the export keeps, what it drops and why the order of the columns is yours.',
    minutes: 4,
    at: new Date(Date.now() - at * 86_400_000).toISOString(),
    mark: at === 1 ? ('new' as const) : null,
    openedAt: null,
    writer: null,
    plans: [],
    product,
    writtenFor: null,
    pages: 1,
  })
  return {
    at: new Date().toISOString(),
    again: [],
    current: [
      {
        plan: `${product}/export`,
        name: 'The export you can trust',
        product,
        state: 'building',
        built: 3,
        total: 8,
        documents: [document(1, 'The export: final plan'), document(3, 'Column order, three ways')],
        measurements: [],
      },
    ],
    asks: [],
    comments: [],
    products: [product],
    agents: { count: 0 },
    past: { count: 21 },
  }
}

const productOf = ({ routes }: ShotRequest) =>
  routes.map((route) => /^\/products\/([^/?]+)/.exec(route)?.[1]).find(Boolean)

/** A route answered only while a product's page is what the shots were asked for. */
const forProduct = (
  path: string,
  answer: (product: string, request: ShotRequest) => Response | Promise<Response>,
): ShotAnswer => ({
  path,
  answer: (request) => {
    const product = productOf(request)
    return product ? answer(product, request) : null
  },
})

const read = async (request: ShotRequest) => (await request.forward()).json()

export const shotAnswers: ShotAnswer[] = [
  forProduct('/v1/now', async (product, request) =>
    Response.json(shippedNowFixture((await read(request)) as NowModel, product)),
  ),
  forProduct('/v1/products/live', async (product, request) =>
    Response.json(liveFixture((await read(request)) as ProductsLiveModel, product)),
  ),
  forProduct('/v1/library', (product) => Response.json(libraryFixture(product))),
  forProduct('/v1/way', (product, { url }) => {
    const way = wayFixture(url.searchParams)
    const [first] = way.products
    const [lost] = way.lost.lines
    if (first && lost) Object.assign(first, { product, topLost: { ...lost, product } })
    return Response.json(way)
  }),
]
