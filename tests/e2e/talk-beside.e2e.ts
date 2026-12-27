import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { ROOMS } from '../../apps/console/src/lib/rooms.ts'
import { expect, test } from './fixtures.ts'
import { makeChat, type SeededChat } from './seed-thread.ts'
import { TOUCH } from './touch.ts'

/** A room of the factory beside a chat (`docs/design/room-beside.md`), against the real server. */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block' })

async function chatOf(title: string): Promise<number> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await makeChat(sql, title, new Date())
  } finally {
    await sql.end()
  }
}

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' })
const room = (page: Page) => page.getByTestId('talk-room')
const tabs = (page: Page) => page.getByRole('tab')
const putBeside = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Put a room beside' }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}
/** Nothing of the room is wider than its half. */
const spills = (page: Page) =>
  room(page)
    .getByTestId('talk-side')
    .evaluate((side) => {
      const view = side.querySelector('[data-part]')?.closest<HTMLElement>('[data-testid="talk-side"]') ?? side
      const edge = view.getBoundingClientRect().right + 1
      return [...view.querySelectorAll('[data-part]')].filter((part) => part.getBoundingClientRect().right > edge)
        .length
    })

test.describe('a room beside a chat', () => {
  test.use({ viewport: { width: 1800, height: 1200 } })

  test('each room of the list stands at the right of the talk, one at a time, and the draft stays', async ({
    page,
  }) => {
    // one pass over every room of the list, which grows
    test.setTimeout(120_000)
    const chat = await chatOf('Beside every room')
    await page.goto(`/chats/${chat}`)
    await box(page).fill('half a sentence about the machine')
    for (const one of ROOMS) {
      await putBeside(page, one.name)
      await expect(page).toHaveURL(new RegExp(`/chats/${chat}/${one.id}`))
      await expect(page.getByRole('tab', { name: one.name })).toHaveAttribute('aria-selected', 'true')
      await expect(room(page).locator('[data-part]').filter({ visible: true }).first()).toBeVisible()
      await expect(box(page)).toHaveValue('half a sentence about the machine')
      expect({ room: one.id, spills: await spills(page) }).toEqual({ room: one.id, spills: 0 })
    }
    await page.reload()
    await expect(box(page)).toHaveValue('half a sentence about the machine')
    await expect(room(page)).toBeVisible()
    await page.getByRole('button', { name: `Close ${ROOMS.at(-1)?.name}` }).click()
    await expect(page).toHaveURL(new RegExp(`/chats/${chat}$`))
    await expect(room(page)).toHaveCount(0)
    await expect(page.getByRole('tab', { name: 'Plan' })).toHaveAttribute('aria-selected', 'true')
  })

  test('a room keeps its hour into the chat, through a reload and Back, and leads on in its half', async ({ page }) => {
    const chat = await chatOf('Beside an hour')
    await page.goto(`/chats/${chat}`)
    await expect(box(page)).toBeVisible()
    await page.goto('/bottleneck?at=2026-12-20T03')
    await page.getByRole('button', { name: 'Beside a chat' }).click()
    await expect(page).toHaveURL(new RegExp(`/chats/${chat}/bottleneck\\?.*at=2026-12-20T03`))
    await page.reload()
    await expect(room(page)).toContainText('The hour from')
    await expect(page.getByRole('button', { name: 'Open alone' })).toHaveAttribute(
      'href',
      /\/bottleneck\?at=2026-12-20T03/,
    )
    await room(page).getByRole('button', { name: 'Now' }).click()
    await expect(page).toHaveURL(new RegExp(`/chats/${chat}/bottleneck$`))
    await page.goBack()
    await expect(page).toHaveURL(/at=2026-12-20T03/)
    await page.goBack()
    await expect(page).toHaveURL(/\/bottleneck\?at=2026-12-20T03$/)
  })

  test('a place of Machines opens in the room half, and alone at its own page', async ({ page }) => {
    const chat = await chatOf('Beside a place')
    await page.goto(`/chats/${chat}/machines`)
    await room(page).getByRole('heading').getByRole('link').first().click()
    await expect(page).toHaveURL(new RegExp(`/chats/${chat}/machines/[^/?]+`))
    await expect(box(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open alone' })).toHaveAttribute('href', /^\/machines\/[^/?]+/)
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/chats/${chat}/machines$`))
    // from the place's own page it is that place that stands beside the chat
    await page.goForward()
    await page.getByRole('button', { name: 'Open alone' }).click()
    await page.getByRole('button', { name: 'Beside a chat' }).click()
    await expect(page).toHaveURL(new RegExp(`/chats/${chat}/machines/[^/?]+`))
  })

  test('"Ask about it" in the room puts its chip on this chat\'s box, and the Overview brings no second box', async ({
    page,
  }) => {
    const chat = await chatOf('Beside asking')
    await page.goto(`/chats/${chat}/overview`)
    await expect(box(page)).toBeVisible()
    await room(page).getByTestId('ask-about').first().getByRole('button').first().click()
    await expect(page.getByTestId('talk-chip')).toHaveCount(1)
    await expect(page.getByText('Added to Beside asking')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open', exact: true })).toHaveCount(0)
    await expect(page.getByRole('textbox')).toHaveCount(1)
    await expect(room(page)).toBeVisible()
    await expect(page.getByTestId('talk-chip').getByRole('link')).toHaveAttribute(
      'href',
      new RegExp(`^/chats/${chat}/overview`),
    )
    // sent to another box, its way back is the room's own page, not this chat
    await room(page).getByTestId('ask-about').first().getByRole('button').last().click()
    await page.getByRole('menuitem', { name: 'New chat' }).click()
    await page.goto('/chats?new=true')
    await expect(page.getByTestId('talk-chip').getByRole('link')).toHaveAttribute('href', /^\/(\?|$)/)
  })

  test('B offers the rooms, and a filter of the room writes into the address', async ({ page }) => {
    const chat = await chatOf('Beside by key')
    await page.goto(`/chats/${chat}`)
    await expect(box(page)).toBeVisible()
    await page.keyboard.press('b')
    await page.getByRole('menuitem', { name: 'Delivery', exact: true }).click()
    await room(page).getByText('7 days', { exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/chats/${chat}/delivery\\?.*window=7d`))
  })

  test('Just talk takes a room too, and offers a fold only beside one', async ({ page }) => {
    await page.goto('/chats/talk')
    await expect(box(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Fold the talk away' })).toHaveCount(0)
    await putBeside(page, 'Machines')
    await expect(page).toHaveURL(/\/chats\/\d+\/machines/)
    await expect(room(page)).toBeVisible()
    await expect(box(page)).toBeVisible()
    // its notes, opened by a search hit, stand over the room and give it back
    const path = new URL(page.url()).pathname
    await page.goto(`${path}?tab=notes`)
    await page.getByRole('tab', { name: 'Notes' }).click()
    await expect(room(page)).toHaveCount(0)
    await expect(page.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true')
    await expect(box(page)).toBeVisible()
    await page.getByRole('tab', { name: 'Machines' }).click()
    await expect(room(page)).toBeVisible()
    // left behind on a narrow screen, the room still stands at the desk
    await page.goto(`${new URL(page.url()).pathname}?behind=yes`)
    await expect(room(page)).toBeVisible()
  })
})

test.describe('a room beside a chat on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, ...TOUCH })

  test('cuts no tab, however long the row of the chat is', async ({ page }) => {
    const { day } = JSON.parse(process.env.E2E_CHATS ?? '{}') as SeededChat
    await page.goto(`/chats/${day}/subscriptions`)
    await expect(room(page)).toBeVisible()
    for (const tab of await tabs(page).all()) await expect(tab).toBeInViewport({ ratio: 1 })
    expect(await page.getByRole('tablist').evaluate((list) => list.scrollWidth - list.clientWidth)).toBe(0)
  })
})

test.describe('a room beside a chat on an upright tablet', () => {
  test.use({ viewport: { width: 800, height: 1280 }, ...TOUCH })

  test('is a tab like the others', async ({ page }) => {
    const chat = await chatOf('Beside standing')
    await page.goto(`/chats/${chat}`)
    await box(page).fill('kept')
    await putBeside(page, 'Overview')
    await expect(room(page)).toBeVisible()
    await expect(box(page)).toHaveCount(0)
    await tabs(page).filter({ hasText: 'Talk' }).click()
    await expect(box(page)).toHaveValue('kept')
    await expect(room(page)).toHaveCount(0)
    await tabs(page).filter({ hasText: 'Overview' }).click()
    await expect(room(page)).toBeVisible()
  })
})
