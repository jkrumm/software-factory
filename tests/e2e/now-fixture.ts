import type { Page } from '@playwright/test'
import { suiteNow } from './fixtures.ts'
import type {
  AtWork,
  AtWorkStation,
  FaultsModel,
  HostHistoryModel,
  NowHead,
  NowLimit,
  NowModel,
  NowWindow,
} from '@software-factory/contract'
import { NOW_SERIES, NowQuery } from '@software-factory/contract'
import type { ShotAnswer } from './shot-answers.ts'
import { holdStreamAtWork, holdStreamNow } from './stream-at-work.ts'

// The factory now as `GET /v1/now` answers it on a day with work, on a quiet one and with a limit. The seeded world ships a
// handful of Issues and has no stored look at the limit, so the shots and the states the seed cannot make read this.

const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()

const SHAPE = {
  '24h': { bucket: 'hour', size: HOUR, n: 25 },
  '7d': { bucket: '3h', size: 3 * HOUR, n: 57 },
  '14d': { bucket: '3h', size: 3 * HOUR, n: 113 },
  '30d': { bucket: 'day', size: 24 * HOUR, n: 31 },
} as const satisfies Record<NowWindow, { bucket: NowModel['bucket']; size: number; n: number }>

const SHIPPED = [6, 9, 12, 8, 7, 11, 14, 9, 5, 4, 7, 10, 13, 15, 9, 8, 6, 10, 12, 9, 7, 5, 8, 9]
const SHIPPED_24H = 216
const AT_WORK = [28, 30, 33, 36, 34, 35, 31, 29, 24, 22, 26, 30, 34, 37, 38, 36, 33, 31, 32, 34, 35, 33, 32, 32]

export const limitFixture = (now = suiteNow()): NowLimit => ({
  kind: 'merge',
  words: 'the merge line',
  project: 'argo',
  since: iso(now - 3 * HOUR),
  proof: [
    { words: 'lands wait', value: 7, unit: null },
    { words: 'the oldest for', value: 41, unit: 'min' },
    { words: 'looks agree', value: 9, unit: 'looks' },
  ],
  second: { kind: 'load', words: 'the load of the machine' },
  readAt: iso(now - 60_000),
})

export const unknownLimitFixture = (now = suiteNow()): NowLimit => ({
  ...limitFixture(now),
  kind: 'unknown',
  words: 'not known',
  project: null,
  proof: [],
  second: null,
})

/** Shares `total` out by the weights in whole numbers that add up to it: the largest remainders take what is left. */
function share(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0)
  if (sum === 0) return weights.map(() => 0)
  const exact = weights.map((weight) => (total * weight) / sum)
  const parts = exact.map(Math.floor)
  const short = total - parts.reduce((a, b) => a + b, 0)
  const order = exact.map((_, i) => i).sort((a, b) => ((exact[b] ?? 0) % 1) - ((exact[a] ?? 0) % 1))
  for (const i of order.slice(0, short)) parts[i] = (parts[i] ?? 0) + 1
  return parts
}

const NAMES = ['alpha', 'beta', 'gamma', 'delta']
/** Past the fourth, a product by its number. */
export const productName = (i: number): string => NAMES[i] ?? `product-${String(i + 1).padStart(2, '0')}`

type Row = NowModel['products'][number]

/**
 * `count` products that add up to the headline in every count and bucket, with a row of other work past four. The last three
 * in eight ship nothing and have nobody at work; the third keeps to a limit of its own.
 */
