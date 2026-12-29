import type { LibraryModel, ProductModel } from '@software-factory/contract'
import type { ShotAnswer, ShotRequest } from './shot-answers.ts'

// Named to sort first: the shot proxy asks the fixtures in file-name order, and a product's page answers these routes
// for itself before the other rooms' fixtures do.
//
// What the seeded world has none of on a product's page: a live change, documents and hours in which something shipped.
// The shots and the pictures read it, so the page stands as it does on a day with work.

/**
 * A day with work on the product's one read: the first repo's live change, changes with a picture, plans, a matter and
 * ships in some of the hours.
 */
export function productFixture(body: ProductModel, now = Date.now()): ProductModel {
  const at = (hours: number) => new Date(now - hours * 3_600_000).toISOString()
  const [first] = body.parts
  if (first)
    Object.assign(first.live, {
      known: true,
      change: { issue: 'issue_9000', title: 'The room link shows who is still voting', short: 'Votes are shown' },
      since: at(18 * 24),
      behind: 406,
      bumps: 3,
      problem: null,
    })
  body.cameOut = [
    'The export keeps the column order',
    'A shared room keeps its name',
    'The room link shows who is still voting',
    'A closed room says when it closed',
  ].map((title, n) => ({
    issue: `issue_${9001 + n}`,
    title,
    short: title,
    line: '',
    at: at(n * 5 + 2),
    repo: body.repos[0] ?? body.key,
    picture: true,
    look: null,
  }))
  body.counts = { ...body.counts, shippedWeek: 55, shipped: 14, atWork: body.counts.atWork ?? 0 }
  body.hours = {
    shipped: body.hours.shipped.map((_, i) => (i % 5 === 2 ? 1 + (i % 3) : 0)),
    atWork: body.hours.atWork.map((_, i) => (i % 7) % 4),
    queued: body.hours.queued.map((_, i) => 6 - (i % 5)),
  }
  // a plan with every step built: one line, its count and what comes next
  body.plans = [
    {
      plan: `${body.key}/done-building`,
      name: 'Everything built, still measuring',
      built: 72,
      total: 72,
      standing: '72 of 72 shipped. Measuring until 6 January.',
      end: { endsAt: new Date(now + 8 * 86_400_000).toISOString(), hoursLeft: 192, by: 'date', why: null },
      next: 'What shipped is read on 6 January',
    },
    {
      plan: `${body.key}/nearly-built`,
      name: 'Nearly built, two steps left',
      built: 40,
      total: 42,
      standing: '40 of 42 shipped. Work is under way.',
      end: { endsAt: new Date(now + 3 * 86_400_000).toISOString(), hoursLeft: 72, by: 'pace', why: null },
      next: '1 can start',
    },
    ...body.plans,
  ]
  body.matters = [{ id: 'errand_1', act: 'Ask for the passkey each time?', minutes: 2 }]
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

export const shotAnswers: ShotAnswer[] = [
  {
    path: /^\/v1\/products\/(?!live$)[^/]+$/,
    answer: async (request) => {
      const answer = await request.forward()
      return answer.ok ? Response.json(productFixture((await answer.json()) as ProductModel)) : answer
    },
  },
  forProduct('/v1/library', (product) => Response.json(libraryFixture(product))),
]
