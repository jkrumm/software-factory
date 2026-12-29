import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'

const settled = async (page: Page) => {
  await expect(page.getByRole('heading', { name: 'Agents', level: 2 })).toBeVisible()
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  await networkQuiet(page)
}

test('the Agents section names the Queue Manager and the hygiene loop, and the page logs no error', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/results/fast?open=wasted')
  await settled(page)
  await expect(page.getByRole('heading', { name: 'Agents', level: 2 })).toBeVisible()
  // an agent that filed nothing is named in the line under the table, so each is on the card either way
  const card = page.getByTestId('factory-agents')
  await expect(card).toBeVisible()
  await expect(card).toContainText('Queue Manager')
  await expect(card).toContainText('hygiene')
  expect(errors).toEqual([])
})

const OUT = join(import.meta.dir, 'out', 'screenshots')

const agent = (name: string, kind: 'loop' | 'member', figures: Record<string, unknown> = {}) => ({
  agent: name,
  kind,
  filed: 0,
  open: 0,
  shipped: 0,
  dropped: 0,
  noise: 0,
  share: null,
  ownerActs: 0,
  dollars: null,
  ...figures,
})

/** A busy member, a noisy loop with no price, a loop with nothing closed and agents that filed nothing. */
const busy = {
  from: '2026-12-06T00:00:00.000Z',
  to: '2026-12-20T00:00:00.000Z',
  days: 14,
  agents: [
    agent('queue-manager', 'member', {
      filed: 24,
      open: 2,
      shipped: 17,
      dropped: 5,
      noise: 3,
      share: 3 / 22,
      ownerActs: 4,
      dollars: 112.4,
    }),
    agent('friction', 'loop', { filed: 9, open: 0, shipped: 3, dropped: 6, noise: 6, share: 2 / 3, ownerActs: 2 }),
    agent('hygiene', 'loop', { filed: 3, open: 3 }),
    agent('retro', 'loop'),
    agent('basalt-maintainer', 'member'),
  ],
}

for (const viewport of [
  { width: 1800, height: 1200 },
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test(`the Agents table fits inside its card at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.route('**/v1/agents*', (route) => route.fulfill({ json: busy }))
    await page.setViewportSize(viewport)
    await page.goto('/results/fast?open=wasted')
    await settled(page)
    const card = page.getByTestId('factory-agents')
    await expect(card.getByTestId('factory-agent')).toHaveCount(3)
    await expect(card).toContainText('Filed nothing: retro, Basalt Maintainer')
    await expect(page.getByRole('heading', { name: 'Agents', level: 2 })).toBeVisible()
    expect(await page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1')).toBe(false)
    // a phone scrolls the table inside its card, so there the card is what must fit; wider, the table itself
    const overhang = await card.evaluate((el, narrow) => {
      const box = el.getBoundingClientRect()
      if (narrow) return box.right > window.innerWidth + 1
      return [...el.querySelectorAll('table')].some((child) => child.getBoundingClientRect().right > box.right + 1)
    }, viewport.width < 600)
    expect(overhang).toBe(false)
    await card.screenshot({ path: join(OUT, `factory-agents-${viewport.width}.png`), animations: 'disabled' })
    if (viewport.width < 1800) return
    // each head and cell that says what it counts on hover is shot with its tooltip open
    const hovered = [
      ['head-still-open', card.getByText('Still open', { exact: true }), 'not yet closed'],
      ['head-noise', card.getByText('Noise', { exact: true }), 'flat or worse'],
      ['head-owner-acts', card.getByText('Owner acts', { exact: true }), "owner's notes"],
      ['cell-noise', card.getByText('3 of 22'), '% of what it filed'],
      ['cell-cost', card.getByText('–').last(), 'could not be read'],
    ] as const
    for (const [name, target, words] of hovered) {
      await target.hover()
      await expect(page.getByRole('tooltip').filter({ hasText: words })).toBeVisible()
      const box = await card.boundingBox()
      await page.screenshot({
        path: join(OUT, `factory-agents-1800-tooltip-${name}.png`),
        animations: 'disabled',
        ...(box ? { clip: { ...box, y: box.y - 80, height: box.height + 80 } } : {}),
      })
    }
  })
}
