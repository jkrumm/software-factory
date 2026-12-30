import type { Page } from '@playwright/test'
import {
  emptySeen,
  emptyUpkeep,
  type DecisionResultsModel,
  type FindersModel,
  type FixFollowModel,
  type Insight,
  type InsightsModel,
  type SeenCounts,
  type ShipSplitModel,
  type ShippedModel,
  type WeekSpendModel,
} from '@software-factory/contract'
import { pictureFixture, shippedFixture } from './shipped-fixture.ts'
import type { ShotAnswer } from './shot-answers.ts'

// What the Impact page reads, as a full day of work answers it. The seeded world has no insights, decisions or follows,
// so the Impact tests and its shots read this.

const DAY = 24 * 3_600_000
const PRODUCTS = ['software-factory', 'Planning Poker', 'Basalt UI', 'Argo', 'Homelab', 'Dotfiles', 'Image gateway']

/** Who can see the changes of a usual week: about one in five a person. */
export const SEEN: SeenCounts = { others: 30, him: 14, library: 9, agents: 150, nobody: 41, notSaid: 12 }
export const HALF_UNSAID: SeenCounts = { others: 24, him: 6, library: 4, agents: 70, nobody: 20, notSaid: 132 }

export function impactShipped(search: URLSearchParams, counts: SeenCounts = SEEN): ShippedModel {
  const base = shippedFixture(search)
  const total = Object.values(counts).reduce((sum, n) => sum + n, base.otherWork)
  return { ...base, counts, total }
}

const insight = (
  id: number,
  more: Partial<Insight> & Pick<Insight, 'rule' | 'product' | 'claim' | 'act'>,
): Insight => ({
  id,
  figure: { value: 12, unit: 'changes' },
  window: '14 days',
  counted: 'Changes shipped to this product and not live.',
  couldBeWrong: 'A deploy made by hand is not read.',
  nextReading: new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10),
  done: null,
  foundAt: new Date(Date.now() - 2 * DAY).toISOString(),
  lastTrueAt: new Date().toISOString(),
  ...more,
})

export const INSIGHTS: Insight[] = [
  insight(1, {
    rule: 'not-live',
    product: 'Planning Poker',
    claim: 'Planning Poker has changes that are shipped and not live.',
    act: 'Deploy Planning Poker.',
  }),
  insight(2, {
    rule: 'redone',
    product: 'software-factory',
    claim: '27 of 180 changes of software-factory had to be done twice, 15% against 6% elsewhere.',
    act: 'Find out why work on software-factory is done twice.',
    figure: { value: 0.15, unit: 'share' },
    window: '30 days',
    pairs: [
      {
        issue: 'issue_101',
        title: 'The queue says why a row waits',
        short: 'The queue says why a row waits',
        product: 'software-factory',
        fix: 'issue_110',
        fixTitle: 'A waiting row no longer says the wrong reason',
        fixShort: 'A waiting row no longer says the wrong reason',
        landedAt: new Date(Date.now() - 4 * DAY).toISOString(),
      },
    ],
  }),
  insight(3, {
    rule: 'finder-noise',
    product: 'software-factory',
    claim: 'Of 20 findings of hygiene on software-factory, 1 moved their figure.',
    act: 'Mute hygiene.',
    figure: { value: 19, unit: 'findings that moved nothing' },
    window: '30 days',
  }),
  insight(4, {
    rule: 'paused-changing',
    product: 'Argo',
    claim: 'Argo is paused and still changes.',
    act: 'Stop the upkeep of Argo.',
    figure: { value: 7, unit: 'changes' },
  }),
]

const day = (ago: number) => new Date(Date.now() - ago * DAY).toISOString().slice(0, 10)

