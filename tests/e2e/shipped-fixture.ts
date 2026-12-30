import type { Page } from '@playwright/test'
import { SHIPPED_ORDER, type ShippedGroup, type ShippedLine, type ShippedModel } from '@software-factory/contract'
import type { ShotAnswer } from './shot-answers.ts'

// The list behind "shipped" as `GET /v1/shipped` answers it on a day with work. The seeded world keeps no pictures and names
// no one who sees a change, so the shots and the states the seed cannot make read this.

const HOUR = 3_600_000

const TITLES: Record<ShippedGroup, string[]> = {
  others: [
    'The room link shows who is still voting',
    'A finished round can be exported as a sheet',
    'Sign-up no longer asks for a second password',
  ],
  him: [
    'He sees what an agent is doing in its own sentences, live and afterwards, on a page of its own',
    'Subscriptions answers for this week, with every account in sight',
  ],
  library: ['DataTable keeps its column widths after a reload', 'A chart zone can carry a label'],
  notSaid: ['The nightly backup names the volume it skipped'],
  agents: ['A refused call names its fix', 'The review reads only the range it was given'],
  nobody: ['Bump the toolchain'],
}
const PRODUCTS = ['Planning Poker', 'software-factory', 'Basalt UI']

const titleOf = (group: ShippedGroup, index: number): string =>
  TITLES[group][index % TITLES[group].length] ?? 'A change'

const line = (group: ShippedGroup, index: number, now: number, at: number): ShippedLine => ({
  issue: `issue_${9000 + at}`,
  title: titleOf(group, index),
  short: titleOf(group, index),
  line: '',
  product: PRODUCTS[at % PRODUCTS.length] ?? 'Basalt UI',
  project: 'app',
  plan: at % 2 === 0 ? 'overview' : null,
  planRef: at % 2 === 0 ? 'factory/overview' : null,
  seenBy: group === 'notSaid' ? null : group,
  look: at % 3 === 0 ? 'https://example.com/look' : null,
  picture: (group === 'others' || group === 'him') && at % 4 !== 1,
  pictureGone: false,
  live: null,
  tried: null,
  at: new Date(now - (at + 1) * 0.4 * HOUR).toISOString(),
})

const COUNTS: Record<ShippedGroup, number> = { others: 3, him: 2, library: 2, notSaid: 1, agents: 2, nobody: 168 }
export const OTHER_WORK = 38

export function shippedFixture(search: URLSearchParams, now = Date.now()): ShippedModel {
  const seenBy = search.get('seenBy')
  const picked: readonly ShippedGroup[] =
    seenBy === 'person'
      ? ['others', 'him']
      : seenBy === null || seenBy === 'unchecked' || seenBy === 'all'
        ? SHIPPED_ORDER
        : [seenBy as ShippedGroup]
  let at = 0
  const listed = picked.flatMap((group) =>
    Array.from({ length: seenBy === 'nobody' ? 4 : COUNTS[group] }, (_, index) => line(group, index, now, at++)),
  )
  const q = search.get('q')?.toLowerCase()
  const lines = (
    search.get('outcome') === 'dropped' ? listed.slice(0, 4).map((one) => ({ ...one, line: 'Gone on master' })) : listed
  ).filter((one) => q === undefined || one.title.toLowerCase().includes(q))
  const total = Object.values(COUNTS).reduce((sum, n) => sum + n, OTHER_WORK)
  return {
    at: new Date(now).toISOString(),
    from: search.get('from') ?? new Date(now - 24 * HOUR).toISOString(),
    to: search.get('to') ?? new Date(now).toISOString(),
    total,
    counts: COUNTS,
    otherWork: OTHER_WORK,
    unchecked: 131,
    dropped: 4,
    droppedWork: 0,
    // one never had a lead, so "N dropped" keeps this list
    droppedUnled: 1,
    products: PRODUCTS,
    lines,
    next: null,
  }
}

/** A screen as a ship's picture shows it, drawn: a header, a few lines and a chart; wide or tall by its number. */
export function pictureFixture(number: number): string {
  const [width, height] = number % 5 === 0 ? [390, 640] : [640, 400]
  const rows = Array.from(
    { length: 6 },
    (_, i) =>
      `<rect x="24" y="${72 + i * 28}" width="${width * 0.35 + ((i * 61 + number) % 90)}" height="10" rx="3" fill="#8a909c"/>`,
  )
  const bars = Array.from({ length: 10 }, (_, i) => {
    const h = 20 + ((i * 37 + number) % 90)
    return `<rect x="${24 + i * ((width - 48) / 10)}" y="${height - 24 - h}" width="${(width - 48) / 14}" height="${h}" fill="#4a72a8"/>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#eef0f3"/><rect x="24" y="24" width="${width * 0.5}" height="20" rx="4" fill="#2f343d"/>${rows.join('')}${bars.join('')}</svg>`
}

/** Serves the list and its pictures to a page; `model` replaces the fixture, `gone` names Issues whose picture is deleted. */
export async function serveShipped(
  page: Page,
  { model = shippedFixture, gone = [] }: { model?: (search: URLSearchParams) => ShippedModel; gone?: string[] } = {},
): Promise<void> {
  await page.route('**/v1/shipped*', (route) =>
    route.fulfill({ json: model(new URL(route.request().url()).searchParams) }),
  )
  await page.route('**/v1/issues/*/picture', (route) => {
    const number = new URL(route.request().url()).pathname.split('/').at(-2) ?? ''
    return gone.includes(`issue_${number}`)
      ? route.fulfill({ status: 404, json: { error: 'no picture', code: 'not_found' } })
      : route.fulfill({ contentType: 'image/svg+xml', body: pictureFixture(Number(number)) })
  })
}

const PICTURE = /^\/v1\/issues\/(9\d{3})\/picture$/

export const shotAnswers: ShotAnswer[] = [
  {
    path: '/v1/shipped',
    answer: ({ url }) => (url.searchParams.has('thread') ? null : Response.json(shippedFixture(url.searchParams))),
  },
  {
    path: PICTURE,
    answer: ({ url }) =>
      new Response(pictureFixture(Number(PICTURE.exec(url.pathname)?.[1])), {
        headers: { 'content-type': 'image/svg+xml' },
      }),
  },
]
