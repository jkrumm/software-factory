import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { shellReady } from './shell-support.ts'
import { serveFlow } from './flow-map-fixture.ts'
import { serveLookAt } from './look-fixture.ts'
import { serveMachines } from './machines-fixture.ts'
import { networkQuiet, watchNetwork } from './network.ts'
import { TABLETS, TOUCH, untouchable } from './touch.ts'
import type { SeededHistory } from './seed-history.ts'
import type { SeededChat } from './seed-thread.ts'
import { api } from './seed.ts'

/**
 * The fit at the widths a screen is read on: the phone, the tablet by touch (lying and standing), a narrow window and the desk. The Shell's `main` scrolls inside itself, so `document.scrollWidth` says nothing, and a box wider than the
 * column is clipped by `main` or by an `overflow-hidden` ancestor instead of widening the page. The proof is geometry:
 * no element of `main` has a right edge past the viewport, whatever clips it, unless it sits inside a scroller meant to
 * scroll sideways (and that scroller itself ends inside the viewport).
 *
 * The seed is short, and short content fits by luck: the live Console clipped Improve by 45 px and a Review card by 16 px
 * while this file passed. So the places are walked with content as long as the live data (see `liveShaped`).
 *
 * The Shell is `h-dvh` and only its `main` scrolls: anything that makes the document itself larger than the viewport gives
 * a second scroll container, so the walk over the places holds the document to the viewport too.
 *
 * The phone and both tablets run on every pull request, 900 and 1800 wide nightly (`wide/phone-fit-*`).
 */
const PHONE = 390
const VIEWPORTS = {
  phone: { width: PHONE, height: 844 },
  narrow: { width: 900, height: 1200 },
  desk: { width: 1800, height: 1200 },
  'tablet-lying': { ...TABLETS[0], touch: true },
  'tablet-standing': { ...TABLETS[1], touch: true },
}

/** Every element of `root` (default `main`) that reaches past the viewport's right edge, and the root if it scrolls sideways; empty when all fit. */
const overhang = (page: Page, root = 'main'): Promise<string[]> =>
  page.evaluate<string[]>(`(() => {
    const out = []
    const width = window.innerWidth
    const main = document.querySelector('${root}')
    if (!main) return ['nothing to measure']
    const describe = (el) => {
      const own = el.querySelector('h3')?.textContent ?? el.textContent ?? ''
      return el.tagName.toLowerCase() + (el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label') + ']' : '') +
        ' "' + own.trim().slice(0, 40) + '"'
    }
    // a descendant of a scroller meant to scroll sideways (the Flow totals carousel, a wide table) is swiped, not clipped
    const swipes = (el) => {
      for (let up = el.parentElement; up && up !== main; up = up.parentElement)
        if (/auto|scroll/.test(getComputedStyle(up).overflowX)) return true
      return false
    }
    // the visually hidden text (sr-only: a 1 px absolute box that clips what is inside, a chart's table) is not on screen
    const hidden = (el) => {
      for (let up = el; up && up !== main; up = up.parentElement) {
        const box = up.getBoundingClientRect()
        if (getComputedStyle(up).position === 'absolute' && box.width <= 1 && box.height <= 1) return true
      }
      return false
    }
    for (const el of main.querySelectorAll('*')) {
      if (el instanceof SVGElement && !(el instanceof SVGSVGElement)) continue
      const box = el.getBoundingClientRect()
      // nothing laid out (display: none) has no width to clip
      if (box.width === 0 || box.height === 0) continue
      if (hidden(el) || swipes(el)) continue
      if (box.right > width + 0.5) out.push(describe(el) + ' ends at ' + Math.round(box.right))
    }
    if (main.scrollWidth > main.clientWidth) out.push('main scrolls sideways by ' + (main.scrollWidth - main.clientWidth))
    return out.slice(0, 12)
  })()`)

const settle = async (page: Page) => {
  await shellReady(page)
  await networkQuiet(page)
}

/** Nothing reaches past the right edge, and the document is exactly the viewport. */
const fits = async (page: Page) => {
  expect(await overhang(page)).toEqual([])
  const { height, width, ...inner } = await page.evaluate<Record<string, number>>(`({
    height: document.scrollingElement?.scrollHeight ?? -1,
    width: document.scrollingElement?.scrollWidth ?? -1,
    innerHeight: window.innerHeight,
    innerWidth: window.innerWidth,
  })`)
  expect({ height, width }, 'the document is as large as the viewport, so only main scrolls').toEqual({
    height: inner.innerHeight,
    width: inner.innerWidth,
  })
}

/** What the live Console had on 2026-11-09: a Review as long as a sentence on an Issue with a long title, 489 Issues counted, 4-digit figures, refusals named by their whole sentence. */
const LONG_TITLE = 'What Basalt takes from the Console, and what the Console takes back from Basalt in return'
const LONG_ISSUE = 'Console: phone clipping still live on Improve and Needs you and every other screen of the phone'
const REFUSAL =
  'A ship was refused: ship refused: commit bded2057c0d4a2e6ac1b1b2b2b3d3c1d0e0a0f0f is not in origin/master, merge it'

