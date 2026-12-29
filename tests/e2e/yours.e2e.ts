import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './fixtures.ts'
import { api, askHands, form } from './seed.ts'
import { SPEC_QUOTE, type SeededArtifacts } from './seed-artifacts.ts'
import { networkQuiet } from './network.ts'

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
  quarantined: { id: string; title: string; source: string }[]
}
const FINDINGS = [1, 2, 3].map((n) => ({ id: `signal_${n}`, title: `Finding ${n}`, source: 'GitHub' }))
interface Head {
  here: { count: number; sentence: string }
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
    quarantined: FINDINGS,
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
  // other files change the shared world beside this one, and a poll may be answered from what the server kept
  let { matters } = await yours(apiUrl)
  await expect(async () => {
    const read = await yours(apiUrl)
    matters = read.matters
    await page.goto('/yours')
    await expect(sentence(page)).toHaveText(read.head.sentence, { timeout: 3_000 })
  }).toPass({ timeout: 60_000 })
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
    quarantined: FINDINGS,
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
  // a read still on its way would answer with the new matter after the rows are counted
  await networkQuiet(page)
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
  await expect(page.getByText('Your answer is stored').first()).toBeVisible()
  await expect(matterOf(page)).toHaveCount(0)
  expect(await errandOf(apiUrl, id)).toMatchObject({ doneNote: 'Which landlord?' })
})

test('it is done, do it yourself and not now each end what is shown', async ({ page, apiUrl }) => {
  const done = await ask(apiUrl, 'Charge the button')
  await open(page, done.id)
  await press(page, 'It is done')
  await expect(page.getByText('Stored as done').first()).toBeVisible()
  expect((await errandOf(apiUrl, done.id)).closedKind).toBe('done')

  const self = await ask(apiUrl, 'Restart the hub')
  await open(page, self.id)
  await press(page, 'Do it yourself')
  await expect(page.getByText('Stored: the agent tries it itself').first()).toBeVisible()
  expect((await errandOf(apiUrl, self.id)).closedKind).toBe('turned_back')

  const later = await ask(apiUrl, 'Sort the cables')
  await open(page, later.id)
  await press(page, 'Not now')
  await press(page, 'Tomorrow')
  await expect(page.getByText(/^Stored: it comes back/).first()).toBeVisible()
  const { later: rested } = await api<{ later: { id: string }[] }>(apiUrl, '/v1/yours')
  expect(rested.map((matter) => matter.id)).toContain(later.id)
})

const standing = (page: Page) => page.getByTestId('standing')
const keptTo = (page: Page) => standing(page).getByRole('button', { name: /^What you told it to keep to, \d+$/ })
const wordsOf = async (apiUrl: string) =>
  (
    await api<{ permissions: { id: string; withdrawnAt: string | null }[] }>(apiUrl, '/v1/permissions')
  ).permissions.filter((word) => word.withdrawnAt === null)

/** Picks an answer on a question's card and sends it. */
async function pick(page: Page, answer: string) {
  const card = matterOf(page).getByTestId('question-card')
  await card.getByRole('radio', { name: answer }).click()
  await card.getByRole('button', { name: 'Answer' }).click()
}

/**
 * A direction Decision of a lead the seed gave none: a lead holds one open Decision and a second ask amends it, so an ask on
 * a seeded Decision's lead would take away the one `needs-you` answers. Its address is its id.
 */
async function askDirection(
  apiUrl: string,
  question: string,
  [first, other]: [string, string] = ['keep', 'replace'],
): Promise<string> {
  const { issues } = await api<{ issues: { id: number; title: string }[] }>(apiUrl, '/v1/issues?state=all&limit=500')
  const lead = issues.find((issue) => issue.title.startsWith('Marks on /pricing'))
  if (!lead) throw new Error('the seed has no lead for the marks on /pricing')
  const { decision } = await api<{ decision: { id: string } | null }>(apiUrl, `/v1/issues/${lead.id}/ask`, {
    ...form(`${question.slice(0, -1)} at ${Date.now()}?`, first, [other]),
    under: 'none',
  })
  if (!decision) throw new Error('the ask raised no Decision')
  await api(apiUrl, '/v1/checkpoints/pass', {})
  return decision.id
}

