import type { Page } from '@playwright/test'
import type { MacbookModeModel, Place, PlacesModel } from '@software-factory/contract'
import type { ShotAnswer } from './shot-answers.ts'
import { githubFixture } from './now-fixture.ts'

// Where work runs as `GET /v1/places` says it: a full mini with a line, a VPS with room, the MacBook away, GitHub.

const HOUR = 3_600_000

const hours = (share: (i: number) => number | null) => {
  const start = Math.floor(Date.now() / HOUR) * HOUR - 23 * HOUR
  return Array.from({ length: 24 }, (_, i) => ({ at: new Date(start + i * HOUR).toISOString(), share: share(i) }))
}

const place = (key: string, patch: Partial<Place>): Place => ({
  key,
  kind: 'machine',
  name: key,
  state: 'room',
  reason: null,
  silent: false,
  since: null,
  used: 3,
  limit: 12,
  unit: 'load',
  memoryUsedPct: 40,
  memoryPressure: 'normal',
  running: [],
  waiting: [],
  workRunning: 0,
  workWaiting: 0,
  waitingWhy: null,
  hours: hours((i) => 0.2 + (i % 6) * 0.1),
  minutesAtLimit: 0,
  ...patch,
})

const run = (product: string, step: string, minutes: number) => ({
  product,
  step,
  since: new Date(Date.now() - minutes * 60_000).toISOString(),
})

export const placesFixture = (): PlacesModel => ({
  at: new Date().toISOString(),
  window: '24h',
  head: {
    title: 'The mini is full, the VPS has room, the MacBook does not answer',
    line: '3 checks wait for the mini, for memory; 2 of them need something only the mini has.',
  },
  places: [
    place('mini', {
      state: 'full',
      used: 33,
      limit: 36,
      memoryUsedPct: 82,
      reason: 'work stands in line',
      running: [run('software-factory', 'e2e-files', 4), run('argo', 'test', 2), run('basalt-ui', 'check-fast', 1)],
      workRunning: 1,
      waiting: [run('software-factory', 'check-fast', 3), run('argo', 'e2e', 1)],
      workWaiting: 1,
      waitingWhy: 'for memory; 2 of them need something only the mini has',
      hours: hours((i) => (i > 17 ? 1.05 : 0.4 + (i % 5) * 0.1)),
      minutesAtLimit: 310,
    }),
    place('vps', { name: 'VPS', used: 3, running: [run('basalt-ui', 'unit-fast', 2)] }),
    place('macbook', {
      name: 'MacBook',
      state: 'off',
      reason: 'no answer for 42 min',
      silent: true,
      since: new Date(Date.now() - 3.5 * HOUR).toISOString(),
      used: null,
      limit: null,
      memoryUsedPct: null,
      memoryPressure: null,
      hours: hours((i) => (i < 18 ? 0.1 : null)),
    }),
    place('github-jobs', {
      kind: 'github',
      name: "GitHub's jobs",
      state: 'unread',
      reason: 'a job is counted once its run has finished',
      used: null,
      limit: 40,
      unit: 'jobs',
      memoryUsedPct: null,
      memoryPressure: null,
    }),
    place('github-mac', {
      kind: 'github',
      name: "GitHub's Mac jobs",
      state: 'unread',
      reason: 'a job is counted once its run has finished',
      used: null,
      limit: 5,
      unit: 'jobs',
      memoryUsedPct: null,
      memoryPressure: null,
      hours: hours(() => null),
      minutesAtLimit: null,
    }),
    place('github-reads', {
      kind: 'github',
      name: "GitHub's reads",
      used: 1250,
      limit: 5000,
      unit: 'reads',
      memoryUsedPct: null,
      memoryPressure: null,
    }),
  ],
})

/** The MacBook on automatic, working for it. */
export const macbookFixture = (over: Partial<MacbookModeModel> = {}): MacbookModeModel => ({
  at: new Date().toISOString(),
  reachable: true,
  mode: 'auto',
  state: 'serving',
  offered: 4,
  reasons: [],
  since: null,
  changed: false,
  ...over,
})

/** The same places with the MacBook answering, as beside a mode that answers. */
export function withMacbook(model: PlacesModel = placesFixture()): PlacesModel {
  const present = { state: 'room' as const, silent: false, since: null, reason: null, used: 1.2, limit: 10 }
  return {
    ...model,
    places: model.places.map((one) => (one.key === 'macbook' ? { ...one, ...present, memoryUsedPct: 38 } : one)),
  }
}

export async function servePlaces(page: Page, model: PlacesModel = placesFixture()): Promise<void> {
  await page.route('**/v1/places*', (route) => route.fulfill({ json: model }))
}

/** The places name the same reads as the host's budget, as the server does from one record. */
const oneReadFigure = (model: PlacesModel): PlacesModel => {
  const used = githubFixture()[0]?.used ?? null
  return { ...model, places: model.places.map((p) => (p.key === 'github-reads' ? { ...p, used } : p)) }
}

/** `GET /v1/places` with the MacBook away, and its mode. */
export const shotAnswers: ShotAnswer[] = [
  { path: '/v1/places', answer: () => Response.json(oneReadFigure(withMacbook())) },
  { path: '/v1/machines/macbook/mode', answer: () => Response.json(macbookFixture()) },
]
