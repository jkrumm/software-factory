import type { Page } from '@playwright/test'
import {
  AT_WORK_STATIONS,
  type AtWork,
  FLOW_LISTS,
  FLOW_SOURCES,
  type FlowListKey,
  type FlowListModel,
  type FlowMapModel,
  JUDGING_LOOPS,
  type StandingAgentModel,
} from '@software-factory/contract'
import { atWorkFixture, nowFixture, type Stations } from './now-fixture.ts'
import { shippedFixture } from './shipped-fixture.ts'
import type { ShotAnswer } from './shot-answers.ts'
import { holdStreamAtWork } from './stream-at-work.ts'

// The Flow room's two reads on a day with work, on a quiet one, with a jam and with 60 agents: the seeded world has a handful
// of Issues, no look at the queue and no agent that moves on.

const MINUTE = 60_000
const iso = (ms: number) => new Date(ms).toISOString()

export interface FlowFixture {
  /** nothing came in, nobody is at work, nothing is live */
  quiet?: boolean
  /** nine changes at landing, the oldest for 31 minutes, usually 8 */
  jam?: boolean
  /** 40 agents at work */
  crowd?: boolean
  now?: number
}

const NAMES = {
  chats: 'Your chats and filings',
  plans: 'Plans',
  alerts: 'Alerts and signals',
  upkeep: 'Upkeep loops',
  marks: 'Marks and comments',
  agents: 'Other agents',
  other: 'Other',
} as const
const CAME = { chats: 19, plans: 151, alerts: 82, upkeep: 26, marks: 14, agents: 210, other: 0 } as const
const DAY: Stations = { building: 11, checking: 6, reviewing: 3, landing: 4, going_live: 2 }
const JAM: Stations = { ...DAY, landing: 9 }
const CROWD: Stations = { building: 16, checking: 10, reviewing: 5, landing: 7, going_live: 2 }
const USUAL = 8

type Standing = FlowMapModel['standing'][number]

function standingOf(now: number): Standing[] {
  const members: Standing[] = [
    {
      id: 'queue-manager',
      kind: 'member',
      name: 'Queue Manager',
      does: 'Nothing in the queue waits without someone acting on it.',
      actsOn: 'cannot_yet',
      state: 'awake',
      reason: null,
      lastLine: {
        at: iso(now - 95 * MINUTE),
        text: 'Queue Manager - stale waits 28 to 3 - oldest: 41, no setter, waits on the owner - runs dry first: argo, 0.4 d',
      },
      nextAt: null,
      acts: 12,
    },
    {
      id: 'basalt-maintainer',
      kind: 'member',
      name: 'Basalt Maintainer',
      does: 'Keeps the shared libraries released and their users on the newest version.',
      actsOn: 'plans',
      state: 'paused',
      reason: 'weekly budget spent: 10.71 of 10 list dollars; parked until Monday 00:00',
      lastLine: {
        at: iso(now - 9 * 60 * MINUTE),
        text: 'Basalt Maintainer - release lag: basalt-ui, 0 d - next: nothing',
      },
      nextAt: null,
      acts: 3,
    },
  ]
  const LAST: Partial<Record<string, string>> = {
    triage: 'judged 4 signals: 3 to work, 1 noise',
    hygiene: 'looked at 14 repos, 2 findings filed',
    errands: 'asked 1 question again',
  }
  const loops = Object.entries(JUDGING_LOOPS).map(([id, loop], i): Standing => ({
    id,
    kind: 'loop',
    name: loop.name,
    does: loop.does,
    actsOn: loop.actsOn,
    state: id === 'steward' ? 'awake' : 'asleep',
    reason: null,
    lastLine: { at: iso(now - (i + 1) * 4 * MINUTE), text: LAST[id] ?? null },
    nextAt: iso(now + 10 * MINUTE),
    acts: i,
  }))
  return [...members, ...loops]
}

