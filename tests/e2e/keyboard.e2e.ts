import type { Page } from '@playwright/test'
import { SCREENS as NAV } from '../../apps/console/src/lib/screens.ts'
import { KEYNAV_SELECTOR } from '../../apps/console/src/lib/shortcuts.ts'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'
import { unfoldBefore } from './shell-support.ts'

/**
 * The Console by keyboard (Issue 1805): the Overview at home, the navigation in the owner's order, the purpose of each
 * screen, the shortcut list and every key. The places and their `g` letters are read from `screens.ts`, the list the
 * Console builds its navigation and its commands from.
 */

const main = (page: Page) => page.getByRole('navigation', { name: 'Primary' })
// the Factory card above the places and the chats under them link too: neither is a place
const places = (page: Page) =>
  main(page).locator('a:not([data-slot="shell-rail-block-link"]):not([data-slot="shell-rail-block"] a)')
/** The screens the rail draws: the chats stand there themselves, so Chats has no row. */
const RAIL = NAV.filter((item) => item.nav && item.to !== '/chats')
const overlay = (page: Page) => page.getByRole('dialog', { name: 'Keyboard shortcuts' })
const palette = (page: Page) => page.getByRole('dialog').filter({ has: page.getByRole('combobox') })
const peekPanel = (page: Page) => page.getByRole('dialog').and(page.locator('[data-peek-panel]'))
const keynav = (page: Page) => page.locator(KEYNAV_SELECTOR)

/** The seeded facts the palette searches for: a project, and an Issue that is in the list. */
async function world(apiUrl: string) {
  const { issues } = await api<{ issues: { id: number; title: string }[] }>(apiUrl, '/v1/issues?state=all&limit=500')
  const flow = await api<{ perProject: { repo: string }[] }>(apiUrl, '/v1/flow')
  const issue = issues[0]
  const project = flow.perProject[0]?.repo
  if (!issue || !project) throw new Error('the seed has no Issue or no project to search for')
  return { issue, project }
}

/** Presses a key as it is named here (`G O`, `Mod+K`, `?`). */
function keys(page: Page) {
  return async (shortcut: string) => {
    for (const step of shortcut.split(' ')) {
      await page.keyboard.press(step === 'Mod+K' ? 'ControlOrMeta+K' : step.length === 1 ? step.toLowerCase() : step)
    }
  }
}

test('the Pulse: Activity over Building, left of what needs him', async ({ page }) => {
  await page.goto('/pulse')
  const box = async (id: string) => {
    await expect(page.getByTestId(id)).toBeVisible()
    return (await page.getByTestId(id).boundingBox()) ?? { x: -1, y: -1 }
  }
  expect((await box('pulse-activity')).y).toBeLessThan((await box('pulse-building')).y)
  expect((await box('pulse-building')).x).toBeLessThan((await box('pulse-waits')).x)
  // the old address keeps its search
  await page.goto('/flow?state=checking')
  await expect(page).toHaveURL(/\/work\?.*reason=watching/)
})

test('the rail lists the six places in the order of screens.ts', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('overview-counts')).toBeVisible()
  await unfoldBefore(page)
  const hrefs = await places(page).evaluateAll((els) => els.map((el) => el.getAttribute('href')))
  expect(hrefs).toEqual(RAIL.map((item) => item.to))
  for (const item of RAIL) {
    await expect(places(page).filter({ hasText: item.label })).toHaveAttribute('href', item.to)
  }
})

test('no screen carries a question line under its title', async ({ page }) => {
  for (const item of NAV) {
    await page.goto(item.to)
    await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
    await expect(page.getByTestId('page-purpose')).toHaveCount(0)
  }
})

test("? opens the shortcut list, with the Console's keys in it", async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('overview-counts')).toBeVisible()
  await page.keyboard.press('?')
  await expect(overlay(page)).toBeVisible()
  // each place has its g chord, beside basalt's own Mod+digit row for it
  for (const item of NAV) {
    const chord = new RegExp(`^Go to ${item.label}\\s*g.*${item.key}$`, 'i')
    await expect(overlay(page).getByRole('listitem').filter({ hasText: chord })).toHaveCount(1)
  }
  await expect(overlay(page).getByText('Focus search or filter')).toBeVisible()
  await expect(overlay(page).getByText('Command palette')).toBeVisible()
  // the list has the keys: J steps no row behind it
  await page.keyboard.press('j')
  await expect(page.locator('main :focus')).toHaveCount(0)
  // and gives them back once it is closed
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toBeHidden()
  await page.keyboard.press('j')
  await expect(keynav(page).nth(0)).toBeFocused()
})