function productsOfDay(
  count: number,
  buckets: NowModel['buckets'],
  totals: NonNullable<NowModel['other']>,
  ago: number,
) {
  const rows = count > NAMES.length ? count + 1 : count
  const quietFrom = count > NAMES.length ? Math.ceil(count * 0.625) : count
  // the first ships most, each next one less; the row of other work is the last
  const busy = Array.from({ length: rows }, (_, i) => (i >= quietFrom && i < count ? 0 : Math.ceil(1000 * 0.9 ** i)))
  const perBucket = buckets.map((b) => share(b.shipped, busy))
  const last = (i: number) => perBucket.slice(-ago).reduce((sum, bucket) => sum + (bucket[i] ?? 0), 0)
  const atWork = share(totals.atWork ?? 0, busy)
  const proving = share(totals.proving ?? 0, busy)
  const canStart = share(
    totals.canStart ?? 0,
    Array.from({ length: rows }, () => 1),
  )
  const cannotYet = share(
    totals.cannotYet ?? 0,
    Array.from({ length: rows }, (_, i) => 1 + (i % 3)),
  )
  const day = share(
    totals.shipped24h ?? 0,
    Array.from({ length: rows }, (_, i) => last(i)),
  )
  const figures = Array.from({ length: rows }, (_, i) => {
    const shippedPerBucket = perBucket.map((bucket) => bucket[i] ?? 0)
    return {
      atWork: atWork[i] ?? 0,
      proving: proving[i] ?? 0,
      queued: (canStart[i] ?? 0) + (cannotYet[i] ?? 0),
      canStart: canStart[i] ?? 0,
      cannotYet: cannotYet[i] ?? 0,
      shipped: shippedPerBucket.reduce((a, b) => a + b, 0),
      shipped24h: day[i] ?? 0,
      shippedPerBucket,
    }
  })
  const products: Row[] = figures.slice(0, count).map((row, i) => ({
    product: productName(i),
    project: productName(i),
    ...row,
    lastsHours: i % 5 === 4 ? null : ([17, 6, 61, 3, 33][i % 5] ?? 8),
    own: i === 2 ? { kind: 'line', words: 'merge line full', count: row.cannotYet } : null,
  }))
  return { products, other: rows > count ? (figures[count] ?? null) : null }
}

const limitHead: NowHead = {
  kind: 'limit',
  title: 'Limited by the merge line',
  line: '7 changes stand in line to merge, the oldest for 41 minutes.',
  under: null,
}

const unknownHead: NowHead = { kind: 'unknown', title: 'Not known since 23:33', line: null, under: null }

const idleHead: NowHead = { kind: 'idle', title: 'Nothing holds it back. It has no work.', line: null, under: null }

/** The head of the morning: what came out in the night, over the clock that needs him. */
const awayHead = (shipped: number): NowHead => ({
  kind: 'away',
  title: `${shipped} shipped, nothing is broken`,
  line: 'since 23:10',
  under: {
    words: 'Your free reset ends in 29 minutes.',
    needsHim: true,
    action: { words: 'Open claude.ai', target: 'https://claude.ai/settings/usage' },
  },
})

const headFor = (limit: NowLimit | null, quiet: boolean, night: number): NowHead => {
  if (limit) return limit.kind === 'unknown' ? unknownHead : limitHead
  return quiet ? idleHead : awayHead(night)
}

/** A reset that needs him, a week that starts in the same half hour and one dated piece of work. */
const datesFixture = (now: number): NowModel['dates'] => [
  {
    at: iso(now + 29 * 60_000),
    kind: 'reset_offer',
    words: 'your free reset ends',
    needsHim: true,
    target: 'https://claude.ai/settings/usage',
  },
  {
    at: iso(now + 45 * 60_000),
    kind: 'account_reset',
    words: 'me2 starts a new week',
    needsHim: false,
    target: '/subscriptions',
  },
  {
    at: iso(now + 5 * HOUR),
    kind: 'dated',
    words: 'Finances stays archived',
    needsHim: false,
    target: '/issues/issue_1',
  },
]

/** "The week": a group, plans that run and plans that are over, one that began before he left, the rest and upkeep. */
export function weekFixture(at: number, days = 7): NonNullable<NowModel['undertakings']> {
  const DAY = 24 * HOUR
  const from = at - days * DAY
  const row = (
    id: string,
    name: string,
    [built, total, shipped]: [number, number, number],
    began: number,
    over: { at: number; closing: string } | null = null,
  ) => ({
    id,
    group: id === 'argo/cleanup',
    name,
    built,
    total,
    shipped,
    from: iso(from + began * days * DAY),
    overAt: over ? iso(from + over.at * days * DAY) : null,
    closing: over?.closing ?? null,
  })
  const undertakings = [
    row('argo/cleanup', 'The cleanup', [413, 647, 212], 0.55),
    row('argo/mail', 'Mail', [52, 72, 38], 0),
    row('argo/seo', 'Sites and search console', [30, 32, 21], 0.1),
    row('argo/tasks', 'Tasks, third view', [28, 28, 17], 0.2, {
      at: 0.8,
      closing: 'You see every task in one list and move it with one key.',
    }),
    row('basalt-ui/draw', 'Draw', [24, 24, 24], 0, {
      at: 0.5,
      closing: 'A chart can be drawn in the browser and dropped into any page of yours.',
    }),
    row('software-factory/talk', 'The next form', [2, 20, 2], 0.75),
  ]
  const shipped = undertakings.reduce((sum, one) => sum + one.shipped, 0)
  return {
    from: iso(from),
    to: iso(at),
    shipped: shipped + 31 + 208 + 9,
    plansDone: 36,
    undertakings,
    more: { count: 7, shipped: 31 },
    upkeep: 208,
    work: 9,
  }
}