export function flowMapFixture({
  quiet = false,
  jam = false,
  crowd = false,
  now = Date.now(),
}: FlowFixture = {}): FlowMapModel {
  const stations = quiet ? {} : crowd ? CROWD : jam ? JAM : DAY
  const jammed = !quiet && (jam || crowd)
  const count = (value: number) => (quiet ? 0 : value)
  const station = (id: FlowMapModel['stations'][number]['station'], value: number, longest: number | null = null) => ({
    station: id,
    count: value,
    longestMinutes: longest,
    usualMinutes: longest === null ? null : USUAL,
    // nine in ten: the figure building is measured against
    ...(longest === null ? {} : { stayMinutes: USUAL * 3 }),
    // at a jam every change at landing is stuck
    over: id === 'landing' && jammed ? value : 0,
  })
  return {
    at: iso(now),
    window: '24h',
    cameIn: count(Object.values<number>(CAME).reduce((sum, value) => sum + value, 0)),
    sources: FLOW_SOURCES.map((source) => ({
      source,
      name: NAMES[source],
      came: count(CAME[source]),
      became: count(CAME[source] - (source === 'alerts' ? 31 : 0)),
      without: count(source === 'alerts' ? 31 : 0),
      waiting: 0,
    })),
    stations: [
      station('can_start', count(92)),
      station('cannot_yet', count(55)),
      ...AT_WORK_STATIONS.map((id) => station(id, stations[id] ?? 0, id === 'landing' && jammed ? 31 : 5)),
      station('live', count(216)),
      station('proving', count(3)),
    ],
    jam: jammed ? 'landing' : null,
    moves: Array.from({ length: count(12) }, (_, i) => ({
      issue: `issue_${900 + i}`,
      product: 'argo',
      at: iso(now - (30 - i) * MINUTE),
      from: 'going_live' as const,
      to: 'live' as const,
      name: `Change ${900 + i}`,
      minutes: 4,
      why: null,
    })),
    back: {
      redLandings: count(47),
      regressions: count(14),
      rollbacks: 0,
      repairs: count(22),
    },
    standing: standingOf(now),
  }
}

/** The agents at work that belong to the map: at the jam the oldest stands 31 minutes, elsewhere under the usual. */
export function flowWorkFixture({
  quiet = false,
  jam = false,
  crowd = false,
  now = Date.now(),
}: FlowFixture = {}): AtWork {
  const stations = quiet ? {} : crowd ? CROWD : jam ? JAM : DAY
  const work = atWorkFixture({ stations, proving: quiet ? 0 : 3, aside: quiet ? 0 : 4, now })
  const seen = new Map<string, number>()
  return {
    ...work,
    agents: work.agents.map((agent) => {
      const nth = seen.get(agent.station) ?? 0
      seen.set(agent.station, nth + 1)
      const late = agent.station === 'landing' && (jam || crowd)
      const minutes = late ? 31.2 - nth * 3 : Math.max(0.5, 7 - nth * 0.6)
      return { ...agent, since: iso(now - minutes * MINUTE), usualMinutes: USUAL, stuck: late && nth < 3 }
    }),
  }
}

/** The same agents with `issue` one place on: at `station`, or live and watched. */
export function movedOn(work: AtWork, issue: string, station: AtWork['agents'][number]['station'] | 'live'): AtWork {
  const agent = work.agents.find((one) => one.issue === issue)
  if (!agent) throw new Error(`no agent on ${issue}`)
  const others = work.agents.filter((one) => one.issue !== issue)
  if (station !== 'live') return { ...work, agents: [...others, { ...agent, station, since: work.at }] }
  const { title, short, product, plan, startedAt } = agent
  const until = iso(Date.parse(work.at) + 60 * MINUTE)
  return {
    ...work,
    agents: others,
    proving: [...work.proving, { issue, title, short, product, plan, startedAt, since: work.at, until }],
  }
}