test('every key does what it says', async ({ page, apiUrl }) => {
  const press = keys(page)

  // G then a letter: each screen of the navigation
  await page.goto('/needs-you')
  await expect(page.locator('[data-slot="page-bar-controls"] button').first()).toBeVisible()
  await unfoldBefore(page)
  for (const item of [...NAV].reverse()) {
    await press(`G ${item.key}`)
    await expect(page).toHaveURL(item.to === '/' ? /\/$/ : new RegExp(`${item.to}$`))
    // a screen with no rail row is named by its page alone
    if (!item.nav || item.to === '/chats')
      await expect(page.getByRole('heading', { level: 1, name: item.label })).toBeVisible()
    else
      await expect(main(page).getByRole('link', { name: new RegExp(`^${item.label}`) })).toHaveAttribute(
        'aria-current',
        'page',
      )
  }

  // Mod+K opens the palette, ? opens and closes the overlay, Escape closes the palette
  await page.goto('/')
  await expect(page.getByTestId('overview-counts')).toBeVisible()
  await press('Mod+K')
  await expect(palette(page)).toBeVisible()
  await press('Escape')
  await expect(palette(page)).toBeHidden()
  await press('?')
  await expect(overlay(page)).toBeVisible()
  await press('?')
  await expect(overlay(page)).toBeHidden()

  // / focuses the page's first filter in its bar; on a screen with none it opens the palette
  await page.goto('/needs-you')
  await expect(page.locator('[data-slot="page-bar-controls"] button').first()).toBeVisible()
  await press('/')
  await expect(page.locator('[data-slot="page-bar-controls"]').locator(':focus')).toHaveCount(1)
  await page.goto('/pulse')
  await expect(page.getByTestId('pulse-runway')).toBeVisible()
  await press('/')
  await expect(palette(page)).toBeVisible()
  await press('Escape')
  await expect(palette(page)).toBeHidden()

  // [ and ] step the days of the Figures page's targets
  await page.goto('/factory?days=30')
  await expect(page.locator('[data-slot="section-controls"]').first()).toBeVisible()
  await press(']')
  await expect(page).toHaveURL(/days=90d$/)
  await press('[')
  await press('[')
  // the week is the default, so it leaves the address
  await expect(page).not.toHaveURL(/days=/)

  // J and K step through the rows marked data-keynav, a table's and a flat list's
  await page.goto('/')
  await expect(page.getByTestId('overview-counts')).toBeVisible()
  // the count alone does not show the rows are final: a card still loading would add or re-key rows after J
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  await expect.poll(() => keynav(page).count()).toBeGreaterThanOrEqual(2)
  await press('J')
  await expect(keynav(page).nth(0)).toBeFocused()
  await press('J')
  await expect(keynav(page).nth(1)).toBeFocused()
  await press('K')
  await expect(keynav(page).nth(0)).toBeFocused()

  // Enter opens the focused Issue in the peek; Escape closes it; the full page, then Escape goes back
  const { project } = await world(apiUrl)
  await page.goto('/work?state=running,waiting')
  const rows = page.locator('main [data-activatable][tabindex]')
  await expect(rows.first()).toBeVisible()
  const rowLink = rows.first()
  for (
    let i = 0, n = await keynav(page).count();
    i < n && (await rowLink.evaluate((el) => el !== el.ownerDocument.activeElement));
    i++
  ) {
    await press('J')
  }
  await expect(rowLink).toBeFocused()
  await press('Enter')
  await expect(peekPanel(page)).toBeVisible()
  await press('Escape')
  await expect(peekPanel(page)).toBeHidden()
  await rowLink.click()
  await peekPanel(page).getByRole('link', { name: 'Open full page' }).click()
  await expect(page).toHaveURL(/\/issues\/\d+$/)
  await press('Escape')
  await expect(page).not.toHaveURL(/\/issues\//)
  expect(project).toBeTruthy()
})

test.describe('the palette finds', () => {
  const open = async (page: Page, query: string) => {
    await page.goto('/')
    await expect(page.getByTestId('overview-counts')).toBeVisible()
    await page.keyboard.press('ControlOrMeta+K')
    await expect(palette(page)).toBeVisible()
    await palette(page).getByRole('combobox').fill(query)
  }

  test('a product by its name, and Enter opens its page', async ({ page, apiUrl }) => {
    const { project } = await world(apiUrl)
    await open(page, project)
    await expect(palette(page).getByRole('option').filter({ hasText: project }).first()).toBeVisible()
    await expect(palette(page).getByText('Products', { exact: true })).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/products/${project}$`))
  })

  test('an Issue by #number, and Enter opens its page', async ({ page, apiUrl }) => {
    const { issue } = await world(apiUrl)
    await open(page, `#${issue.id}`)
    await expect(palette(page).getByRole('option').first()).toContainText(`#${issue.id}`)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/issues/${issue.id}$`))
  })

  test('a number of no change as "Open change #n"', async ({ page }) => {
    await open(page, '987654')
    await expect(palette(page).getByRole('option').first()).toContainText('Open change #987654')
  })
})
