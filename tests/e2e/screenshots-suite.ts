import { join } from 'node:path'
import type { BrowserContext, Page } from '@playwright/test'
import { expect, preparePage, test } from './fixtures.ts'
import { shellReady } from './shell-support.ts'
import { networkQuiet, watchNetwork } from './network.ts'
import { SPEC_QUOTE } from './seed-artifacts.ts'
import { api } from './seed.ts'

const OUT = join(import.meta.dir, 'out', 'screenshots')

const SCREENS = [
  { name: 'needs-you', path: '/needs-you' },
  { name: 'yours', path: '/yours' },
  { name: 'overview', path: '/' },
  { name: 'at-work', path: '/work/at-work' },
  { name: 'flow', path: '/work/flow' },
  { name: 'fast', path: '/results/fast' },
  { name: 'fast-plans', path: '/results/fast?open=plans' },
  { name: 'work', path: '/work' },
  { name: 'work-waiting', path: '/work?state=waiting' },
  { name: 'work-held', path: '/work?as=held' },
  { name: 'work-done', path: '/work?as=done' },
  { name: 'product-argo', path: '/products/argo' },
  { name: 'product-argo-setup', path: '/products/argo/setup' },
  { name: 'chain', path: '/work?as=chain' },
  { name: 'factory', path: '/factory' },
  { name: 'subscriptions', path: '/limits/subscriptions' },
  { name: 'machines', path: '/limits/machines' },
  { name: 'bottleneck', path: '/limits' },
  { name: 'fast-targets', path: '/results/fast?open=targets&days=30d' },
  { name: 'factory-7d', path: '/factory?hours=168' },
] as const

/** The artifact page: a Report in the shared HTML template, a Report compared with its first revision. */
function artifactScreens() {
  const ids = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as {
    revised: string
    shotReport: string
    collections: { pinned: { id: string } }
  }
  return [
    { name: 'library', path: '/documents' },
    { name: 'reading', path: '/documents/reading' },
    { name: 'artifact-collection', path: `/artifacts/collections/${ids.collections.pinned.id}` },
    { name: 'artifact-report', path: `/artifacts/${ids.shotReport}` },
    { name: 'artifact-compare', path: `/artifacts/${ids.revised}?revision=2&compare=1` },
  ]
}

/** The Issue page: each tab of the Issue with a rich history, the one that is working, and one in the middle of the chain. */
function issueScreens() {
  const ids = JSON.parse(process.env.E2E_HISTORY ?? '{}') as { rich: string; working: string }
  const chain = JSON.parse(process.env.E2E_CHAIN ?? '{}') as { middle: string }
  const path = (ref: string, tab?: string) => `/issues/${ref.replace('issue_', '')}${tab ? `?tab=${tab}` : ''}`
  return [
    { name: 'issue-overview', path: path(ids.rich) },
    { name: 'issue-activity', path: path(ids.rich, 'activity') },
    { name: 'issue-evidence', path: path(ids.rich, 'evidence') },
    { name: 'issue-checkpoints', path: path(ids.rich, 'checkpoints') },
    { name: 'issue-working', path: path(ids.working) },
    { name: 'issue-chain', path: path(chain.middle) },
  ]
}

