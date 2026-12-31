import type { Page } from '@playwright/test'
import {
  CHANGE_WORDS,
  type ChangeView,
  type LimitHourView,
  type LimitKind,
  type LimitsView,
} from '@software-factory/contract'
import { suiteNow } from './fixtures.ts'
import type { ShotAnswer } from './shot-answers.ts'

// The limits and the changes as the band and the numbers above the bars read them. The seeded world has judged no hour and
// recorded no act, so the shots and the states of `changes.e2e.ts` read these.

const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()

/** The kind of each of the last hours, newest first: the two newest are not judged yet, the oldest before the record. */
const KINDS: readonly (LimitKind | null)[] = [
  null,
  null,
  ...Array<LimitKind>(4).fill('merge'),
  ...Array<LimitKind>(5).fill('processor'),
  ...Array<LimitKind>(3).fill('places'),
  'ramp',
  'ramp',
  ...Array<LimitKind>(4).fill('processor'),
  'memory',
  'memory',
  null,
  null,
  null,
]

const parts = {
  sets: 12,
  waiting: 41,
  kinds: { claim: { first: 90, any: 120 }, load: { first: 20, any: 40 } },
  projects: { argo: 90 },
  lanes: [],
  leading: 'claim',
  merge: { project: 'argo', minutes: 56 },
  ci: { minutesAtCap: 12, cap: 40, unreadRuns: 0 },
}

/** The hours that have ended, newest first; `corrected`: the third newest was judged `processor` and corrected to `merge`. */
export function limitsFixture(hours: number, now = suiteNow()): LimitsView {
  const last = Math.floor(now / HOUR) * HOUR
  const limits = Array.from({ length: hours }, (_, i): LimitHourView => {
    const kind = KINDS[i % KINDS.length] ?? null
    const judged = i >= 2 && kind !== null && i < 26 + Math.max(0, hours - 26) * 0.9
    return {
      hour: iso(last - (i + 1) * HOUR),
      judged,
      kind: judged ? (i === 2 ? 'processor' : kind) : null,
      figure: null,
      unit: null,
      threshold: null,
      since: null,
      share: null,
      second: null,
      parts: judged ? parts : null,
      ruleVersion: judged ? 1 : null,
      corrected:
        i === 2
          ? { kind: 'merge', why: 'the merge window was held by one stuck land', by: 'owner', at: iso(now - HOUR) }
          : null,
    }
  })
  return { hours, readAt: new Date(now).toISOString(), limits }
}

export const change = (id: number, ageHours: number, over: Partial<ChangeView> = {}, now = suiteNow()): ChangeView => ({
  origin: 'hand',
  id,
  key: `fixture-${id}`,
  at: iso(now - ageHours * HOUR),
  what: `Merge line: change ${id} to the window`,
  project: 'argo',
  issue: null,
  ref: `abc12${id}`,
  by: 'agent',
  figure: 'merge wait',
  limit: 'merge window',
  before: { text: '14 min', value: 14, unit: 'min' },
  after: { text: '6 min', value: 6, unit: 'min' },
  verdict: CHANGE_WORDS[(id - 1) % CHANGE_WORDS.length] ?? 'waiting',
  judgedAt: null,
  source: 'change add',
  first: null,
  kind: 'tuning',
  endedAt: null,
  ...over,
})

/** Twelve tunings and two orders within a day: one without a figure, one order that stands. */
export function changesFixture(now = suiteNow()): ChangeView[] {
  const tunings = Array.from({ length: 12 }, (_, i) => change(i + 1, 22 - i * 1.7, {}, now))
  const orders = [
    change(
      13,
      3.4,
      {
        what: 'queue next: Issue 42, the cure of the merge line',
        kind: 'order',
        figure: '',
        before: null,
        after: null,
        limit: null,
        verdict: 'waiting',
        source: 'queue next',
        issue: 'issue_42',
      },
      now,
    ),
    change(
      14,
      11,
      { what: 'queue places: argo 3 until tomorrow', kind: 'order', figure: '', limit: null, endedAt: iso(now) },
      now,
    ),
  ]
  return [...tunings, ...orders].toSorted((a, b) => b.at.localeCompare(a.at))
}

export interface BandServed {
  /** the one instant the band and its fixtures read: a test that also keys a stretch by the hour passes the same one */
  now?: number
  limits?: (hours: number) => unknown
  changes?: () => ChangeView[]
}

export async function serveBand(page: Page, served: BandServed = {}): Promise<void> {
  const now = served.now ?? suiteNow()
  const changes = served.changes ?? (() => changesFixture(now))
  const limits = served.limits ?? ((hours: number) => limitsFixture(hours, now))
  await page.route('**/v1/limits?*', (route) =>
    route.fulfill({ json: limits(Number(new URL(route.request().url()).searchParams.get('hours'))) }),
  )
  await page.route('**/v1/changes?*', (route) => {
    const days = Number(new URL(route.request().url()).searchParams.get('days'))
    return route.fulfill({ json: { days, readAt: new Date(now).toISOString(), changes: changes() } })
  })
}

/** `GET /v1/limits` and `GET /v1/changes` for the shots: the band and the numbers above the bars. */
export const shotAnswers: ShotAnswer[] = [
  { path: '/v1/limits', answer: ({ url }) => Response.json(limitsFixture(Number(url.searchParams.get('hours')))) },
  {
    path: '/v1/changes',
    answer: ({ url }) =>
      Response.json({
        days: Number(url.searchParams.get('days')),
        readAt: new Date().toISOString(),
        changes: changesFixture(),
      }),
  },
]
