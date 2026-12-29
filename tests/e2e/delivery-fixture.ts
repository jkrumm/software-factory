import type { Page } from '@playwright/test'
import { WAY_PARTS, type WayModel, type WayParts, type WayRow } from '@software-factory/contract'
import type { ShotAnswer } from './shot-answers.ts'

// `GET /v1/way` on a day with work. The seeded world has no closed changes with a way time, so the shots and the states
// the seed cannot make read this.

const HOUR = 3_600_000

/** minutes of start, owner, agent, review, slot, checks, github, merge, live */
const MINUTES: readonly (readonly [string, 'before' | 'after', number, readonly number[]])[] = [
  ['Basalt UI', 'before', 87, [128, 0, 30, 6, 4, 18, 20, 34, 3]],
  ['software-factory', 'before', 93, [101, 2, 22, 5, 2, 14, 12, 15, 5]],
  ['Planning Poker', 'before', 33, [74, 0, 18, 4, 0, 11, 14, 6, 2]],
  ['Argo', 'after', 93, [66, 0, 19, 4, 0, 8, 6, 3, 2]],
  ['Agent stack', 'after', 63, [52, 0, 16, 4, 0, 10, 0, 2, 2]],
]

const partsOf = (values: readonly number[]): WayParts =>
  Object.fromEntries(WAY_PARTS.map((part, i) => [part, values[i] ?? 0])) as WayParts

const sumOf = (parts: WayParts) => WAY_PARTS.reduce((sum, part) => sum + parts[part], 0)

function rowOf(
  product: string,
  gate: 'before' | 'after',
  ships: number,
  values: readonly number[],
  at: number,
): WayRow {
  const parts = partsOf(values)
  const sum = sumOf(parts)
  // one dot per live ship, spread around the median as real days are: most under it, a long tail above
  const points = Array.from({ length: ships - 2 }, (_, i) => {
    const toLive = Math.max(12, Math.round((sum - 8) * Math.exp((((i * 37) % 101) / 101 - 0.5) * 3)))
    return {
      issue: `issue_${8000 + at * 100 + i}`,
      name: `The room link shows who is still voting, ship ${i + 1}`,
      toLive,
      worked: Math.round(toLive * 0.4),
    }
  }).sort((a, b) => a.toLive - b.toLive)
  return {
    product,
    ships,
    live: ships - 2,
    toLive: {
      median: sum - 8,
      waited: Math.round((sum - 8) * 0.6),
      worked: Math.round((sum - 8) * 0.4),
      slowest: sum * 3,
    },
    points,
    parts,
    sum,
    median: sum - 8,
    minutes: [sum - 8],
    quartiles: { q1: sum - 8, median: sum - 8, q3: sum - 8 },
    gate,
    list: Array.from({ length: 3 }, (_, i) => ({
      issue: `issue_${8000 + at * 10 + i}`,
      title: `The room link shows who is still voting, ship ${i + 1}`,
      short: `The room link shows who is still voting, ship ${i + 1}`,
      toLive: sum * (3 - i),
      parts: partsOf(values.map((value) => value * (3 - i))),
    })),
  }
}

export function wayFixture(search: URLSearchParams = new URLSearchParams(), now = Date.now()): WayModel {
  const products = MINUTES.map(([product, gate, ships, values], at) => rowOf(product, gate, ships, values, at))
  const few: WayRow = {
    product: 'Iris',
    ships: 4,
    live: 3,
    parts: null,
    toLive: null,
    points: [40, 95, 300].map((toLive, i) => ({
      issue: `issue_89${i}0`,
      name: `Iris ship ${i + 1}`,
      toLive,
      worked: 20,
    })),
    sum: null,
    median: null,
    minutes: [],
    quartiles: null,
    gate: 'after',
    list: [],
  }
  return {
    at: new Date(now).toISOString(),
    window: search.get('window') === '7d' ? '7d' : '24h',
    from: new Date(now - 24 * HOUR).toISOString(),
    head: {
      ships: 411,
      live: 399,
      toLive: { median: 157, waited: 110, worked: 47, slowest: 745 },
      minutes: [40, 157, 745],
      quartiles: { q1: 90, median: 157, q3: 320 },
    },
    before: {
      ships: 340,
      live: 330,
      toLive: { median: 181, waited: 130, worked: 51, slowest: 802 },
      minutes: [181],
      quartiles: { q1: 181, median: 181, q3: 181 },
    },
    parts: WAY_PARTS.map((part, i) => ({
      part,
      minutes: MINUTES.reduce((sum, [, , ships, values]) => sum + ships * (values[i] ?? 0), 0),
      changes: part === 'owner' ? 4 : 411,
      median: MINUTES[2]?.[3][i] ?? 0,
    })).sort((a, b) => b.minutes - a.minutes),
    products: [...products, few],
    other: { ...rowOf('other', 'before', 38, [80, 0, 24, 4, 0, 10, 12, 6, 2], 9), product: null, gate: null, list: [] },
    lost: {
      lines: [
        {
          cause: 'known_red',
          words: 'a known red waited for its agent',
          product: 'Basalt UI',
          ships: 31,
          minutes: 410,
          repair: { issue: 'issue_7001', state: 'building', since: null },
        },
        {
          cause: 'same_red',
          words: 'the same red ran again',
          product: 'software-factory',
          ships: 12,
          minutes: 190,
          repair: { issue: 'issue_7002', state: 'live', since: new Date(now - 20 * HOUR).toISOString() },
        },
        {
          cause: 'no_answer',
          words: 'a green CI went unread, the hourly GitHub reads ran out',
          product: 'software-factory',
          ships: 26,
          minutes: 44,
          repair: { issue: 'issue_7003', state: 'filed', since: null },
        },
        {
          cause: 'beside_free',
          words: 'a check queued on the mini while a step host had room',
          product: null,
          ships: 3,
          minutes: 36,
          repair: null,
        },
      ],
      rest: { lines: 4, minutes: 41 },
      minutes: 721,
    },
  }
}

export async function serveWay(
  page: Page,
  model: (search: URLSearchParams) => WayModel = (search) => wayFixture(search),
): Promise<void> {
  await page.route('**/v1/way*', (route) => route.fulfill({ json: model(new URL(route.request().url()).searchParams) }))
}

/** `GET /v1/way` for the shots: a day with work. */
export const shotAnswers: ShotAnswer[] = [
  { path: '/v1/way', answer: ({ url }) => Response.json(wayFixture(url.searchParams)) },
]
