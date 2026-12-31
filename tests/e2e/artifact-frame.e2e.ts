import type { Frame, Page } from '@playwright/test'
import { frameOf } from './artifact-frame-of.ts'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'
import type { SeededArtifacts } from './seed-artifacts.ts'

const seeded = (): SeededArtifacts => JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts

const DARK_PAGE = 'rgb(39, 39, 42)'

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.keyboard.press('ControlOrMeta+K')
  await page.getByRole('dialog').getByRole('combobox').fill(`theme: ${theme}`)
  await page.keyboard.press('Enter')
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
}

// The e2e project has no DOM types: what runs in the frame is a string.
const css = (frame: Frame, selector: string, property: string) =>
  frame.evaluate<string>(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).${property}`)
// lightbox.js marks each picture as its last step, after it has registered its click and key listeners: the mark is the signal that
// the script listens, so a click before it cannot land unheard (a wait for the picture's width proves only the layout).
const listening = (frame: Frame) => expect(frame.locator('#shot[data-factory-zoomable]')).toBeAttached()
const left = (frame: Frame, selector: string) =>
  frame.evaluate<number>(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().left`)
const width = (frame: Frame, selector: string) =>
  frame.evaluate<number>(`document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().width ?? -1`)
interface Box {
  left: number
  width: number
}
// The frame narrows once its headings bring up the Contents column, at any moment after the first layout: positions that are
// compared are read in one evaluate, and polled because a read can also fall before the loader has laid the new width out.
const boxes = (frame: Frame, selectors: string[]) =>
  frame.evaluate<{ pane: number; at: Box[] }>(`({
    pane: document.documentElement.clientWidth,
    at: ${JSON.stringify(selectors)}.map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, width: r.width } }),
  })`)
const theme = (frame: Frame) => frame.evaluate<string>('document.documentElement.dataset.theme')

// A wide window: at 1800 the three panes leave the document about 840 px, which the text column nearly fills, so there is no room for a
// wider track there (the lightbox is what shows a picture large at that size).
test.describe('an HTML artifact in a wide frame', () => {
  test.use({ viewport: { width: 2800, height: 1200 }, colorScheme: 'light' })

  test('follows the Console theme, not the system one, and re-themes without a reload', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('console-theme', 'dark'))
    await page.goto(`/artifacts/${seeded().frameMedia}`)
    const frame = await frameOf(page)
    // the system is light and the artifact names no scheme: the Console's dark theme still reaches it
    await expect.poll(() => css(frame, 'body', 'backgroundColor')).toBe(DARK_PAGE)
    expect(await theme(frame)).toBe('dark')
    // its own light grey callout is swapped for a dark surface, its dark text lifted
    expect(await css(frame, '#note', 'backgroundColor')).not.toBe('rgb(246, 248, 250)')
    expect(await css(frame, '#first-p', 'color')).toBe('rgb(229, 229, 233)')

    await setTheme(page, 'light')
    await expect.poll(() => theme(frame)).toBe('light')
    expect(await css(frame, 'body', 'backgroundColor')).not.toBe(DARK_PAGE)
    expect(await css(frame, '#note', 'backgroundColor')).toBe('rgb(246, 248, 250)')
    await setTheme(page, 'dark')
    await expect.poll(() => css(frame, 'body', 'backgroundColor')).toBe(DARK_PAGE)
  })

  test('a heading and the paragraph below it share one left edge, wherever they sit', async ({ page }) => {
    await page.goto(`/artifacts/${seeded().frameMedia}`)
    const frame = await frameOf(page)
    await expect.poll(() => width(frame, '#first-p')).toBeGreaterThan(300)
    // the h1 sits in a header, outside the wrapper that holds the rest
    const edges = ['#first-p', '#first', '#second', '#second-p', 'h1']
    await expect.poll(async () => new Set((await boxes(frame, edges)).at.map((box) => box.left)).size).toBe(1)
  })

  test('a screenshot and an SVG figure use the pane; an icon stays inline; data-measure keeps one in the column', async ({
    page,
  }) => {
    await page.goto(`/artifacts/${seeded().frameMedia}`)
    const frame = await frameOf(page)
    await expect.poll(() => width(frame, '#shot')).toBeGreaterThan(900)
    await expect
      .poll(async () => {
        const { pane, at } = await boxes(frame, ['#first-p', '#shot', '#figure', '#icon', '#kept'])
        const [text, shot, figure, icon, kept] = at as [Box, Box, Box, Box, Box]
        return {
          shotCapped: shot.width <= 1600,
          shotInPane: shot.width <= pane,
          figureWider: figure.width > text.width,
          shotCentred: Math.abs(shot.left + shot.width / 2 - pane / 2) < 2,
          iconWidth: icon.width,
          keptInColumn: kept.width <= text.width + 1,
          keptOffset: kept.left - text.left,
        }
      })
      .toEqual({
        shotCapped: true,
        shotInPane: true,
        figureWider: true,
        shotCentred: true,
        iconWidth: 24,
        keptInColumn: true,
        keptOffset: 0,
      })
  })

  test('a click opens the lightbox: arrows step through the pictures, Esc closes it and focus returns', async ({
    page,
  }) => {
    await page.goto(`/artifacts/${seeded().frameMedia}`)
    const frame = await frameOf(page)
    await expect.poll(() => width(frame, '#shot')).toBeGreaterThan(900)
    await listening(frame)
    const box = frame.locator('#shot')
    await box.scrollIntoViewIfNeeded()
    await box.click()
    const dialog = frame.locator('dialog.factory-lightbox')
    await expect(dialog).toBeVisible()
    // the screenshot, the figure and the kept picture; the icon is not one
    await expect(dialog.locator('.factory-lightbox-count')).toHaveText('1 / 3')
    await page.keyboard.press('ArrowRight')
    await expect(dialog.locator('.factory-lightbox-count')).toHaveText('2 / 3')
    await expect(dialog.locator('.factory-lightbox-caption')).toHaveText('The diagram caption')
    await dialog.getByRole('button', { name: 'Next picture' }).click()
    await expect(dialog.locator('.factory-lightbox-count')).toHaveText('3 / 3')
    await expect(dialog.getByRole('button', { name: 'Next picture' })).toBeDisabled()
    await page.keyboard.press('ArrowLeft')
    await expect(dialog.locator('.factory-lightbox-count')).toHaveText('2 / 3')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect.poll(() => frame.evaluate<string>('document.activeElement?.id')).toBe('figure')
    // a click beside the picture closes it too
    await frame.locator('#shot').click()
    await expect(dialog).toBeVisible()
    await dialog.locator('.factory-lightbox-stage').click({ position: { x: 10, y: 300 } })
    await expect(dialog).toBeHidden()
  })

  test('selecting text never opens the lightbox', async ({ page }) => {
    await page.goto(`/artifacts/${seeded().frameMedia}`)
    const frame = await frameOf(page)
    await expect.poll(() => width(frame, '#shot')).toBeGreaterThan(900)
    await listening(frame)
    // a click that arrives while text is selected is the end of a selection, not a request for the picture
    await frame.evaluate(
      `(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('#first-p')); getSelection().removeAllRanges(); getSelection().addRange(r) })()`,
    )
    const click = `document.querySelector('#shot').dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))`
    await frame.evaluate(click)
    await expect(frame.locator('dialog.factory-lightbox')).toHaveCount(0)
    // with the selection gone the same click opens it
    await frame.evaluate('getSelection().removeAllRanges()')
    await frame.evaluate(click)
    await expect(frame.locator('dialog.factory-lightbox')).toBeVisible()
  })
})