export function impactWent(): ShipSplitModel {
  const days = Array.from({ length: 29 }, (_, at) => day(28 - at))
  return {
    from: new Date(Date.now() - 28 * DAY).toISOString(),
    to: new Date().toISOString(),
    days,
    projects: ['app', 'other'].map((project, at) => ({
      project,
      planned: days.length * 9,
      upkeep: { ...emptyUpkeep(), you: days.length * 2 },
      days: days.map((one, n) => ({
        day: one,
        planned: 9,
        upkeep: { ...emptyUpkeep(), you: 2 },
        seen: { ...emptySeen(), others: 1 + ((n + at) % 3), him: 1, agents: 2, nobody: 6 - ((n + at) % 3) },
      })),
      weeks: [],
    })),
    went: PRODUCTS.map((product, at) => ({
      product,
      project: 'app',
      plan: at % 2 === 0 ? 'overview' : null,
      counts: days.map((_, n) => Math.max(0, 14 - at * 2 + ((n * (at + 3)) % 5) - 2)),
    })),
  }
}

export function impactDecisions(): DecisionResultsModel {
  return {
    at: new Date().toISOString(),
    days: 90,
    plans: [
      {
        plan: 'software-factory/overview',
        title: 'The Overview',
        product: 'software-factory',
        date: day(20),
        decided: [{ date: day(20), words: 'One page says what happens now, without a click.' }],
        measures: [
          {
            row: 'ov-read',
            title: 'Read in ten seconds',
            short: 'Read in ten seconds',
            issue: 'issue_12',
            state: 'read',
            due: day(5),
            figures: [{ figure: 'seconds to the answer', before: '40', now: '9', target: '10', verdict: 'met' }],
          },
        ],
      },
      {
        plan: 'planning-poker/rooms',
        title: 'Rooms',
        product: 'Planning Poker',
        date: day(9),
        decided: [{ date: day(9), words: 'A guest joins a room without an account.' }],
        measures: [
          {
            row: 'guest',
            title: 'Guests who stay',
            short: 'Guests who stay',
            issue: null,
            state: 'due',
            due: day(-6),
            figures: [],
          },
        ],
      },
      {
        plan: 'basalt-ui/charts',
        title: 'Charts',
        product: 'Basalt UI',
        date: day(31),
        decided: [{ date: day(31), words: 'Every chart says its answer on the mark.' }],
        measures: [
          {
            row: 'labels',
            title: 'Charts with a label',
            short: 'Charts with a label',
            issue: 'issue_40',
            state: 'read',
            due: day(17),
            figures: [{ figure: 'charts with a labelled answer', now: '55 %', target: '100 %', verdict: 'missed' }],
          },
        ],
      },
    ],
    noFigureNamed: { count: 4, plans: ['a', 'b', 'c', 'd'] },
  }
}

const figures = (due72h: number, followed72h: number) => ({
  ships: due72h,
  noRange: 0,
  unread: 0,
  due72h,
  followed72h,
  share72h: due72h === 0 ? null : followed72h / due72h,
  due7d: 0,
  followed7d: 0,
  share7d: null,
})

export function impactTwice(): FixFollowModel {
  return {
    at: new Date().toISOString(),
    days: 7,
    since: new Date(Date.now() - 40 * DAY).toISOString(),
    total: figures(240, 31),
    alerts: [],
    repos: [],
    products: [
      { key: 'software-factory', ...figures(180, 27) },
      { key: 'Planning Poker', ...figures(40, 4) },
    ],
    pairs: [
      {
        issue: 'issue_101',
        title: 'The queue says why a row waits',
        short: 'The queue says why a row waits',
        product: 'software-factory',
        fix: 'issue_110',
        fixTitle: 'A waiting row no longer says the wrong reason',
        fixShort: 'A waiting row no longer says the wrong reason',
        landedAt: new Date(Date.now() - 4 * DAY).toISOString(),
      },
      {
        issue: 'issue_90',
        title: 'A guest sees who voted',
        short: 'A guest sees who voted',
        product: 'Planning Poker',
        fix: null,
        fixTitle: null,
        fixShort: null,
        landedAt: new Date(Date.now() - 5 * DAY).toISOString(),
      },
    ],
    bySeat: [],
    byFiles: [],
  }
}