const liveShaped = async (page: Page) => {
  const rewrite = (url: string | RegExp, change: (body: Record<string, unknown>) => void) =>
    page.route(url, async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as Record<string, unknown>
      change(body)
      await route.fulfill({ response, json: body })
    })
  await rewrite('**/v1/friction?*', (body) => {
    body.issues = 489
    body.closed = 480
    body.since = '2026-11-07T16:35:26.398Z'
    const counts = (body.counts ?? []) as Record<string, unknown>[]
    body.counts = [
      ...counts.map((row) => ({ ...row, count: 1234 })),
      {
        key: 'refusal:long',
        group: 'refusal',
        label: REFUSAL,
        count: 1234,
        perIssue: 0.0038910505836575876,
        previous: 1100,
      },
    ]
  })
  await rewrite('**/v1/kpis?*', (body) => {
    for (const kpi of (body.kpis ?? []) as Record<string, unknown>[]) {
      kpi.n = 4891
      kpi.count = 1124
    }
  })
  await rewrite('**/v1/needs', (body) => {
    const items = (body.items ?? []) as Record<string, unknown>[]
    for (const item of items) {
      item.title = LONG_TITLE
      item.summary = LONG_TITLE
      item.issue = 'issue_1'
      item.repo = 'software-factory'
    }
  })
  await rewrite(/\/v1\/issues\/\d+(\?.*)?$/, (body) => {
    body.title = LONG_ISSUE
    body.filedTitle = LONG_ISSUE
  })
  await rewrite('**/v1/issues?*', (body) => {
    const issues = (body.issues ?? []) as Record<string, unknown>[]
    for (const card of issues) if (card.ref === 'issue_1') card.title = LONG_ISSUE
  })
}

const PATHS = [
  '/factory',
  '/factory?hours=168',
  '/limits/subscriptions',
  '/limits/machines',
  '/limits',
  '/limits/machines/mini',
  '/results',
  '/work/flow',
  '/results/fast',
  '/results/fast?open=targets&days=30d',
  '/results/fast?open=changes',
  '/results/fast?open=wasted',
  '/yours',
  '/',
  '/products',
  '/results/fast?open=plans',
  '/work',
  '/work?station=cannot',
  '/work?station=closed',
  '/work/chain',
  '/documents',
  '/chats',
  '/chats/talk',
  '/documents/reading',
  '/products/argo',
  '/products/argo/plans',
  '/products/argo/work',
  '/products/argo/documents',
  '/products/argo/setup',
]

/**
 * One width. Each width is its own `phone-fit-<name>.e2e.ts`, so the CI shards can share them out and run them beside each
 * other: as one file they were 390 s in one worker, and every pull request waited for that shard.
 */
export function phoneFitSuite(name: keyof typeof VIEWPORTS) {
  const { touch, ...viewport } = VIEWPORTS[name] as { width: number; height: number; touch?: boolean }
  test.describe(`${viewport.width} wide${touch ? ' by touch' : ''}`, () => {
    test.use({ viewport, ...(touch ? TOUCH : {}) })

    for (const path of PATHS) {
      test(`nothing reaches past the right edge on ${path} with content as long as the live data`, async ({ page }) => {
        await liveShaped(page)
        await page.goto(path)
        await settle(page)
        await fits(page)
      })
    }

    test('an artifact page fits the viewport', async ({ page }) => {
      const { spec } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as { spec: string }
      await page.goto(`/artifacts/${spec}`)
      await settle(page)
      await fits(page)
    })

    test('a chat of a whole day stays inside the viewport', async ({ page }) => {
      const { day } = JSON.parse(process.env.E2E_CHATS ?? '{}') as SeededChat
      await page.goto(`/chats/${day}`)
      await settle(page)
      expect(await overhang(page)).toEqual([])
    })

    test('a chat with a document, a shipped change and a wide picture stays inside the viewport', async ({ page }) => {
      const { shown } = JSON.parse(process.env.E2E_CHATS ?? '{}') as SeededChat
      await page.goto(`/chats/${shown}`)
      await settle(page)
      await expect(page.getByTestId('talk-picture')).toBeVisible()
      expect(await overhang(page)).toEqual([])
    })

    test('every fold of a change page stays inside the viewport, with a long title', async ({ page }) => {
      const { rich } = JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory
      await liveShaped(page)
      for (const tab of ['way', 'activity', 'evidence', 'checkpoints']) {
        await page.goto(`/issues/${rich.replace('issue_', '')}?tab=${tab}`)
        await settle(page)
        expect(await overhang(page), tab).toEqual([])
      }
    })

    test("an agent's page stays inside the viewport, with a long title", async ({ page }) => {
      const { working } = JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory
      await liveShaped(page)
      await page.goto(`/agents/lead-${working.replace('issue_', '')}-1`)
      await settle(page)
      expect(await overhang(page)).toEqual([])
    })

    test('an open matter of every kind stays inside the viewport, even with a word that cannot break', async ({
      page,
      apiUrl,
    }) => {
      // every card in turn, under one budget
      test.slow()
      const word = `https://example.com/${'a-very-long-path-segment-'.repeat(8)}`
      await api(apiUrl, '/signals', {
        from: 'feedback:phoneapp',
        title: `Broken link ${word}`,
        text: `It said ${word} and nothing else.`,
      })
      const { matters: items } = await api<{ matters: { id: string; text?: string; act: string }[] }>(
        apiUrl,
        '/v1/yours',
      )
      expect(items.length).toBeGreaterThan(0)
      for (const item of items) {
        await page.goto(`/yours?item=${item.id}`)
        await expect(page.getByTestId('matter')).toBeVisible()
        await networkQuiet(page)
        expect(await overhang(page), item.id).toEqual([])
        // the panel stands outside `main`
        expect(await overhang(page, '[data-slot="peek"]'), item.id).toEqual([])
      }
      // leave the counts of Yours as the other files expect them
      const long = items.find((item) => item.text?.startsWith('Broken link'))
      if (long) await api(apiUrl, `/signals/${encodeURIComponent(long.id)}/dismiss`, { reason: 'Test signal' })
    })
  })
}