export interface NowFixture {
  /** he has been away this many days: the head names the plans done and every window carries the week */
  awayDays?: number
  /** how many products the day is shared out to; unset: one, argo, with all of it */
  productCount?: number
  /** agents at work and a queue, but nothing shipped: a Sunday */
  noShip?: boolean
  window?: NowWindow
  /** no agent, nothing queued, nothing shipped */
  quiet?: boolean
  limit?: NowLimit | null
  /** what nobody can use now (`faults` of `/v1/now`); unset: none */
  faults?: NowModel['faults']
  /** the whole answer is this much older than now */
  ageMs?: number
  now?: number
}

export function nowFixture({
  window = '24h',
  quiet = false,
  noShip = false,
  productCount,
  limit = null,
  faults = { count: 0, names: [] },
  ageMs = 0,
  now,
  awayDays,
}: NowFixture = {}): NowModel {
  const at = (now ?? suiteNow()) - ageMs
  const { bucket, size, n } = SHAPE[window]
  const last = Math.floor(at / size) * size
  const scale = quiet ? 0 : size / HOUR
  const buckets = Array.from({ length: n }, (_, i) => {
    const from = last - (n - 1 - i) * size
    const running = i === n - 1
    const share = running ? (at - from) / size : 1
    return {
      from: iso(from),
      to: iso(running ? at : from + size),
      running,
      shipped: noShip ? 0 : Math.round((SHIPPED[i % SHIPPED.length] ?? 0) * scale * share),
      atWork: quiet ? 0 : (AT_WORK[i % AT_WORK.length] ?? 0) + 0.4,
      queued: quiet ? 0 : 212 - Math.round(60 * Math.sin((i / n) * Math.PI)),
      // the usual day stands beside an hour, never beside a longer bucket
      ...(window === '24h' && !quiet && { usual: { shipped: SHIPPED[(i + 2) % SHIPPED.length] ?? 0, atWork: 24 } }),
    }
  })
  const total = () => buckets.reduce((sum, b) => sum + b.shipped, 0)
  // the day's buckets add up to what shipped in 24 h at every minute of the hour: the first one takes the difference
  const [first] = buckets
  if (first && window === '24h' && !quiet && !noShip) first.shipped += SHIPPED_24H - total()
  const part = { state: 'ok', readAt: iso(at) } as const
  const shipped = total()
  const figures = {
    atWork: quiet ? 0 : 32,
    proving: quiet ? 0 : 11,
    queued: quiet ? 0 : 212,
    canStart: quiet ? 0 : 38,
    cannotYet: quiet ? 0 : 174,
    shipped,
    shipped24h: quiet || noShip ? 0 : SHIPPED_24H,
  }
  const split =
    productCount === undefined
      ? {
          products: [
            {
              product: 'argo',
              project: 'argo',
              ...figures,
              shippedPerBucket: buckets.map((b) => b.shipped),
              lastsHours: null,
              own: null,
            },
          ],
          other: null,
        }
      : productsOfDay(productCount, buckets, { ...figures, shippedPerBucket: [] }, Math.round((24 * HOUR) / size) + 1)
  return {
    at: iso(at),
    window,
    bucket,
    parts: { work: part, queue: part, clock: part, lasts: part },
    limit,
    // the night is the last ten buckets, so the head and the bars say the same
    head: headFor(
      limit,
      quiet,
      buckets.slice(-10).reduce((sum, b) => sum + b.shipped, 0),
    ),
    dates: quiet ? [] : datesFixture(at),
    faults,
    counts: { ...figures, lastsHours: quiet ? null : 61 },
    waits: [],
    usualAtWork: usualOf(buckets),
    cannotYetReasons: quiet ? [] : [{ kind: 'chain', words: 'another change', count: 174 }],
    buckets,
    ...split,
    ...weekParts(at, window, awayDays, shipped),
    ...(window === '30d' ? {} : { series: seriesFixture(window, at, quiet) }),
  }
}

