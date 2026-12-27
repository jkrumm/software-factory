import type { Locator, Page } from '@playwright/test'
import { expect } from './fixtures.ts'

/** The header's connection indicator: its screen-reader word. */
export const chip = (page: Page) =>
  page.locator('[data-slot="connection-indicator"]').getByRole('status').filter({ hasText: /./ })

/** The stream is live: the header draws its connection only when it is not. */
export const expectLive = (page: Page, timeout?: number) =>
  expect(chip(page)).toHaveCount(0, timeout === undefined ? {} : { timeout })

/** The shell is on screen and its stream is live (the header draws a connection only when it is not). */
export async function shellReady(page: Page): Promise<void> {
  await expect(nav(page)).toBeVisible()
  await expectLive(page)
}

/** The count in the header's "needs you" link (the desk, and only while something waits; the phone has it on its section bar). */
export const badge = (page: Page) => page.getByTestId('header-yours').locator('span')

/** The rail on the desk, or the section bar on the phone. */
export const nav = (page: Page) => page.getByRole('navigation', { name: 'Primary' })

/** Work, Pulse and Figures stand folded under "Before" until the reader unfolds it. */
export async function unfoldBefore(page: Page): Promise<void> {
  const fold = nav(page).getByRole('button', { name: 'Before' })
  // the rail of icons (under 1200) draws every page and has no fold
  if ((await fold.count()) > 0 && (await fold.getAttribute('aria-expanded')) === 'false') await fold.click()
}

const FOLDED = /^Filters?\b/

/** Opens the control named `label` in the page bar: its own pill from the regular width up, else the Filters sheet. */
export async function openFilter(page: Page, label: string): Promise<Locator> {
  const bar = page.locator('[data-slot="page-bar-controls"]')
  await expect(bar.getByRole('button').first()).toBeVisible()
  const pill = bar.getByRole('button', { name: new RegExp(`^${label}\\b`) })
  if ((await pill.count()) > 0) await pill.first().click()
  else await bar.getByRole('button', { name: FOLDED }).first().click()
  const popup = page.getByRole('dialog')
  await expect(popup).toBeVisible()
  return popup
}

/** Picks `option` in the filter `label` (a row of buttons or a select) and closes the popup. */
export async function pickFilter(page: Page, label: string, option: RegExp | string): Promise<void> {
  const popup = await openFilter(page, label)
  const exact = typeof option === 'string'
  const segments = popup.getByRole('group', { name: label })
  if ((await segments.count()) > 0) await segments.getByRole('button', { name: option, exact }).click()
  else {
    await popup.getByRole('combobox', { name: label }).click()
    await page.getByRole('option', { name: option, exact }).click()
  }
  await page.keyboard.press('Escape')
  await expect(popup).toBeHidden()
}