test('an answer with the tick is kept to until he takes it back; without the tick nothing is stored', async ({
  page,
  apiUrl,
}) => {
  const before = (await wordsOf(apiUrl)).length
  await open(page, await askDirection(apiUrl, 'Keep the old export?'))
  const tick = matterOf(page).getByRole('checkbox', { name: 'And from now on' })
  await expect(tick).not.toBeChecked()
  await expect(matterOf(page).getByTestId('from-now-on')).toContainText('Questions about direction in')
  await pick(page, 'keep')
  await expect(page.getByText('Stored: keep', { exact: true }).first()).toBeVisible()
  expect(await wordsOf(apiUrl)).toHaveLength(before)

  await open(page, await askDirection(apiUrl, 'Keep the old import?'))
  await tick.click()
  await pick(page, 'keep')
  await expect(
    page.getByRole('region', { name: 'Notifications' }).getByText('Stored: keep. It holds from now on').first(),
  ).toBeVisible()
  try {
    await page.goto('/yours')
    await keptTo(page).click()
    await expect(standing(page).getByText(/^Questions about direction in/)).toBeVisible()
    await expect(standing(page).getByText(/^Since .*, not used yet$/)).toBeVisible()
    await standing(page).getByRole('button', { name: 'Take back' }).click()
    await expect(page.getByText(/^Taken back\. It comes to you again/).first()).toBeVisible()
    await expect(standing(page).getByRole('button', { name: 'Take back' })).toHaveCount(0)
    expect(await wordsOf(apiUrl)).toHaveLength(before)
  } finally {
    // a word left standing would answer the other tests' asks of this class
    for (const word of await wordsOf(apiUrl)) await api(apiUrl, `/v1/permissions/${word.id}/withdraw`, {})
  }
})

test('do it yourself holds for the next ask of the thing, and Undo takes that back and leaves the try', async ({
  page,
  apiUrl,
}) => {
  const self = await ask(apiUrl, 'Restart the bridge', { source: 'agent:argo', thing: 'accessory:e2e-bridge' })
  await open(page, self.id)
  await press(page, 'Do it yourself')
  await expect(
    page
      .getByRole('region', { name: 'Notifications' })
      .getByText('The agent tries. The same thing is tried first from now on.'),
  ).toBeVisible()
  expect(await wordsOf(apiUrl)).toHaveLength(1)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => (await wordsOf(apiUrl)).length).toBe(0)
  expect((await errandOf(apiUrl, self.id)).closedKind).toBe('turned_back')
})

