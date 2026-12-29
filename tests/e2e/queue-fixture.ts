import { countWaits, type QueueListEntry, type QueueListModel, type RunwayModel } from '@software-factory/contract'
import type { ShotAnswer } from './shot-answers.ts'

// The line as `GET /v1/queue` answers it: the seeded world has no stored look, so the page's test and the design shots read
// this. The figures are the page's own: how many can start, how many cannot yet, by which reason.

const iso = (ms: number) => new Date(ms).toISOString()
const DAY = 86_400_000

const TITLES = [
  'The merge line reads its queue once, not once per change',
  'A Report opens at its first unread paragraph',
  'The accounts page says which account runs out first',
  'Search finds a comment by what it was written on',
  'The check run of a lead uses the VPS again',
  'A long title under Your comments stays on one line on the phone',
  'Documents show how their plan stands today',
  'The runway names the product that runs dry first',
] as const

const PRODUCTS = ['Argo', 'Basalt UI', 'Factory', 'Dotfiles'] as const

const ENDS = {
  load: { words: 'Host load', ends: 'starts when the machine has room', by: 'machine' },
  chain: { words: 'Another Issue', ends: 'starts once the other change is live', by: 'machine' },
  claim: { words: "The repo's own limit", ends: 'starts when a place in the repo is free', by: 'machine' },
  date: { words: 'A date', ends: 'starts on its date', by: 'clock' },
  drain: { words: 'A drain', ends: 'starts once the queue runs again', by: 'you' },
} as const

const CAUSES = {
  load: { kind: 'room', by: 'machine' },
  chain: { kind: 'change', by: 'machine' },
  claim: { kind: 'agents_at_once', by: 'machine' },
  date: { kind: 'date', by: 'machine' },
  drain: { kind: 'stopped_product', by: 'you' },
} as const

export interface QueueFixture {
  /** how many can start, and how many of each reason cannot yet */
  canStart?: number
  cannot?: Partial<Record<keyof typeof ENDS, number>>
  now?: number
}

export function queueFixture({
  canStart = 12,
  cannot = { chain: 9, claim: 6, date: 3, drain: 2 },
  now = Date.now(),
}: QueueFixture = {}): QueueListModel {
  let n = 0
  const make = (over: Partial<QueueListEntry>): QueueListEntry => {
    n += 1
    return {
      place: n,
      issue: `issue_${1000 + n}`,
      title: TITLES[n % TITLES.length] ?? 'A change',
      short: TITLES[n % TITLES.length] ?? 'A change',
      product: PRODUCTS[n % PRODUCTS.length] ?? 'Argo',
      plan: n % 3 === 0 ? 'overview' : null,
      size: null,
      since: iso(now - n * 3_600_000),
      waitCause: { kind: 'room', on: [], until: null, by: 'machine' },
      canStart: true,
      first: null,
      next: null,
      reasons: [],
      ends: null,
      waitsOn: null,
      pause: null,
      ...over,
    }
  }
  const held = (kind: keyof typeof ENDS): Partial<QueueListEntry> => {
    const spec = ENDS[kind]
    const opensAt = kind === 'date' ? iso(now + 9 * DAY) : null
    return {
      waitCause: {
        ...CAUSES[kind],
        on:
          kind === 'chain'
            ? [{ kind: 'change', id: 'issue_1001', title: TITLES[1], short: TITLES[1], product: PRODUCTS[1] }]
            : [],
        until: opensAt,
      },
      canStart: false,
      reasons: [{ kind, words: spec.words, message: '', opensAt }],
      ends: { by: spec.by, words: spec.ends },
      ...(kind === 'chain' ? { waitsOn: { issue: 'issue_1001', title: TITLES[1], short: TITLES[1] } } : {}),
      ...(kind === 'drain' ? { pause: { by: 'owner', since: iso(now - 2 * DAY) } } : {}),
    }
  }
  const entries: QueueListEntry[] = []
  for (let i = 0; i < canStart; i++)
    entries.push(
      make({
        // one change is already first, so the pictures show the "next" mark
        ...(i === 0
          ? { first: 'landing', next: { at: iso(now - 60_000), auto: true, why: 'a fix of the landing line' } }
          : {}),
        reasons: [{ kind: 'load', words: ENDS.load.words, message: '', opensAt: null }],
        ends: { by: 'machine', words: ENDS.load.ends },
      }),
    )
  const groups = Object.entries(cannot)
    .map(([kind, count]) => ({ kind: kind as keyof typeof ENDS, count: count ?? 0 }))
    .filter((group) => group.count > 0)
    .sort((a, b) => b.count - a.count)
  for (const { kind, count } of groups)
    for (let i = 0; i < count; i++) {
      const entry = held(kind)
      // one row is held twice, so the pictures show the further reason
      if (kind === 'chain' && i === 0)
        entry.reasons = [...(entry.reasons ?? []), { kind: 'load', words: ENDS.load.words, message: '', opensAt: null }]
      entries.push(make(entry))
    }
  const stuck = entries.length - canStart
  return {
    at: iso(now),
    look: { state: 'ok', readAt: iso(now - 20_000) },
    counts: { queued: entries.length, canStart, cannotYet: stuck },
    waits: countWaits(entries.map((entry) => entry.waitCause)),
    products: [...new Set(entries.map((entry) => entry.product))].sort((a, b) => a.localeCompare(b)),
    groups: groups.map(({ kind, count }) => ({
      kind,
      words: ENDS[kind].words,
      ends: { by: ENDS[kind].by, words: ENDS[kind].ends },
      count,
    })),
    matched: entries.length,
    entries,
  }
}

/** A runway of 15 hours in which argo runs dry first. */
export function queueRunwayFixture(now = Date.now()): RunwayModel {
  const figure = {
    minutes: 1200,
    running: 3,
    ready: 10,
    blocked: 4,
    days: { low: 0.55, high: 0.63 },
    hours: 15,
    paces: [],
    shipped: [],
    why: null,
  }
  return {
    at: iso(now),
    queueRead: true,
    shipped24h: 216,
    all: figure,
    behindYou: { issues: 0, items: 0 },
    projects: [{ ...figure, project: 'argo', hours: 3 }],
    dated: [],
  }
}

export const shotAnswers: ShotAnswer[] = [
  // the seeded world stores no look of admission
  { path: '/v1/queue', answer: () => Response.json(queueFixture()) },
  // the runway beside it, on the queue room alone
  {
    path: '/v1/runway',
    answer: ({ routes }) => (routes.includes('/work') ? Response.json(queueRunwayFixture()) : null),
  },
]
