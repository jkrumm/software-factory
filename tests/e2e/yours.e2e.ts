import type { Page } from '@playwright/test'
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './fixtures.ts'
import { api, askHands, form } from './seed.ts'
import { SPEC_QUOTE, type SeededArtifacts } from './seed-artifacts.ts'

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
const matterOf = (page: Page) => page.getByTestId('matter')
const words = (page: Page) => matterOf(page).getByRole('textbox', { name: 'Your words' })
const press = (page: Page, name: string) => matterOf(page).getByRole('button', { name, exact: true }).click()

/** A request for his hands of its own, and the address of its matter once the list holds it. */
async function ask(
  apiUrl: string,
  text: string,
  more: Record<string, unknown> = {},
): Promise<{ id: string; act: string }> {
  const act = `${text} ${Date.now()}`
  const { errand } = await api<{ errand: { id: string } }>(apiUrl, '/v1/errands/requests', {
    source: 'e2e',
    text: act,
    where: 'any',
    need: 'hands',
    ...more,
  })
  return { id: errand.id, act }
}

const errandOf = (apiUrl: string, id: string) =>
  api<{ doneAt: string | null; doneNote: string | null; closedKind: string | null; answered?: boolean }>(
    apiUrl,
    `/v1/errands/${id}`,
  )

const open = async (page: Page, id: string) => {
  await page.goto(`/yours?item=${id}`)
  await expect(matterOf(page)).toBeVisible()
}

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
  await expect(matterOf(page)).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/yours$/)
  await expect(page.getByTestId('matter')).toHaveCount(0)
  await expect(row).toBeVisible()

  await page.goto(`/yours?item=${first.id}`)
  await expect(matterOf(page)).toBeVisible()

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

test('the matter says what to do, why him and what happens, and leaves out what nobody filled', async ({
  page,
  apiUrl,
}) => {
  const full = await ask(apiUrl, 'Switch off the old account', {
    minutes: 2,
    whyYou: 'Only your login can do it.',
    ifLeft: 'The old account still reads every password.',
    step: ['Open https://example.com/accounts and revoke it.', 'Delete the entry `old-mini` in the vault.'],
  })
  await open(page, full.id)
  const matter = matterOf(page)
  await expect(matter.getByRole('heading', { name: full.act })).toBeVisible()
  await expect(matter.getByText('2 minutes')).toBeVisible()
  await expect(matter.getByRole('definition').filter({ hasText: 'Only your login can do it.' })).toBeVisible()
  await expect(matter.getByRole('definition').filter({ hasText: 'still reads every password.' })).toBeVisible()
  await expect(matter.getByRole('link', { name: 'Open', exact: true })).toHaveAttribute(
    'href',
    'https://example.com/accounts',
  )
  await expect(matter.getByTestId('matter-steps').getByRole('button', { name: /Copy/ })).toBeVisible()
  await expect(matter.getByText(/goes away by itself/)).toHaveCount(0)

  const bare = await ask(apiUrl, 'Plug in the sensor')
  await open(page, bare.id)
  await expect(matterOf(page).getByText('Why you')).toHaveCount(0)
  await expect(matterOf(page).getByTestId('matter-steps')).toHaveCount(0)
})

test('his words are the answer, and they stay when the send fails', async ({ page, apiUrl }) => {
  const { id } = await ask(apiUrl, 'Ask the landlord')
  await open(page, id)
  await page.route(`**/v1/errands/${id}/done`, (route) => route.fulfill({ status: 500, json: {} }))
  await words(page).fill('Which landlord?')
  await words(page).press('Enter')
  await expect(matterOf(page).getByRole('alert')).toBeVisible()
  await expect(words(page)).toHaveValue('Which landlord?')

  await page.unroute(`**/v1/errands/${id}/done`)
  await words(page).press('Enter')
  await expect(page.getByText('Your answer is stored')).toBeVisible()
  await expect(matterOf(page)).toHaveCount(0)
  expect(await errandOf(apiUrl, id)).toMatchObject({ doneNote: 'Which landlord?' })
})