test('what he set himself stands under the same line, with the command that lifts it', async ({ page, apiUrl }) => {
  const scope = { project: 'chat', state: 'drain' }
  await api(apiUrl, '/queue', scope, 'PUT')
  try {
    await page.goto('/yours')
    await keptTo(page).click()
    const set = page.getByRole('region', { name: /^Set by you/ }).first()
    await expect(set.getByText('chat is set to drain')).toBeVisible()
    await expect(set.getByText(/Drain set/)).toBeVisible()
  } finally {
    await api(apiUrl, '/queue', { ...scope, state: 'run' }, 'PUT')
  }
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

test('a Decision is answered on its card, by a number and Enter', async ({ page, apiUrl }) => {
  const decision = await askDirection(apiUrl, 'Should argo keep the cache in memory or in redis?', ['memory', 'redis'])
  await open(page, decision)
  const card = matterOf(page).getByTestId('question-card')
  await expect(card.getByRole('radio', { name: 'memory' })).toBeChecked()
  await card.getByRole('radio', { name: 'memory' }).focus()
  await page.keyboard.press('2')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Stored: redis').first()).toBeVisible()
  const settled = await api<{ answer: string }>(apiUrl, `/v1/decisions/${decision}`)
  expect(settled.answer).toBe('redis')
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
  await expect(page.getByText('Stored: wait').first()).toBeVisible()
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
  const title = page.getByRole('heading', { level: 2, name: 'The storage spec' })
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
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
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
  await expect(page.getByText('Stored as done').first()).toBeVisible()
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
  const peek = page.locator('[data-slot="peek"]')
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
for (const width of [390, 430]) {
  test.describe(`on a phone of ${width}`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true })

    const back = (page: Page) => page.getByRole('button', { name: 'Back to the list' })
    const rowOf = (page: Page, act: string) => list(page).getByRole('link', { name: new RegExp(act) })
    const scrolled = (page: Page) => page.evaluate<number>("document.querySelector('main').scrollTop")

    /** Every control of the page's own content under 44 px: its box, or the wider hit area a button lays over it. */
    const small = (page: Page) =>
      page.evaluate<string[]>(`[...document.querySelectorAll('main a, main button, main input')].flatMap((el) => {
        const box = el.getBoundingClientRect()
        if (box.height === 0 || box.width === 0) return []
        const after = parseFloat(getComputedStyle(el, '::after').minHeight) || 0
        const field = el.tagName === 'INPUT' ? (el.closest('label') ?? el.parentElement).getBoundingClientRect().height : 0
        const height = Math.max(box.height, after, field)
        return height < 43.5 ? [(el.getAttribute('aria-label') || el.textContent).trim() + ' ' + height] : []
      })`)

    test('what can be settled here comes first and is counted, what needs the MacBook waits closed below', async ({
      page,
      apiUrl,
    }) => {
      const hands = await ask(apiUrl, 'Water the plant', { minutes: 1 })
      const mac = await ask(apiUrl, 'Run the backup', { minutes: 8, where: 'macbook' })
      const { head } = await api<{ head: Head }>(apiUrl, '/v1/yours')
      await page.goto('/yours')
      await expect(sentence(page)).toHaveText(`${head.here.sentence}.`)
      await expect(list(page).getByRole('heading')).toContainText(['Here', 'With your hands'])
      await expect(rowOf(page, hands.act)).toBeVisible()
      await expect(rowOf(page, mac.act)).toBeHidden()
      const closed = list(page).getByRole('button', { name: /^At the MacBook, .*min/ })
      expect((await closed.boundingBox())?.y).toBeGreaterThan((await rowOf(page, hands.act).boundingBox())?.y ?? 0)
      await closed.click()
      await expect(rowOf(page, mac.act)).toBeVisible()
      expect(await small(page)).toEqual([])
    })

    test('a command is named as the MacBook’s, and the reply stands at the foot, over a keyboard too', async ({
      page,
      apiUrl,
    }) => {
      const { id } = await ask(apiUrl, 'Store the key', { where: 'macbook', command: 'make store' })
      await open(page, id)
      const matter = matterOf(page)
      await expect(matter.getByTestId('matter-steps').getByText('at the MacBook')).toBeVisible()
      await expect(matter.getByRole('button', { name: /Copy/ })).toHaveCount(0)
      const foot = page.getByTestId('matter-reply')
      const bottom = async () => {
        const box = await foot.boundingBox()
        return box ? box.y + box.height : 0
      }
      await expect.poll(bottom).toBeGreaterThan(700)
      expect(await small(page)).toEqual([])

      // a headless browser raises no keyboard: the visual viewport is told it lost the keyboard's height
      await words(page).focus()
      await page.evaluate(`(() => {
        Object.defineProperty(window.visualViewport, 'height', { get: () => 508, configurable: true })
        window.visualViewport.dispatchEvent(new Event('resize'))
      })()`)
      await expect.poll(bottom).toBeLessThanOrEqual(509)
      await expect(words(page)).toBeInViewport()
    })

    test('two answers in a row: the next one opens, and Back leads to the list where it was', async ({
      page,
      apiUrl,
    }) => {
      for (let n = 0; n < 12; n += 1) await ask(apiUrl, `Carry box ${n}`)
      // only these, so that whatever opens next is one with a field
      await rewrite(page, (model) => ({ ...model, matters: model.matters.filter((m) => /Carry box/.test(m.act)) }))
      await page.goto('/yours')
      const rows = list(page).getByRole('link', { name: /Carry box/ })
      await rows.last().scrollIntoViewIfNeeded()
      const at = await scrolled(page)
      expect(at).toBeGreaterThan(0)
      await rows.last().click()
      await expect(matterOf(page)).toBeVisible()
      // at its head, within the page's own inset
      await expect.poll(() => scrolled(page)).toBeLessThanOrEqual(16)
      await back(page).click()
      await expect(page).toHaveURL(/\/yours$/)
      await expect.poll(() => scrolled(page)).toBe(at)

      await rows.first().click()
      const heading = matterOf(page).getByRole('heading', { level: 2 })
      const first = await heading.textContent()
      // words stay on the device until they are stored
      await words(page).fill('half a thought')
      await page.reload()
      await expect(words(page)).toHaveValue('half a thought')
      await words(page).press('Enter')
      await expect(heading).not.toHaveText(first ?? '')
      const second = await heading.textContent()
      await expect(words(page)).toHaveValue('')
      await words(page).fill('done that too')
      await words(page).press('Enter')
      await expect(heading).not.toHaveText(second ?? '')
      await expect(back(page)).toBeVisible()
      await page.goBack()
      await expect(page).toHaveURL(/\/yours$/)
    })

    test('a cold link has a Back that leads to the list', async ({ page, apiUrl }) => {
      const { id } = await ask(apiUrl, 'Feed the cat')
      await open(page, id)
      await back(page).click()
      await expect(page).toHaveURL(/\/yours$/)
      await expect(list(page)).toBeVisible()
    })

    test('an answer without a connection is kept and sent once when it is back', async ({ page, context, apiUrl }) => {
      const { id, act } = await ask(apiUrl, 'Call the plumber')
      await open(page, id)
      let sent = 0
      // answered ones: a request that never reached the server is none
      page.on('requestfinished', (request) => {
        if (request.url().endsWith(`/v1/errands/${id}/done`)) sent += 1
      })
      await context.setOffline(true)
      await words(page).fill('Friday')
      await words(page).press('Enter')
      await expect(page.getByText('Goes when you are back online').filter({ visible: true }).first()).toBeVisible()
      expect(sent).toBe(0)
      expect((await errandOf(apiUrl, id)).doneAt).toBeNull()
      await context.setOffline(false)
      await expect.poll(async () => (await errandOf(apiUrl, id)).doneNote, { timeout: 30_000 }).toBe('Friday')
      await page.goto('/yours')
      await expect(list(page).getByRole('link', { name: new RegExp(act) })).toHaveCount(0)
      expect(sent).toBe(1)
    })

    test('words kept for a matter ended elsewhere are not lost', async ({ page, context, apiUrl }) => {
      const { id } = await ask(apiUrl, 'Call the roofer')
      await open(page, id)
      await context.setOffline(true)
      await words(page).fill('Monday at nine')
      await words(page).press('Enter')
      await expect(page.getByText('Goes when you are back online').filter({ visible: true }).first()).toBeVisible()
      await api(apiUrl, `/v1/errands/${id}/done`, { outcome: 'done' })
      await context.setOffline(false)
      // the device's storage, whatever prefix the store's key carries
      const drafts = () => page.evaluate(() => Object.values(localStorage).join(' '))
      await expect.poll(drafts, { timeout: 30_000 }).toContain('Monday at nine')
      expect((await errandOf(apiUrl, id)).doneNote ?? '').not.toContain('Monday')
    })

    test('a Decision of two short options is answered in the row', async ({ page }) => {
      await rewrite(page, (model) => {
        const [first] = model.matters
        const matter = { ...first, id: 'decision_row', ids: ['decision_row'], kind: 'decision', group: 'here' }
        return { ...model, matters: [{ ...matter, act: 'Decide: which colour?' } as Matter] }
      })
      await page.route('**/v1/decisions/decision_row', async (route) => {
        await route.fulfill({
          json: {
            id: 'decision_row',
            issueId: 'issue_1',
            repo: 'argo',
            attempt: 1,
            class: null,
            whyYours: null,
            question: 'Which colour?',
            checked: 'Looked.',
            exhibit: null,
            spec: null,
            noAnswer: { consequence: 'It waits.', default: null, waitMinutes: null },
            askedAt: new Date().toISOString(),
            defaultAt: null,
            status: 'open',
            answer: null,
            settledBy: null,
            source: null,
            answeredAt: null,
            withdrawnReason: null,
            hold: null,
            changedTo: null,
            changedAt: null,
            changedNote: null,
            changedBy: null,
            changeIssue: null,
            path: [],
            judge: null,
            options: [
              { label: 'blue', reversible: true, cost: 'none', leadsTo: null },
              { label: 'green', reversible: true, cost: 'none', leadsTo: null },
            ],
            recommendation: 'blue',
          },
        })
      })
      let sent: unknown
      await page.route('**/v1/decisions/decision_row/answer', async (route) => {
        sent = route.request().postDataJSON()
        await route.fulfill({ status: 409, json: {} })
      })
      await page.goto('/yours')
      const buttons = page.getByTestId('row-answer').getByRole('button')
      await expect(buttons).toHaveText(['blue', 'green'])
      expect(await small(page)).toEqual([])
      await buttons.first().click()
      await expect(page.getByText('Already answered elsewhere')).toBeVisible()
      expect(sent).toEqual({ answer: 'blue' })
    })

    test('with nothing to settle here the page says so and keeps the MacBook’s row', async ({ page }) => {
      await rewrite(page, (model) => {
        const [first] = model.matters
        return {
          ...model,
          blindSince: null,
          head: { ...model.head, count: 1, here: { count: 0, sentence: 'Nothing more here' } },
          matters: [{ ...first, id: 'm-mac', ids: ['m-mac'], group: 'macbook', minutes: 8 } as Matter],
        }
      })
      await page.goto('/yours')
      await expect(sentence(page)).toHaveText('Nothing more here.')
      await expect(list(page).getByRole('button', { name: 'At the MacBook, 8 min' })).toBeVisible()
      await expect(list(page).getByRole('heading', { name: 'Here' })).toHaveCount(0)
    })
  })
}

/** The settled lines are made from the records, so a test writes its records straight into the seeded database. */
async function inDb<T>(run: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await run(sql)
  } finally {
    await sql.end()
  }
}