const BACK = { red_landings: 47, regressions: 14, rollbacks: 0, repairs: 22 } as const
const CAME_BACK: readonly string[] = Object.keys(BACK)
const TOTALS: Partial<Record<FlowListKey, number>> = { ...CAME, ...BACK, all: 502 }

export const flowListFixture = (of: FlowListKey, now = Date.now()): FlowListModel => ({
  at: iso(now),
  window: '24h',
  of,
  total: TOTALS[of] ?? 0,
  otherWork: 2,
  entries: Array.from({ length: 12 }, (_, i) => ({
    at: iso(now - (i + 1) * 9 * MINUTE),
    title: `What came in as number ${i + 1}, with a title as long as they are`,
    short: `What came in as number ${i + 1}, with a title as long as they are`,
    issue: i === 3 ? null : `issue_${i + 1}`,
    product: 'argo',
    fate: CAME_BACK.includes(of) ? null : i === 3 ? 'without' : 'became',
  })),
})

export const standingFixture = (id: string, now = Date.now()): StandingAgentModel => ({
  at: iso(now),
  id,
  shifts: Array.from({ length: id in JUDGING_LOOPS ? 1 : 5 }, (_, i) => ({
    at: iso(now - (i * 6 + 2) * 60 * MINUTE),
    text: `Stale waits ${9 - i} to ${8 - i}, nothing runs dry within a day`,
  })),
  charter:
    id in JUDGING_LOOPS
      ? null
      : '## What it is for\n\nNothing in the queue waits without someone acting on it.\n\n## Figure\n\nStale waits.',
})

/** The answer of the Flow room's own reads for `path`, or null for another path. */
export function flowAnswer(path: string, fixture: FlowFixture = {}): object | null {
  if (path === '/v1/flow-map') return flowMapFixture(fixture)
  if (path === '/v1/at-work') return flowWorkFixture(fixture)
  const [, kind, id = ''] = /^\/v1\/flow-map\/(list|standing)\/(.+)$/.exec(path) ?? []
  if (kind === 'standing') return standingFixture(id)
  const of = FLOW_LISTS.find((key) => key === id)
  return kind === 'list' && of ? flowListFixture(of) : null
}

/** Answers the Flow page's reads; `work` stands in for the agents at work, so a test can move one. */
export async function serveFlow(page: Page, fixture: FlowFixture = {}, work?: () => AtWork): Promise<void> {
  await holdStreamAtWork(page)
  await page.route(
    (url) =>
      url.pathname.startsWith('/v1/flow-map') || ['/v1/at-work', '/v1/now', '/v1/shipped'].includes(url.pathname),
    (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      if (work && pathname === '/v1/at-work') return route.fulfill({ json: work() })
      // the figures of the Overview, so the queue and what shipped are the same on both pages
      // one instant for the whole fixture: the head counts the last ten hour buckets, so a read later in the clock moves it
      if (pathname === '/v1/now') return route.fulfill({ json: nowFixture({ quiet: fixture.quiet, now: fixture.now }) })
      if (pathname === '/v1/shipped') {
        const shipped = shippedFixture(searchParams)
        const none = { others: 0, him: 0, library: 0, notSaid: 0, agents: 0, nobody: 0 }
        return route.fulfill({
          json: fixture.quiet ? { ...shipped, total: 0, otherWork: 0, counts: none, lines: [] } : shipped,
        })
      }
      const json = flowAnswer(pathname, fixture)
      return json ? route.fulfill({ json }) : route.continue()
    },
  )
}

/** The Flow room's reads for the shots: a jam, on the shots of a `/work/flow` route only. */
export const shotAnswers: ShotAnswer[] = [
  {
    path: /^\/v1\/(flow-map|at-work)/,
    answer: ({ url, routes }) => {
      if (!routes.some((route) => route.startsWith('/work/flow'))) return null
      const flow = flowAnswer(url.pathname, { jam: true })
      return flow ? Response.json(flow) : null
    },
  },
]
