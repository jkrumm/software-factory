import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { api, askHands } from './seed.ts'

/**
 * Yours against the real server: the groups and their order, the open matter by its address, a matter answered elsewhere,
 * Back, the quiet page and a read that is old. Where the seeded world has no matter of a group, the answer is rewritten.
 */
interface Matter {
  id: string
  act: string
  group: 'here' | 'macbook' | 'hands'
  minutes: number | null
  endsAt: string | null
}
interface Yours {
  blindSince: string | null
  head: { count: number; sentence: string }
  matters: Matter[]
  intake: number
}

const yours = (apiUrl: string) => api<Yours>(apiUrl, '/v1/yours')
const list = (page: Page) => page.getByTestId('yours-list')
const sentence = (page: Page) => page.getByTestId('yours-sentence')

/** Answers `/v1/yours` with the server's own answer, changed; `page.route` sees no request a service worker answers. */
async function rewrite(page: Page, change: (model: Yours) => Yours): Promise<void> {
  await page.route('**/v1/yours', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: change((await response.json()) as Yours) })
  })
}

test.use({ serviceWorkers: 'block' })

test('the sentence, the groups in their order and the minutes at each row, then the old page', async ({
  page,
  apiUrl,
}) => {
  const [first] = (await yours(apiUrl)).matters
  if (!first) throw new Error('nothing is his in the seeded world')
  const soon = new Date(Date.now() + 60 * 60_000).toISOString()
  const matter = (id: string, act: string, group: Matter['group'], minutes: number): Matter =>
    ({
      ...first,
      id,
      ids: [id],
      act,
      group,
      minutes,
      endsAt: null,
    }) as Matter
  await rewrite(page, (model) => ({
    ...model,
    intake: 3,
    matters: [
      { ...matter('m-here', 'Answer the here one', 'here', 1), endsAt: soon },
      matter('m-mac', 'Switch off the old account', 'macbook', 2),
      matter('m-mac-2', 'Run the backup', 'macbook', 3),
      matter('m-hands', 'Plug in the sensor', 'hands', 5),
    ],
  }))
  await page.goto('/yours')
  await expect(list(page).getByRole('heading')).toContainText([
    'Here',
    'At the MacBook, one sitting',
    'With your hands',
  ])
  await expect(list(page).getByText('5 min', { exact: true }).first()).toBeVisible()
  await expect(list(page).getByRole('link', { name: /Answer the here one/ })).toContainText('Ends')
  await expect(list(page).getByRole('link', { name: '3 findings wait for a look' })).toHaveAttribute(
    'href',
    '/needs-you',
  )
  await list(page).getByRole('link', { name: 'The page before this one' }).click()
  await expect(page).toHaveURL(/\/needs-you$/)
})

test('a matter opens by its address, Back returns to the list, and one answered since says so', async ({
  page,
  apiUrl,
}) => {
  const { head, matters } = await yours(apiUrl)
  await page.goto('/yours')
  await expect(sentence(page)).toHaveText(head.sentence)
  const [first] = matters
  if (!first) throw new Error('nothing is his in the seeded world')
  const row = list(page).getByRole('link', { name: new RegExp(first.act.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })
  await row.click()
  await expect(page).toHaveURL(new RegExp(`item=${first.id}`))
  await expect(page.getByTestId('need-detail').first()).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/yours$/)
  await expect(page.getByTestId('need-detail')).toHaveCount(0)
  await expect(row).toBeVisible()

  await page.goto(`/yours?item=${first.id}`)
  await expect(page.getByTestId('need-detail').first()).toBeVisible()

  await page.goto('/yours?item=errand_gone')
  await expect(page.getByText('That one is already answered.')).toBeVisible()
  await page.getByRole('link', { name: 'Back to the list' }).click()
  await expect(page).toHaveURL(/\/yours$/)
})

test('with nothing his the page says so and holds nothing else', async ({ page }) => {
  await rewrite(page, (model) => ({
    ...model,
    blindSince: null,
    head: { ...model.head, count: 0, sentence: 'Nothing is yours' },
    matters: [],
    intake: 3,
  }))
  await page.goto('/yours')
  await expect(sentence(page)).toHaveText('Nothing is yours.')
  await expect(list(page)).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'The page before this one' })).toHaveCount(0)
})

test('a list the factory cannot check says since when, and a failed read keeps the last list with its time', async ({
  page,
  apiUrl,
}) => {
  let fail = false
  await page.route('**/v1/yours', async (route) => {
    if (fail) return route.fulfill({ status: 500, json: {} })
    const response = await route.fetch()
    const model = (await response.json()) as Yours
    return route.fulfill({ response, json: { ...model, blindSince: new Date().toISOString() } })
  })
  await page.goto('/yours')
  await expect(page.getByText(/^I cannot check these since \d/)).toBeVisible()
  const rows = await list(page).getByRole('listitem').count()
  expect(rows).toBeGreaterThan(0)

  // one more thing of his: the stream names it, and the read it asks for fails
  fail = true
  await askHands(apiUrl)
  await expect(page.getByText(/^Read at \d/)).toBeVisible()
  await expect(list(page).getByRole('listitem')).toHaveCount(rows)
})