/** The places that stay. How fast and Figures, and those Yours and Documents replace, are held to the fit alone. */
const places = () => {
  const chats = JSON.parse(process.env.E2E_CHATS ?? '{}') as SeededChat
  const { rich, working } = JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory
  const { shotSpec } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as { shotSpec: string }
  return [
    '/',
    '/yours',
    '/work',
    '/documents',
    '/chats',
    `/chats/${chats.day}`,
    `/chats/${chats.ended}`,
    `/agents/lead-${working.replace('issue_', '')}-1`,
    `/issues/${rich.replace('issue_', '')}`,
    `/artifacts/${shotSpec}`,
    '/results',
    '/limits/subscriptions',
    '/work/flow',
    '/limits/machines',
    '/limits/machines/mini',
  ]
}

/** What a thumb reaches on the tablet, lying or standing. */
export function tabletTouchSuite(viewport: (typeof TABLETS)[number]) {
  test(`every control of the places that stay is 44 px for a thumb, ${viewport.width} wide`, async ({
    browser,
    consoleUrl,
  }) => {
    test.slow()
    // No service worker: on CI's runners Chromium cancels scripts the worker serves as this one tab goes to the next place
    // (ERR_ABORTED), and the app never starts: a blank page. See the same in screenshots-suite.ts.
    const context = await browser.newContext({ viewport, ...TOUCH, baseURL: consoleUrl, serviceWorkers: 'block' })
    const page = await context.newPage()
    watchNetwork(page)
    await serveLookAt(page)
    await serveFlow(page)
    await serveMachines(page)
    const found: string[] = []
    for (const path of places()) {
      await page.goto(path)
      await settle(page)
      found.push(...(await untouchable(page)).map((line) => `${path}: ${line}`))
    }
    await context.close()
    expect(found).toEqual([])
  })
}

export function standingDocumentSuite() {
  test('standing, an open document has the page alone', async ({ browser, consoleUrl }) => {
    const { shotSpec } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as { shotSpec: string }
    const context = await browser.newContext({ viewport: TABLETS[1] ?? null, ...TOUCH, baseURL: consoleUrl })
    const page = await context.newPage()
    watchNetwork(page)
    await page.goto(`/artifacts/${shotSpec}`)
    await settle(page)
    await expect(page.locator('.artifact-prose').first()).toBeVisible()
    await expect(page.getByRole('region', { name: 'Artifacts and collections' })).toBeHidden()
    await context.close()
  })
}

export function wideTableSuite() {
  test.describe('a wide table on the phone', () => {
    test.use({ viewport: { width: PHONE, height: 844 } })

    test('a Markdown artifact with a wide table stays inside the phone and the table scrolls inside its wrapper', async ({
      page,
    }) => {
      const { spec } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as { spec: string }
      const cell = 'unbreakable_identifier_that_keeps_its_width'
      const wide = [
        '| Layer | Owns | Reads | Writes |',
        '|-|-|-|-|',
        ...[1, 2, 3].map(() => `| ${cell} | ${cell} | ${cell} | ${cell} |`),
      ]
      await page.route(`**/v1/artifacts/${spec}**`, async (route) => {
        const response = await route.fetch()
        const body = (await response.json()) as { content?: unknown }
        if (typeof body.content === 'string') body.content = `${body.content}\n\n${wide.join('\n')}\n`
        await route.fulfill({ response, json: body })
      })
      await page.goto(`/artifacts/${spec}`)
      const table = page.locator('.artifact-prose table').last()
      await expect(table).toBeVisible()
      await networkQuiet(page)
      expect(await overhang(page)).toEqual([])
      const prose = await page.locator('.artifact-prose').first().boundingBox()
      expect(prose?.width).toBeLessThanOrEqual(PHONE)
      const wrapper = table.locator('xpath=ancestor::*[@data-slot="scroll-area"][1]')
      expect(await wrapper.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    })
  })
}