// A report whose wide things sit in wrappers of its own (a scroll box around every table is the usual shape).
const frameWidth = (frame: Frame) => frame.evaluate<number>('document.documentElement.clientWidth')
/** The elements around and including the selector that scroll sideways, by class or id. */
const scrollers = (frame: Frame, selector: string) =>
  frame.evaluate<string[]>(`(() => {
    const found = []
    for (let n = document.querySelector(${JSON.stringify(selector)}); n && n !== document.body; n = n.parentElement)
      if (getComputedStyle(n).overflowX !== 'visible' && n.scrollWidth > n.clientWidth + 1) found.push(n.className || n.id)
    return found
  })()`)
const centreOf = async (frame: Frame, selector: string) =>
  (await left(frame, selector)) + (await width(frame, selector)) / 2

test.describe('wide content in a report that wraps it, in a wide frame', () => {
  test.use({ viewport: { width: 2800, height: 1200 }, colorScheme: 'light' })

  test('a data-wide table, a chart and a figure leave their wrappers; plain and data-measure ones stay', async ({
    page,
  }) => {
    await page.goto(`/artifacts/${seeded().frameWide}`)
    const frame = await frameOf(page)
    await expect.poll(() => width(frame, '#wide')).toBeGreaterThan(900)
    const column = await width(frame, '#text')
    const pane = await frameWidth(frame)
    // the table is its natural width, centred on the pane, and nothing around it scrolls
    expect(await width(frame, '#wide')).toBeLessThan(pane - 60)
    expect(Math.abs((await centreOf(frame, '#wide')) - pane / 2)).toBeLessThan(2)
    expect(await scrollers(frame, '#wide')).toEqual([])
    expect(await css(frame, '#wide-wrap', 'overflowX')).toBe('visible')
    for (const kept of ['#plain-wrap', '#measured-wrap']) {
      expect(await css(frame, kept, 'overflowX')).toBe('auto')
      expect(await width(frame, `${kept} .factory-table`)).toBeLessThanOrEqual(column + 1)
    }
    // a chart two wrappers deep, and a data-wide figure in a scroll box
    expect(await width(frame, '#chart-img')).toBe(1100)
    expect(Math.abs((await centreOf(frame, '#chart-img')) - pane / 2)).toBeLessThan(2)
    expect(await width(frame, '#chart')).toBeGreaterThan(column)
    expect(await css(frame, '#figure-wrap', 'overflowX')).toBe('visible')
    expect(await width(frame, '#chart')).toBeGreaterThan(pane - 100)
    // on a data-wide figure a picture with a width of its own keeps it, centred in the track
    expect(await width(frame, '#sized-picture')).toBe(300)
    expect(Math.abs((await centreOf(frame, '#sized-picture')) - pane / 2)).toBeLessThan(2)
    // a box that scrolls down and a card in a grid keep what they hold
    expect(await width(frame, '#boxed-img')).toBeLessThanOrEqual(column + 1)
    expect(await css(frame, '#scroll-box', 'overflowX')).toBe('auto')
    // a box the picture would only outgrow on the track keeps it too
    expect(await css(frame, '#grows-box', 'overflowX')).toBe('auto')
    expect(await width(frame, '#grows-img')).toBeLessThanOrEqual(column + 1)
    const bottom = (selector: string, edge: string) =>
      frame.evaluate<number>(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().${edge}`)
    expect(await bottom('#after-grows', 'top')).toBeGreaterThanOrEqual(await bottom('#grows-img', 'bottom'))
    expect(await width(frame, '#card-img')).toBeLessThanOrEqual(column / 2 + 1)
  })

  test('a data-wide block takes the pane, up to its own max-width; a grid without it stays in the column', async ({
    page,
  }) => {
    await page.goto(`/artifacts/${seeded().frameWide}`)
    const frame = await frameOf(page)
    await expect.poll(() => width(frame, '#wide')).toBeGreaterThan(900)
    const column = await width(frame, '#text')
    const pane = await frameWidth(frame)
    expect(await width(frame, '#two')).toBeGreaterThan(pane - 100)
    expect(await css(frame, '#two', 'display')).toBe('grid')
    // a picture inside a data-wide figure's layout does not size the figure
    expect(await width(frame, '#grid-figure')).toBeGreaterThan(pane - 100)
    expect(await width(frame, '#two-a')).toBeGreaterThan(pane / 2 - 60)
    expect(await width(frame, '#capped')).toBe(900)
    expect(Math.abs((await centreOf(frame, '#capped')) - pane / 2)).toBeLessThan(2)
    expect(await width(frame, '#narrow-grid')).toBeLessThanOrEqual(column + 1)
  })

  test('a table wider than a narrower pane scrolls in one wrapper, and the wrappers get their styles back', async ({
    page,
  }) => {
    await page.goto(`/artifacts/${seeded().frameWide}`)
    const frame = await frameOf(page)
    await expect.poll(() => width(frame, '#wide')).toBeGreaterThan(900)
    expect(await scrollers(frame, '#huge')).toEqual(['factory-table factory-wide'])
    // a pane no wider than the text column: nothing is on the track
    await page.setViewportSize({ width: 1100, height: 900 })
    await expect.poll(() => css(frame, '#wide-wrap', 'overflowX')).toBe('auto')
    expect(await scrollers(frame, '#huge')).toEqual(['factory-table factory-wide'])
  })
})

test('an HTML document paints what is new in its frame, with the old words at the step', async ({ page, apiUrl }) => {
  const page1 = (limit: string) =>
    `<h1>Limits</h1><p id="limit">The limit is ${limit} entries.</p><p>${'Every other word of this page stays as it was. '.repeat(6)}</p>`
  const { artifact } = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'ember',
    title: 'Limits, as a page',
    content: page1('200'),
    contentFormat: 'html',
  })
  await page.goto(`/artifacts/${artifact.id}`)
  await expect
    .poll(
      async () =>
        (await api<{ artifact: { openedAt: string | null } }>(apiUrl, `/v1/artifacts/${artifact.id}`)).artifact
          .openedAt,
    )
    .not.toBeNull()
  await api(apiUrl, `/v1/artifacts/${artifact.id}/revisions`, { content: page1('300') })
  await page.goto(`/artifacts/${artifact.id}`)
  const steps = page.getByRole('navigation', { name: 'Changes' })
  await expect(steps).toContainText('1 of 1 change')
  const frame = await frameOf(page)
  const painted = (name: string) =>
    frame.evaluate<string[]>(`[...(CSS.highlights.get('${name}') ?? [])].map((range) => range.toString())`)
  // at rest the first change is the current one, before any step
  await expect.poll(() => painted('factory-change-current')).toEqual(['The limit is 300 entries.'])
  await steps.getByRole('button', { name: 'Next change' }).click()
  await expect.poll(() => painted('factory-change-current')).toEqual(['The limit is 300 entries.'])
  await expect(page.locator('[data-shot="change-before"]')).toContainText('Before: The limit is 200 entries.')
  await page.keyboard.press('n')
  await expect(steps).toContainText('1 of 1 change')
})
