import type { Page } from '@playwright/test'
import type { HostHistoryModel, NowLimit, NowModel, NowWindow } from '@software-factory/contract'

// The factory now as `GET /v1/now` answers it on a day with work, on a quiet one and with a limit. The seeded world ships a
// handful of Issues and has no stored look at the limit, so the shots and the states the seed cannot make read this.

const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()

const SHAPE = {
  '24h': { bucket: 'hour', size: HOUR, n: 25 },
  '7d': { bucket: '3h', size: 3 * HOUR, n: 57 },
  '30d': { bucket: 'day', size: 24 * HOUR, n: 31 },
} as const satisfies Record<NowWindow, { bucket: NowModel['bucket']; size: number; n: number }>

const SHIPPED = [6, 9, 12, 8, 7, 11, 14, 9, 5, 4, 7, 10, 13, 15, 9, 8, 6, 10, 12, 9, 7, 5, 8, 9]
const SHIPPED_24H = 216
const AT_WORK = [28, 30, 33, 36, 34, 35, 31, 29, 24, 22, 26, 30, 34, 37, 38, 36, 33, 31, 32, 34, 35, 33, 32, 32]

export const limitFixture = (now = Date.now()): NowLimit => ({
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

export const unknownLimitFixture = (now = Date.now()): NowLimit => ({
  ...limitFixture(now),
  kind: 'unknown',
  words: 'not known',
  project: null,
  proof: [],
  second: null,
})

export interface NowFixture {
  window?: NowWindow
  /** no agent, nothing queued, nothing shipped */
  quiet?: boolean
  limit?: NowLimit | null
  /** the whole answer is this much older than now */
  ageMs?: number
  now?: number
}

export function nowFixture({ window = '24h', quiet = false, limit = null, ageMs = 0, now }: NowFixture = {}): NowModel {
  const at = (now ?? Date.now()) - ageMs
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
      shipped: Math.round((SHIPPED[i % SHIPPED.length] ?? 0) * scale * share),
      atWork: quiet ? 0 : (AT_WORK[i % AT_WORK.length] ?? 0) + 0.4,
      queued: quiet ? 0 : 212 - Math.round(60 * Math.sin((i / n) * Math.PI)),
    }
  })
  const total = () => buckets.reduce((sum, b) => sum + b.shipped, 0)
  // the day's buckets add up to what shipped in 24 h at every minute of the hour: the first one takes the difference
  const [first] = buckets
  if (first && window === '24h' && !quiet) first.shipped += SHIPPED_24H - total()
  const part = { state: 'ok', readAt: iso(at) } as const
  const shipped = total()
  const figures = {
    atWork: quiet ? 0 : 32,
    proving: quiet ? 0 : 11,
    queued: quiet ? 0 : 212,
    canStart: quiet ? 0 : 38,
    cannotYet: quiet ? 0 : 174,
    shipped,
    shipped24h: quiet ? 0 : SHIPPED_24H,
  }
  return {
    at: iso(at),
    window,
    bucket,
    parts: { work: part, queue: part, clock: part, lasts: part },
    limit,
    counts: { ...figures, lastsHours: quiet ? null : 61 },
    cannotYetReasons: quiet ? [] : [{ kind: 'chain', words: 'another change', count: 174 }],
    buckets,
    products: [
      { product: 'argo', ...figures, shippedPerBucket: buckets.map((b) => b.shipped), lastsHours: null, own: null },
    ],
    other: null,
  }
}

/** What GitHub answered this hour: the one window `/v1/host` needs for the Overview's meter. */
export const githubFixture = (now = Date.now()): HostHistoryModel['github'] => [
  { resetAt: iso(now + 22 * 60_000), used: 1840, limit: 5000, calls: [] },
]

/** Answers the Overview's read with the fixture; every call gets one of its own time. */
export async function serveNow(page: Page, fixture: NowFixture | (() => NowModel) = {}): Promise<void> {
  await page.route('**/v1/now*', (route) => {
    if (typeof fixture === 'function') return route.fulfill({ json: fixture() })
    const window = (new URL(route.request().url()).searchParams.get('window') ?? '24h') as NowWindow
    return route.fulfill({ json: nowFixture({ window, ...fixture }) })
  })
}