test('it is done, do it yourself and not now each end what is shown', async ({ page, apiUrl }) => {
  const done = await ask(apiUrl, 'Charge the button')
  await open(page, done.id)
  await press(page, 'It is done')
  await expect(page.getByText('Stored as done')).toBeVisible()
  expect((await errandOf(apiUrl, done.id)).closedKind).toBe('done')

  const self = await ask(apiUrl, 'Restart the hub')
  await open(page, self.id)
  await press(page, 'Do it yourself')
  await expect(page.getByText('Stored: the agent tries it itself')).toBeVisible()
  expect((await errandOf(apiUrl, self.id)).closedKind).toBe('turned_back')

  const later = await ask(apiUrl, 'Sort the cables')
  await open(page, later.id)
  await press(page, 'Not now')
  await press(page, 'Tomorrow')
  await expect(page.getByText(/^Stored: it comes back/)).toBeVisible()
  const { later: rested } = await api<{ later: { id: string }[] }>(apiUrl, '/v1/yours')
  expect(rested.map((matter) => matter.id)).toContain(later.id)
})

test('a check that disagrees keeps the matter and says so, one that agrees ends it', async ({ page, apiUrl }) => {
  const flag = join(tmpdir(), `yours-done-${Date.now()}`)
  const { id } = await ask(apiUrl, 'Flip the switch', { doneWhen: `test -f ${flag}` })
  await open(page, id)
  await expect(matterOf(page).getByText(/I look every quarter of an hour/)).toBeVisible()
  await press(page, 'It is done')
  await expect(matterOf(page).getByText('My check still sees it')).toBeVisible()
  await expect(matterOf(page).getByRole('button', { name: 'Close it anyway' })).toBeVisible()
  expect((await errandOf(apiUrl, id)).doneAt).toBeNull()

  await writeFile(flag, '')
  await press(page, 'It is done')
  await expect(page.getByText('I looked: it is done')).toBeVisible()
  await rm(flag)
  expect((await errandOf(apiUrl, id)).doneAt).not.toBeNull()
})

test('a Decision is answered by a key, the recommended first', async ({ page, apiUrl }) => {
  const stored = async () => (await yours(apiUrl)).matters.find((matter) => matter.act.includes('cache store'))
  // `needs-you` answers the seeded one, and a shard may run it first in this world: the lead asks again then
  if (!(await stored())) {
    const { issues } = await api<{ issues: { id: number; title: string }[] }>(apiUrl, '/v1/issues?state=all&limit=500')
    const lead = issues.find((issue) => issue.title === 'Pick a cache store')
    // other words than the seeded question: the same ones would replay the answered Decision
    await api(apiUrl, `/v1/issues/${lead?.id}/ask`, form('Which cache store should argo keep?', 'memory', ['redis']))
    await api(apiUrl, '/v1/checkpoints/pass', {})
  }
  const decision = await stored()
  if (!decision) throw new Error('the seeded Decision is not his')
  await open(page, decision.id)
  const options = matterOf(page).getByTestId('matter-choices').getByRole('button')
  await expect(options.first()).toHaveText('memory')
  await page.keyboard.press('1')
  await expect(page.getByText('Stored: memory')).toBeVisible()
  const settled = await api<{ answer: string }>(apiUrl, `/v1/decisions/${decision.id}`)
  expect(settled.answer).toBe('memory')
})

test('a gate is answered from the page', async ({ page, apiUrl }) => {
  const [first] = (await yours(apiUrl)).matters
  if (!first) throw new Error('nothing is his in the seeded world')
  await rewrite(page, (model) => ({
    ...model,
    matters: [{ ...first, id: 'gate_1', ids: ['gate_1'], kind: 'gate', act: 'Answer: ship it?' } as Matter],
  }))
  await page.route('**/v1/needs', async (route) => {
    const response = await route.fetch()
    const model = (await response.json()) as { items: Record<string, unknown>[] }
    const gate = {
      ...model.items[0],
      kind: 'gate',
      id: 'gate_1',
      gate: {
        question: 'Ship it?',
        default: 'wait',
        answers: [{ answer: 'wait', does: 'it stays', command: 'factory gate answer gate_1 --answer wait' }],
      },
    }
    await route.fulfill({ response, json: { ...model, items: [...model.items, gate] } })
  })
  let sent: unknown
  await page.route('**/v1/gates/gate_1/answer', async (route) => {
    sent = route.request().postDataJSON()
    await route.fulfill({
      json: { gate: 'gate_1', issue: 'issue_1', answer: 'wait', result: 'answered', replaced: null },
    })
  })
  await open(page, 'gate_1')
  await press(page, 'wait')
  await expect(page.getByText('Stored: wait')).toBeVisible()
  expect(sent).toEqual({ answer: 'wait' })
})