const VARIANTS = [
  { name: 'desktop-xl-dark', viewport: { width: 1800, height: 1200 }, colorScheme: 'dark' },
  { name: 'desktop-xl-light', viewport: { width: 1800, height: 1200 }, colorScheme: 'light' },
  { name: 'desktop-dark', viewport: { width: 1280, height: 800 }, colorScheme: 'dark' },
  { name: 'desktop-light', viewport: { width: 1280, height: 800 }, colorScheme: 'light' },
  { name: 'tablet-dark', viewport: { width: 900, height: 1200 }, colorScheme: 'dark' },
  { name: 'tablet-light', viewport: { width: 900, height: 1200 }, colorScheme: 'light' },
  { name: 'phone-dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
  { name: 'phone-light', viewport: { width: 390, height: 844 }, colorScheme: 'light' },
] as const

export type VariantName = (typeof VARIANTS)[number]['name']

/**
 * One tab per screen: a tab walked over every screen keeps what it painted for them, and its renderer grew past 900 MiB,
 * which put the whole suite over its 4 GiB. Closed before the next opens, so its process goes with it.
 */
async function freshPage(context: BrowserContext, last?: Page): Promise<Page> {
  await last?.close()
  const page = await context.newPage()
  await preparePage(page)
  return page
}

/**
 * The screenshots of one viewport and theme. One file per variant (`screenshots-<variant>.e2e.ts`) calls this, so the
 * variants are units the shard planner (`scripts/shard.ts`) can spread over the CI shards.
 */
export function screenshotSuite(variantName: VariantName) {
  const variant = VARIANTS.find((candidate) => candidate.name === variantName)
  if (!variant) throw new Error(`no variant ${variantName}`)
  test.describe(variant.name, () => {
    // No service worker: the walk closes its tab before it opens the next (`freshPage`), and Chromium then cancelled a script
    // the worker served to the new tab, on CI's runners in most runs of all eight files. The app never started: a blank page.
    test.use({ viewport: variant.viewport, colorScheme: variant.colorScheme, serviceWorkers: 'block' })

    test('the screens, the artifact page and the open palette', async ({ context, apiUrl }) => {
      // one walk over every screen: its 23 to 32 s on a CI runner stand at the 30 s budget of a test
      test.slow()
      let page = await freshPage(context)
      const shot = (name: string) =>
        page.screenshot({ path: join(OUT, `${variant.name}-${name}.png`), fullPage: true, animations: 'disabled' })
      for (const { name, path } of [...SCREENS, ...artifactScreens()]) {
        page = await freshPage(context, page)
        await page.goto(path)
        await shellReady(page)
        await networkQuiet(page)
        // the owner is on a comment: its card is open (beside the passage, or from below), its passage painted in focus
        if (name === 'artifact-report') {
          await page.frameLocator('iframe[title="Artifact"]').locator('#factory-number-layer button').first().click()
          // the frame paints the passage in focus once the message has arrived
          const frame = await (await page.locator('iframe[title="Artifact"]').elementHandle())?.contentFrame()
          if (!frame) throw new Error('no frame')
          await expect.poll(() => frame.evaluate("CSS.highlights.has('factory-active')")).toBe(true)
        }
        await shot(name)
        if (name === 'chain') {
          // The graph fills the viewport and the schedule sits under it: a shorter window scrolls inside the Shell, so shoot a tall one too.
          const { width, height } = page.viewportSize() ?? variant.viewport
          await page.setViewportSize({ width, height: width < 600 ? 1800 : 1600 })
          await networkQuiet(page)
          await shot('chain-tall')
          await page.setViewportSize({ width, height })
        }
        if (name === 'project-argo') {
          // The page runs taller than the viewport (Production, Setup and Hygiene sit under the cards): shoot a tall one too.
          const { width, height } = page.viewportSize() ?? variant.viewport
          await page.setViewportSize({ width, height: width < 600 ? 4200 : 2600 })
          await networkQuiet(page)
          await shot('project-argo-tall')
          await page.setViewportSize({ width, height })
        }
        if (name === 'targets' || name === 'targets-30') {
          // The bands run taller than the viewport (Friction and the muted finders sit under the cards): shoot a tall one too.
          const { width, height } = page.viewportSize() ?? variant.viewport
          await page.setViewportSize({ width, height: width < 600 ? 4200 : 2200 })
          await networkQuiet(page)
          await shot(`${name}-tall`)
          await page.setViewportSize({ width, height })
        }
        if (name === 'capacity' || name === 'capacity-7d') {
          // One detail opened: the cost's classes and tenants sit one step under the page's answers. Tall, so the open detail is whole.
          const { width, height } = page.viewportSize() ?? variant.viewport
          await page.getByRole('button', { name: /^Memory by class and tenant/ }).click()
          await page.setViewportSize({ width, height: width < 600 ? 5200 : 2000 })
          await networkQuiet(page)
          await shot(`${name}-detail`)
          await page.setViewportSize({ width, height })
        }
      }
      // Needs you with one item open (the deep link of a page)
      const { items } = await api<{ items: { id: string; kind: string }[] }>(apiUrl, '/v1/needs')
      // a Decision while one waits: a world whose files answered theirs has none left, and any item opens the same way
      const opened = items.find((item) => item.kind === 'decision') ?? items[0]
      if (!opened) throw new Error('nothing waits on the owner')
      page = await freshPage(context, page)
      await page.goto(`/needs-you?item=${opened.id}`)
      await expect(page.getByTestId('need-detail')).toBeVisible()
      await networkQuiet(page)
      await shot('needs-you-open')
      if (variant.viewport.width < 840)
        await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
      await page.keyboard.press('ControlOrMeta+K')
      await expect(page.getByRole('dialog')).toBeVisible()
      await shot('palette')
    })

    test('the artifact page: a Spec with the comment box open on a selection', async ({ page }) => {
      const { shotSpec } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as { shotSpec: string }
      await page.goto(`/artifacts/${shotSpec}`)
      await shellReady(page)
      await networkQuiet(page)
      await page.screenshot({
        path: join(OUT, `${variant.name}-artifact-spec-closed.png`),
        fullPage: true,
        animations: 'disabled',
      })
      // the two details blocks are closed to their summary line, and a click opens one
      const blocks = page.locator('.artifact-prose details')
      await expect(blocks).toHaveCount(2)
      await expect(blocks.first()).not.toHaveJSProperty('open', true)
      await blocks.nth(1).locator('summary').click()
      await expect(blocks.nth(1)).toHaveJSProperty('open', true)
      await page.screenshot({
        path: join(OUT, `${variant.name}-artifact-spec-details.png`),
        fullPage: true,
        animations: 'disabled',
      })
      await blocks.nth(1).locator('summary').click()
      await page.evaluate(`(() => {
        const text = ${JSON.stringify(SPEC_QUOTE)}
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.data.indexOf(text)
          if (at === -1) continue
          const range = document.createRange()
          range.setStart(node, at)
          range.setEnd(node, at + text.length)
          getSelection().removeAllRanges()
          getSelection().addRange(range)
          node.parentElement.scrollIntoView({ block: 'center' })
          return
        }
      })()`)
      const composer = page.getByRole('form', { name: 'Comment on the selection' })
      await expect(composer).toBeVisible()
      await composer.getByRole('textbox', { name: 'Comment' }).fill('Say why not Redis, and what a move would cost.')
      await page.screenshot({
        path: join(OUT, `${variant.name}-artifact-spec.png`),
        fullPage: true,
        animations: 'disabled',
      })
      // the verdict, from the header
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Give your verdict' }).click()
      await expect(page.getByRole('group', { name: 'Verdict' })).toBeVisible()
      // the popover fades in: shoot it once it is whole
      await expect(page.getByRole('dialog', { name: 'Give your verdict' })).toHaveCSS('opacity', '1')
      await page.screenshot({
        path: join(OUT, `${variant.name}-artifact-spec-verdict.png`),
        fullPage: true,
        animations: 'disabled',
      })
      const widths = await page.evaluate<{ scroll: number; client: number }>(
        '({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })',
      )
      expect(widths.scroll).toBeLessThanOrEqual(widths.client)
    })

    test('the Issue page: every tab of the rich Issue, the working one and the chained one', async ({ context }) => {
      let page = await freshPage(context)
      for (const { name, path } of issueScreens()) {
        page = await freshPage(context, page)
        await page.goto(path)
        await shellReady(page)
        await networkQuiet(page)
        await page.screenshot({
          path: join(OUT, `${variant.name}-${name}.png`),
          fullPage: true,
          animations: 'disabled',
        })
      }
    })

    test('the peek: an Issue over the Overview and the Chain, an artifact over Needs you, the panel on each tab', async ({
      page,
    }) => {
      const shotFull = (name: string) =>
        page.screenshot({ path: join(OUT, `${variant.name}-${name}.png`), animations: 'disabled' })
      const ids = JSON.parse(process.env.E2E_HISTORY ?? '{}') as { rich: string }
      const { shotSpec } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as { shotSpec: string }
      const rich = ids.rich.replace('issue_', '')
      const { middle: chained } = JSON.parse(process.env.E2E_CHAIN ?? '{}') as { middle: string }
      const middle = chained.replace('issue_', '')
      const open = async (path: string) => {
        await page.goto(path)
        await shellReady(page)
        await expect(page.getByRole('dialog').and(page.locator('[data-slot="peek"]'))).toBeVisible()
        await expect(
          page.getByRole('dialog').and(page.locator('[data-slot="peek"]')).getByRole('heading').first(),
        ).toBeVisible()
        await networkQuiet(page)
      }
      await open(`/?peek=issues/${rich}`)
      await shotFull('peek-overview-issue')
      await open(`/?peek=issues/${rich}&peekTab=activity`)
      await shotFull('peek-overview-issue-activity')
      await open(`/work?as=chain&peek=issues/${middle}&peekTab=checkpoints`)
      await shotFull('peek-chain-issue')
      await open(`/needs-you?peek=artifacts/${shotSpec}`)
      await shotFull('peek-needs-artifact')
      // the comments on the whole stand on top of the document
      await page.getByRole('complementary', { name: 'Comments' }).scrollIntoViewIfNeeded()
      await shotFull('peek-needs-artifact-comments')
    })

    test('the header, its status menu, the filters of a page and the palette with a query', async ({
      page,
      apiUrl,
    }) => {
      const shot = (name: string) =>
        page.screenshot({ path: join(OUT, `${variant.name}-${name}.png`), animations: 'disabled' })
      const { issues } = await api<{ issues: { id: number; title: string }[] }>(apiUrl, '/v1/issues?state=all&limit=50')
      const word = issues[0]?.title.split(/\s+/).find((w) => w.length > 3) ?? 'a'
      await page.goto('/')
      await shellReady(page)
      await networkQuiet(page)
      await shot('header')

      // the header's status is always drawn: the menu of one whose change stream is down says Polling
      await page.route('**/v1/stream*', (route) => route.abort())
      await page.reload()
      const status = page.getByTestId('live-status')
      await expect(status).toHaveAccessibleName(/^Polling/)
      await status.click()
      const read = page.getByRole('menuitem', { name: 'Read again' })
      await expect(read).toBeVisible()
      await shot('header-connection')
      await page.keyboard.press('Escape')
      await expect(read).toBeHidden()
      await page.unrouteAll({ behavior: 'ignoreErrors' })

      // the filters: two pills in the bar from the regular container up, one button below it
      await page.goto('/needs-you')
      await networkQuiet(page)
      const folded = page.getByRole('button', { name: /^Filters?\b/ })
      const pill = page.locator('[data-slot="page-bar-controls"] button').first()
      await ((await folded.count()) > 0 ? folded.first() : pill).click()
      await expect(page.getByRole('dialog').or(page.getByRole('listbox')).first()).toBeVisible()
      await shot('header-filters')
      await page.keyboard.press('Escape')

      await page.keyboard.press('ControlOrMeta+K')
      // the palette draws a tick after the key: its own field, never a select of the page behind it
      await page.locator('[data-slot="command-palette"]').getByRole('combobox').fill(word)
      await expect(page.getByRole('option').first()).toBeVisible()
      await shot('palette-query')
    })
  })

  /** The Overview with the rail as the window class draws it, and collapsed at the primary viewport. */
  test(`sidebar ${variant.name}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: variant.viewport, colorScheme: variant.colorScheme })
    const page = await context.newPage()
    watchNetwork(page)
    const shot = (name: string) =>
      page.screenshot({ path: join(OUT, `${variant.name}-${name}.png`), animations: 'disabled' })
    await page.goto('/')
    await networkQuiet(page)
    await shot('sidebar-overview')
    if (variant.name.startsWith('desktop-xl')) {
      await page.getByRole('button', { name: 'Collapse sidebar' }).click()
      await shot('sidebar-overview-collapsed')
    }
    await context.close()
  })
}