const settledRow = (page: Page, words: string) => page.getByTestId('settled-row').filter({ hasText: words })

/** A matter its own check closed a minute ago. */
async function closedByCheck(): Promise<{ id: string; words: string }> {
  const stamp = Date.now()
  const id = `errand_settled${stamp}`
  const words = `The button's battery is changed ${stamp}`
  await inDb(
    (sql) => sql`INSERT INTO factory.errands
      (id, key, summary, raised_at, reached_owner_at, source, need, done_at, closed_by, closed_kind, check_note)
      VALUES (${id}, ${`key_${id}`}, ${words}, now() - interval '2 hours', now() - interval '2 hours', 'e2e', 'hands',
        now() - interval '1 minute', 'check', 'not_needed', 'The battery reads 100 %.')`,
  )
  return { id, words }
}

/** A gate the factory answered by its default, on an open Issue of the seeded world. */
async function defaultedGate(): Promise<{ words: string; issue: string }> {
  const words = `Ship it behind a flag ${Date.now()}?`
  const issue = await inDb(async (sql) => {
    // with a history: another file's bare row has none, and the server takes no answer on such an Issue
    const [row] = await sql`SELECT id FROM factory.issues i WHERE state = 'queued'
      AND EXISTS (SELECT 1 FROM factory.issue_events e WHERE e.issue_id = i.id) ORDER BY id DESC LIMIT 1`
    const { id } = row as { id: string }
    await sql`INSERT INTO factory.planning_gates
      (issue_id, kind, ref, source, created_at, default_answer, answers, outcome, passed_at, defaulted_at, answered_at, answered_by)
      VALUES (${id}, 'owner', ${words}, 'e2e', now() - interval '1 day', 'flag it',
        ${[
          { answer: 'flag it', does: 'it ships dark' },
          { answer: 'no flag', does: 'it ships' },
        ]}, 'flag it', now(), now() - interval '1 minute', now(), 'factory')`
    return id
  })
  return { words, issue }
}

