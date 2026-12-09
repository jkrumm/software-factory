import type { Locator, Page } from '@playwright/test'
import { LANGUAGE } from '../../apps/console/src/lib/language.gen.ts'
import { expect } from './fixtures.ts'

type Word = keyof typeof LANGUAGE

/** The InfoHint button of a domain word: its name is `What <Word> means`, the word capitalised as the popover titles it. */
export const hintOf = (scope: Locator, word: Word): Locator =>
  scope.getByRole('button', { name: `What ${word.charAt(0).toUpperCase()}${word.slice(1)} means`, exact: true })

/** The ⓘ named `What <label> means` opens, holds `text` and closes: a card's or a section's own, not a domain word's. */
export async function expectAbout(page: Page, label: string, text: string): Promise<void> {
  await page.getByRole('button', { name: `What ${label} means`, exact: true }).click()
  await expect(page.getByRole('group', { name: `What ${label} means`, exact: true })).toContainText(text)
  await page.keyboard.press('Escape')
}

/**
 * One hint is in `scope`, and opening it shows the generated definition, never a retyped one. A card's own ⓘ is
 * basalt-ui's: its name is the card's `title`, not the word, and it opens a named group instead of a dialog.
 */
export async function expectHint(scope: Locator, word: Word, title?: string): Promise<void> {
  const hint =
    title === undefined ? hintOf(scope, word) : scope.getByRole('button', { name: `What ${title} means`, exact: true })
  await expect(hint, word).toHaveCount(1)
  await hint.scrollIntoViewIfNeeded()
  await hint.click()
  const named = title ?? `${word.charAt(0).toUpperCase()}${word.slice(1)}`
  const popup = scope
    .page()
    .getByRole('dialog')
    .or(scope.page().getByRole('group', { name: `What ${named} means`, exact: true }))
  await expect(popup.filter({ hasText: LANGUAGE[word] }), word).toBeVisible()
  await scope.page().keyboard.press('Escape')
  await expect(popup).toHaveCount(0)
}
