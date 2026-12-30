import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { addMessage, makeChat } from './seed-thread.ts'
import { shellReady } from './shell-support.ts'

/**
 * A code block in a chat message is coloured once its grammar has loaded. A grammar is a file of its own (assets/code/), fetched
 * the first time a block in its language shows. When that request fails the block stays plain, and the screen still draws.
 */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block' })

const TEXT = ['The pass takes one lock:', '', '```typescript', 'const lock: number = 1', '```'].join('\n')

async function withSql<T>(work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await work(sql)
  } finally {
    await sql.end()
  }
}

async function openChatWithCode(page: Page, title: string) {
  const thread = await withSql(async (sql) => {
    const made = await makeChat(sql, title, new Date())
    await addMessage(sql, made, { id: title, kind: 'news', author: 'thread', text: TEXT, at: new Date() })
    return made
  })
  await page.goto(`/chats/${thread}`)
  await shellReady(page)
  await networkQuiet(page)
  return page.locator('[data-slot="code-block"]').filter({ hasText: 'const lock' })
}

test('a TypeScript block shows coloured once its grammar loads', async ({ page }) => {
  const block = await openChatWithCode(page, `Code block coloured ${Date.now()}`)
  await expect(block.locator('.shiki span[style*="--shiki-"]').first()).toBeVisible()
})

test('a block whose grammar request is aborted stays plain, with no error page', async ({ page }) => {
  const aborted: string[] = []
  await page.route('**/assets/code/*.js', (route) => {
    aborted.push(route.request().url())
    return route.abort()
  })
  const block = await openChatWithCode(page, `Code block plain ${Date.now()}`)
  await expect.poll(() => aborted.length).toBeGreaterThan(0)
  await expect(block.locator('pre code')).toHaveText('const lock: number = 1')
  await expect(block.locator('.shiki')).toHaveCount(0)
  await expect(page.getByText('This screen could not be drawn')).toHaveCount(0)
})