/**
 * A record written straight into the database sends no change, and the server answers a poll from what it kept for as long as
 * a test may take: the page asks this one read without the poll header, so it is made anew.
 */
async function openWith(page: Page, path: string, words: string): Promise<void> {
  await page.route('**/v1/settled', async (route) => {
    const { 'x-factory-poll': _poll, ...headers } = route.request().headers()
    await route.continue({ headers })
  })
  await page.goto(path)
  await expect(page.getByTestId('settled-row').filter({ hasText: words })).toBeVisible()
}

const dropGate = (words: string) => inDb((sql) => sql`DELETE FROM factory.planning_gates WHERE ref = ${words}`)

test('a matter that closed itself comes back with his words, and is stored once', async ({ page, apiUrl }) => {
  const { id, words } = await closedByCheck()
  await openWith(page, '/yours', words)
  const row = settledRow(page, words)
  await expect(row).toContainText('The battery reads 100 %.')
  await row.getByRole('button', { name: 'Still needed' }).click()
  await row.getByRole('textbox', { name: 'Your words' }).fill('It still beeps')
  await row.getByRole('button', { name: 'Bring it back' }).click()
  await expect(row).toContainText('Back on your list.')
  await expect(row.getByRole('button', { name: 'Still needed' })).toHaveCount(0)
  await expect.poll(async () => (await yours(apiUrl)).matters.filter((m) => m.act.includes(words)).length).toBe(1)

  // a second page that still shows the old line: the press is refused and nothing is stored twice
  await page.reload()
  await expect(settledRow(page, words).getByRole('button', { name: 'Still needed' })).toHaveCount(0)
  const returns = await inDb((sql) => sql`SELECT count(*)::int AS n FROM factory.errands WHERE returns = ${id}`)
  expect(returns[0]).toMatchObject({ n: 1 })
})

