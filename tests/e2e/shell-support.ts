import type { Locator, Page } from '@playwright/test'
import { expect } from './fixtures.ts'
import { keepPageLog } from './page-log.ts'

/** The words of the header's status: "Live 09:42", "Polling 09:42", "12:54, 6 min old", "Offline since 12:58". */
export const chip = (page: Page) => page.getByTestId('live-words')

/** The stream is live, as the header says it. */
export const expectLive = (page: Page, timeout?: number) =>
  expect(chip(page)).toHaveText(/^Live\b/, timeout === undefined ? {} : { timeout })

/** The shell is on screen and its stream is live. */
export async function shellReady(page: Page): Promise<void> {
  try {
    await expect(nav(page)).toBeVisible()
    await expectLive(page)
  } catch (error) {
    // the failure of the wait is what the test reports, whether or not the page can still be read
    await keepPageLog(page).catch((lost: unknown) => console.warn(`no page log: ${String(lost)}`))
    throw error
  }
}

/** The count on the rail's Yours row, only while something waits (the phone has it on its section bar). */
export const badge = (page: Page) =>
  nav(page)
    .getByRole('link', { name: /^Yours/ })
    .locator('[data-slot="count-badge"], [data-badge="count-text"] > span:first-child')

/** The rail on the desk, or the section bar on the phone. */
export const nav = (page: Page) => page.getByRole('navigation', { name: 'Primary' })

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