const finder = (loop: 'hygiene' | 'friction' | 'throughput', issues: number, moved: number) => ({
  loop,
  finder: `${loop}-one`,
  status: 'open' as const,
  issues,
  decided: 10,
  noise: 2,
  share: 0.2,
  open: 1,
  mutedUntil: null,
  held: [],
  measured: Math.round(issues / 2),
  figure: 'its figure',
  readAfterDays: 14,
  moved,
  flat: 0,
  worse: 1,
  dollars: null,
  unmeasured: issues - Math.round(issues / 2),
})

/** The page's other reads by their path, for the shot proxy; null: not one of them. */
export function impactAnswerOf(path: string): object | null {
  if (path === '/v1/insights') return { at: new Date().toISOString(), insights: INSIGHTS } satisfies InsightsModel
  if (path === '/v1/decision-results') return impactDecisions()
  if (path === '/v1/ship-split') return impactWent()
  if (path === '/v1/fix-follow') return impactTwice()
  if (path === '/v1/finders') return impactFinders()
  if (path === '/v1/week-spend') return impactSpend()
  return null
}

/** Last week's subscription week, so a product's row says its share. */
export function impactSpend(): WeekSpendModel {
  return {
    generatedAt: new Date().toISOString(),
    unavailable: null,
    unavailableSince: null,
    weeks: [
      {
        back: 1,
        running: false,
        accounts: [],
        unusedPercent: 6,
        leftPercent: 0,
        byProduct: PRODUCTS.map((key, at) => ({ key, percent: 26 - at * 4, ships: 40 - at * 5 })),
        byKind: [],
        byModel: [],
        seats: [],
        offers: [],
      },
    ],
  }
}

export function impactFinders(): FindersModel {
  return {
    at: new Date().toISOString(),
    finders: [finder('hygiene', 42, 11), finder('friction', 18, 5), finder('throughput', 9, 3)],
  }
}

export interface ImpactAnswers {
  counts?: SeenCounts
  insights?: Insight[]
}

/** Answers every read of the page, and `Not useful`, which drops its insight from the next read. */
export async function serveImpact(page: Page, answers: ImpactAnswers = {}): Promise<void> {
  let insights = answers.insights ?? INSIGHTS
  const json = (model: unknown) => ({ json: model })
  await page.route('**/v1/shipped*', (route) =>
    route.fulfill(json(impactShipped(new URL(route.request().url()).searchParams, answers.counts))),
  )
  await page.route('**/v1/issues/*/picture', (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: pictureFixture(9000) }),
  )
  await page.route('**/v1/insights', (route) =>
    route.fulfill(json({ at: new Date().toISOString(), insights } satisfies InsightsModel)),
  )
  await page.route('**/v1/insights/*/not-useful', (route) => {
    const id = Number(new URL(route.request().url()).pathname.split('/').at(-2))
    insights = insights.filter((one) => one.id !== id)
    return route.fulfill(json({ id, ended: 'not useful' }))
  })
  await page.route('**/v1/decision-results*', (route) => route.fulfill(json(impactDecisions())))
  await page.route('**/v1/ship-split*', (route) => route.fulfill(json(impactWent())))
  await page.route('**/v1/fix-follow*', (route) => route.fulfill(json(impactTwice())))
  await page.route('**/v1/week-spend*', (route) => route.fulfill(json(impactSpend())))
  await page.route('**/v1/finders*', (route) => route.fulfill(json(impactFinders())))
}

/** The Impact room's reads for the shots: the Shipped list with its own counts on `first=picture`, and the room's answers. */
export const shotAnswers: ShotAnswer[] = [
  {
    path: '/v1/shipped',
    answer: ({ url }) =>
      !url.searchParams.has('thread') && url.searchParams.get('first') === 'picture'
        ? Response.json(impactShipped(url.searchParams))
        : null,
  },
  {
    path: /^\/v1\/(insights|decision-results|ship-split|fix-follow|finders|week-spend)$/,
    answer: ({ url, request }) => {
      if (request.method !== 'GET') return null
      const impact = impactAnswerOf(url.pathname)
      return impact ? Response.json(impact) : null
    },
  },
]