test('a default is changed from its row', async ({ page }) => {
  const { words } = await defaultedGate()
  try {
    await openWith(page, '/yours', words)
    const row = settledRow(page, words)
    await row.getByRole('button', { name: 'Undo' }).click()
    const sent = page.waitForResponse((reply) => reply.url().includes('/v1/gates/'))
    await row.getByRole('button', { name: 'no flag' }).click()
    // the row says one sentence for every refusal: the reply itself names which one it was
    const reply = await sent
    expect(reply.status(), await reply.text()).toBe(200)
    await expect(row).toContainText('Changed to no flag. The agent takes the other way.')
    const [gate] = await inDb(
      (sql) => sql`SELECT outcome, answered_by FROM factory.planning_gates WHERE ref = ${words}`,
    )
    expect(gate).toMatchObject({ outcome: 'no flag', answered_by: 'owner' })
    // his answer is no default any more: the line leaves once the page is read anew
    await page.reload()
    await expect(page.getByTestId('settled')).toBeVisible()
    await expect(settledRow(page, words)).toHaveCount(0)
  } finally {
    await dropGate(words)
  }
})

test('a press on a line whose Issue closed meanwhile is refused and said', async ({ page }) => {
  const { words } = await defaultedGate()
  try {
    await openWith(page, '/yours', words)
    const row = settledRow(page, words)
    await row.getByRole('button', { name: 'Undo' }).click()
    await inDb(
      (sql) => sql`UPDATE factory.planning_gates SET issue_id =
        (SELECT id FROM factory.issues WHERE state = 'closed' ORDER BY id LIMIT 1) WHERE ref = ${words}`,
    )
    await row.getByRole('button', { name: 'no flag' }).click()
    await expect(row).toContainText(/closed/i)
    await expect(row.getByRole('button', { name: 'Undo' })).toHaveCount(0)
  } finally {
    await dropGate(words)
  }
})