/** Three machines' load over the window, the first one above its limit now and then. */
function seriesFixture(window: keyof typeof NOW_SERIES, at: number, quiet: boolean): NonNullable<NowModel['series']> {
  const { stepMinutes, hours } = NOW_SERIES[window]
  const step = stepMinutes * 60_000
  const { size, n } = SHAPE[window]
  const count = Math.floor((size * n) / step)
  const points = Array.from({ length: count }, (_, i) => ({
    at: iso(Math.floor(at / step) * step - (count - 1 - i) * step),
    atWork: quiet ? 0 : (AT_WORK[i % AT_WORK.length] ?? 0),
    atWorkMost: quiet ? 0 : (AT_WORK[i % AT_WORK.length] ?? 0) + 2,
    queued: quiet ? 0 : 212,
    queuedMost: quiet ? 0 : 220,
  }))
  const machine = (key: string, name: string, level: number) => {
    const load = points.map((_, i) => (quiet ? 0 : Math.max(0, level + 0.25 * Math.sin(i / 5 + level * 7))))
    return { key, name, load, loadMost: load, checks: load, checksMost: load }
  }
  return {
    hours,
    points,
    machines: [machine('mini', 'mini', 1.05), machine('vps', 'VPS', 0.7), machine('macbook', 'MacBook', 0.4)],
  }
}

/** The mean agents at work of the buckets, each by its length, as the server makes it. */
function usualOf(buckets: NowModel['buckets']): number {
  const lengths = buckets.map((b) => Date.parse(b.to) - Date.parse(b.from))
  const whole = lengths.reduce((sum, ms) => sum + ms, 0)
  return Math.round(buckets.reduce((sum, b, i) => sum + b.atWork * (lengths[i] ?? 0), 0) / whole)
}

/** A week of the clock adds up to its `shipped`: upkeep takes what the named rows leave. */
function weekOfClock(at: number, shipped: number): NonNullable<NowModel['undertakings']> {
  const week = weekFixture(at)
  const named = week.shipped - week.upkeep
  return shipped < named ? week : { ...week, shipped, upkeep: shipped - named }
}

function weekParts(at: number, window: NowWindow, awayDays: number | undefined, shipped: number): Partial<NowModel> {
  if (awayDays === undefined) return window === '7d' ? { undertakings: weekOfClock(at, shipped) } : {}
  const week = weekFixture(at, awayDays)
  return {
    undertakings: week,
    head: {
      kind: 'away',
      title: `${week.shipped} shipped, ${week.plansDone} plans done, nothing is broken`,
      line: `since ${new Date(week.from).toDateString().slice(0, 10)}`,
      under: null,
    },
  }
}

/** What GitHub answered this hour: the one window `/v1/host` needs for the Overview's meter. */
export const githubFixture = (now = suiteNow()): HostHistoryModel['github'] => [
  {
    resetAt: iso(now + 22 * 60_000),
    used: 1840,
    limit: 5000,
    calls: [
      { caller: 'merge wait', counted: 760, free: 1900, refused: 0 },
      { caller: 'ci ledger', counted: 420, free: 300, refused: 0 },
      { caller: 'review check', counted: 90, free: 12, refused: 2 },
    ],
  },
]

type Fault = FaultsModel['faults'][number]

/** One open product fault that began half an hour ago; `over` what differs. */
export function faultFixture(over: Partial<Fault> & { name?: string } = {}, now = suiteNow()): Fault {
  const since = iso(now - 30 * 60_000)
  const name = over.name ?? 'argo'
  return {
    id: `issue:${name}`,
    kind: 'product',
    name,
    what: `${name} does not answer`,
    hits: 'others',
    products: [name],
    projects: [name],
    since,
    endedAt: null,
    change: { at: iso(now - 40 * 60_000), issue: 101, title: 'A change to argo', short: 'A change to argo' },
    onIt: { issue: 102, station: 'working' },
    lookAgainAt: iso(now + 20 * 60_000),
    matter: null,
    steps: {
      change: iso(now - 40 * 60_000),
      down: since,
      seen: since,
      repair: iso(now - 25 * 60_000),
      wayBack: null,
      up: null,
    },
    ...over,
  }
}

/** Answers `/v1/faults`; read at `at`, so an old reading can be served. */
export async function serveFaults(page: Page, faults: readonly Fault[], at = () => suiteNow()): Promise<void> {
  await page.route('**/v1/faults', (route) => route.fulfill({ json: { at: iso(at()), faults } }))
}

/** How many agents stand at each station; the default 32 add up to the now fixture's at work. */
export type Stations = Partial<Record<AtWorkStation, number>>

const DAY_STATIONS: Stations = { building: 14, checking: 6, reviewing: 3, landing: 7, going_live: 2 }
const PRODUCTS = ['argo', 'basalt-ui', 'software-factory']

export interface AtWorkFixture {
  stations?: Stations
  proving?: number
  aside?: number
  ageMs?: number
  now?: number
}