test('a matter ended elsewhere while it is open says so', async ({ page, apiUrl }) => {
  const { id } = await ask(apiUrl, 'Return the parcel')
  await open(page, id)
  await api(apiUrl, `/v1/errands/${id}/done`, {})
  await expect(page.getByText('That one is already answered.')).toBeVisible()
  await expect(matterOf(page)).toHaveCount(0)
})

const drawer = (page: Page) => page.getByRole('complementary', { name: 'Yours' })
const openYours = (url: URL) => url.searchParams.get('yours')

test('y opens Yours over a document, an answer leaves the half-written comment standing, y in a field types a y', async ({
  page,
  apiUrl,
}) => {
  const { spec } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts
  const { id, act } = await ask(apiUrl, 'Water the plants')
  await page.goto(`/artifacts/${spec}`)
  const title = page.getByRole('heading', { level: 1, name: 'The storage spec' })
  await expect(title).toBeVisible()
  await page.evaluate(`(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(${JSON.stringify(SPEC_QUOTE)})
      if (at === -1) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + ${SPEC_QUOTE.length})
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      return
    }
  })()`)
  const comment = page.getByRole('form', { name: 'Comment on the selection' }).getByRole('textbox', { name: 'Comment' })
  await expect(comment).toBeFocused()
  await comment.fill('Half a thought')
  await comment.press('y')
  await expect(comment).toHaveValue('Half a thoughty')
  await expect(drawer(page)).toHaveCount(0)

  await title.click()
  await page.keyboard.press('y')
  await expect(drawer(page)).toBeVisible()
  await drawer(page)
    .getByRole('link', { name: new RegExp(act) })
    .click()
  await expect(page).toHaveURL((url) => url.pathname === `/artifacts/${spec}` && openYours(url) === id)
  await drawer(page).getByRole('button', { name: 'It is done', exact: true }).click()
  await expect(page.getByText('Stored as done')).toBeVisible()
  await expect(drawer(page).getByTestId('yours-sentence')).toBeVisible()
  await expect(comment).toHaveValue('Half a thoughty')

  await page.keyboard.press('y')
  await expect(drawer(page)).toHaveCount(0)
  await expect(page).toHaveURL((url) => openYours(url) === null)
  await expect(comment).toHaveValue('Half a thoughty')
})

test('?yours= survives a reload, and Escape is one step out', async ({ page, apiUrl }) => {
  const { id, act } = await ask(apiUrl, 'Label the drawer')
  await page.goto(`/?yours=${id}`)
  const heading = drawer(page).getByRole('heading', { name: act })
  await expect(heading).toBeVisible()
  await page.reload()
  await expect(heading).toBeVisible()
  await words(page).focus()
  await page.keyboard.press('y')
  await expect(words(page)).toHaveValue('y')
  // the first Escape leaves the field, the next the matter, the last the drawer
  await page.keyboard.press('Escape')
  await expect(heading).toBeVisible()
  await drawer(page).getByRole('heading', { name: act }).click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL((url) => openYours(url) === 'all')
  await expect(drawer(page).getByTestId('yours-sentence')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(drawer(page)).toHaveCount(0)
  await expect(page).toHaveURL((url) => url.pathname === '/' && openYours(url) === null)
})

test('Escape closes the drawer and leaves the peek under it', async ({ page }) => {
  await page.goto('/?peek=issues/1')
  const peek = page.locator('[data-peek-panel]')
  await expect(peek).toBeVisible()
  await page.keyboard.press('y')
  await expect(drawer(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(drawer(page)).toHaveCount(0)
  await expect(peek).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(peek).toHaveCount(0)
})

test('g then y goes to the page, with no drawer and no step of it in the history', async ({ page }) => {
  await page.goto('/work')
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await page.keyboard.press('g')
  await page.keyboard.press('y')
  await expect(page).toHaveURL(/\/yours$/)
  await expect(drawer(page)).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL((url) => url.pathname === '/work' && openYours(url) === null)
})

test('on a phone there is no drawer: the same link leads to the page', async ({ page, apiUrl }) => {
  const { id } = await ask(apiUrl, 'Empty the bin')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/?yours=${id}`)
  await expect(page).toHaveURL((url) => url.pathname === '/yours' && url.searchParams.get('item') === id)
  await expect(page.getByTestId('matter')).toBeVisible()
  await expect(drawer(page)).toHaveCount(0)
})