test('the Overview counts what was settled and leads to it', async ({ page }) => {
  const { words } = await closedByCheck()
  await openWith(page, '/yours', words)
  await page.goto('/')
  await page.getByRole('link', { name: /settled without you$/ }).click()
  await expect(page).toHaveURL(/\/yours#settled$/)
  await expect(settledRow(page, words)).toBeVisible()
})

test('a week with nothing settled is one line', async ({ page }) => {
  await page.route('**/v1/settled', async (route) =>
    route.fulfill({ json: { asOf: new Date().toISOString(), days: 7, entries: [], omitted: 0 } }),
  )
  await page.goto('/yours')
  await expect(page.getByText('Nothing was settled for you.')).toBeVisible()
})

test('the sitting: one matter after the other, one ended by its check, one skipped, one done, and a reload keeps its place', async ({
  page,
  apiUrl,
}) => {
  test.setTimeout(120_000)
  const flag = join(tmpdir(), `sitting-done-${Date.now()}`)
  const first = await ask(apiUrl, 'Plug in the dock', { where: 'macbook', minutes: 2, doneWhen: `test -f ${flag}` })
  // each names a way to be done, so all three end the same way and stand in the order they were asked
  // a check of its own each: two requests with one check are one Errand
  const open = (name: string) => ({ where: 'macbook', minutes: 3, doneWhen: `test -f ${flag}-${name}` })
  const second = await ask(apiUrl, 'Sign the installer', open('second'))
  const third = await ask(apiUrl, 'Seed the vault', open('third'))
  const mine = [first, second, third].map((one) => one.act)

  await page.goto('/yours')
  await page.getByRole('link', { name: 'Do them now' }).click()
  const sitting = page.getByTestId('sitting')
  const heading = sitting.getByTestId('matter').getByRole('heading', { level: 2 })
  const press = (name: string) => sitting.getByRole('button', { name, exact: true }).click()
  await expect(sitting.getByText(/^1 of \d+/)).toBeVisible()
  // what other tests left at the MacBook comes first: skipped, it stays on the list
  while (!mine.includes((await heading.textContent()) ?? '')) {
    const before = await heading.textContent()
    await press('Skip')
    await expect(heading).not.toHaveText(before ?? '')
  }

  await expect(heading).toHaveText(first.act)
  await writeFile(flag, '')
  // its check runs every 20 seconds while it is open: the proof stands, then the next comes
  await expect(sitting.getByTestId('sitting-proof')).toBeVisible({ timeout: 40_000 })
  await expect(heading).toHaveText(second.act, { timeout: 10_000 })
  await rm(flag, { force: true })

  await page.reload()
  await expect(heading).toHaveText(second.act)
  await press('Skip')
  await expect(heading).toHaveText(third.act)
  await press('It is done')
  // its check does not see it done, so it stays: he closes it anyway
  await press('Close it anyway')
  await expect(sitting.getByTestId('sitting-end')).toContainText('Two things done', { timeout: 15_000 })
  await expect(sitting.getByTestId('sitting-end')).not.toContainText('Three things done')
  await expect(sitting.getByTestId('sitting-end')).toContainText('still on your list')
  expect((await errandOf(apiUrl, second.id)).doneAt).toBeNull()

  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/\/yours$/)
  await page.goto('/yours/sitting')
  await expect(sitting.getByText(/^1 of \d+/)).toBeVisible()
})

test('on a phone the sitting is the list with what needs the MacBook open', async ({ page, apiUrl }) => {
  const { act } = await ask(apiUrl, 'Restart the dock', { where: 'macbook', minutes: 2 })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/yours/sitting')
  await expect(page.getByTestId('sitting')).toHaveCount(0)
  await expect(list(page).getByRole('link', { name: new RegExp(act) })).toBeVisible()
})