/** `GET /v1/at-work`: per station the agents, the first the longest there; every third of them stuck. */
export function atWorkFixture({
  stations = DAY_STATIONS,
  proving = 11,
  aside = 2,
  ageMs = 0,
  now,
}: AtWorkFixture = {}): AtWork {
  const at = (now ?? suiteNow()) - ageMs
  let n = 100
  const change = (title: string) => {
    n += 1
    return {
      issue: `issue_${n}`,
      title: `${title} ${n}`,
      short: `${title} ${n}`,
      product: PRODUCTS[n % PRODUCTS.length] ?? null,
      plan: null,
      startedAt: iso(at - 90 * 60_000),
    }
  }
  const agents = Object.entries(stations).flatMap(([station, count]) =>
    Array.from({ length: count }, (_, i) => {
      const unknown = station === 'unknown'
      const stuck = !unknown && i === 0
      const since = at - (count - i) * 7 * 60_000
      return {
        ...change(`A change at ${station}`),
        startedAt: iso(since - 30 * 60_000),
        station: station as AtWorkStation,
        since: unknown ? null : iso(since),
        hereMinutes: unknown ? null : (count - i) * 7,
        usualMinutes: unknown ? null : 6,
        stayMinutes: unknown ? null : 6,
        stuck,
        long: stuck,
        heardAt: iso(stuck ? since : at - 60_000),
        on: 'a fixture',
        say: { words: 'Changing now.ts', at: iso(since) },
        seat: null,
        agent: `lead-${n}-1`,
      }
    }),
  )
  return {
    at: iso(at),
    agents,
    proving: Array.from({ length: proving }, () => ({
      ...change('A proving change'),
      since: iso(at - 3600_000),
      until: iso(at + 20 * 3600_000),
    })),
    aside: Array.from({ length: aside }, () => ({
      ...change('A waiting change'),
      since: iso(at - 3600_000),
      reason: 'timer',
    })),
  }
}

/** Answers the reads of the agents at work. */
export async function serveAtWork(page: Page, fixture: AtWorkFixture | (() => AtWork) = {}): Promise<void> {
  await holdStreamAtWork(page)
  await page.route('**/v1/at-work', (route) =>
    route.fulfill({ json: typeof fixture === 'function' ? fixture() : atWorkFixture(fixture) }),
  )
}

/** Answers the Overview's reads with the fixtures; every call gets one of its own time. Nothing is broken unless a test says so. */
export async function serveNow(
  page: Page,
  fixture: NowFixture | (() => NowModel) = {},
  work: AtWorkFixture | (() => AtWork) = typeof fixture !== 'function' && fixture.quiet
    ? { stations: {}, proving: 0, aside: 0 }
    : {},
): Promise<void> {
  await serveAtWork(page, work)
  await serveFaults(page, [])
  await holdStreamNow(page)
  await page.route('**/v1/now*', (route) => {
    if (typeof fixture === 'function') return route.fulfill({ json: fixture() })
    const window = (new URL(route.request().url()).searchParams.get('window') ?? '24h') as NowWindow
    return route.fulfill({ json: nowFixture({ window, ...fixture }) })
  })
}

/** `SHOT_FAULTS=1`: two that last (one is his) and one that is over, above the limit and on a product's page. */
const shotFaults = () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
  return [
    faultFixture({ name: 'argo', what: 'Argo does not answer' }),
    faultFixture({
      name: 'mail',
      what: 'The mail backup fails and needs its password again',
      projects: ['argo'],
      matter: { id: 'errand_1', act: 'Type the backup password on the box' },
    }),
    faultFixture({ name: 'github', what: "GitHub's reads for this hour are used up", endedAt: ago(10 * 60_000) }),
  ]
}

export const shotAnswers: ShotAnswer[] = [
  {
    path: '/v1/now',
    answer: ({ url }) =>
      Response.json(
        nowFixture({
          productCount: Number(process.env.SHOT_PRODUCTS ?? 34),
          window: NowQuery.parse(Object.fromEntries(url.searchParams)).window,
          limit: process.env.SHOT_LIMIT ? limitFixture() : null,
        }),
      ),
  },
  {
    path: '/v1/faults',
    answer: () =>
      process.env.SHOT_FAULTS ? Response.json({ at: new Date().toISOString(), faults: shotFaults() }) : null,
  },
  {
    // the seeded world reads no GitHub budget: the Console's own host answer, with it
    path: '/v1/host',
    answer: async (asked) => {
      const answer = await asked.forward()
      return Response.json({ ...((await answer.json()) as object), github: githubFixture() })
    },
  },
]
