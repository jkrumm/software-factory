import { join } from 'node:path'
import type { Page, Route } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'
import { EXTERNAL_URL, REVIEW_QUOTE, type SeededArtifacts } from './seed-artifacts.ts'

/**
 * Reviewing an artifact (Issue 966), at 1800x1200 against the seeded server: a comment shows at once and survives a slow or
 * failed write, a click on a highlight opens its comment, links work (inside the frame too), the table of contents follows
 * the reader, and every verdict says what it does. The Spec `review` is long, with one link of each kind; `links` is an
 * HTML Report with the same.
 */
test.describe.configure({ mode: 'serial' })

const seeded = (): SeededArtifacts => JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts
const OUT = join(import.meta.dir, 'out', 'screenshots')

const comments = (page: Page) => page.getByRole('complementary', { name: 'Comments' })
const card = (page: Page, text: string) => comments(page).getByRole('listitem').filter({ hasText: text })
const contents = (page: Page) => page.getByRole('navigation', { name: 'Contents' })

/** Selects the first text node that contains `text`, in the page. */
const SELECT = (text: string) => `(() => {
  const walker = document.createTreeWalker(document.querySelector('.artifact-prose'), NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.data.indexOf(${JSON.stringify(text)})
    if (at === -1) continue
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + ${JSON.stringify(text)}.length)
    node.parentElement.scrollIntoView({ block: 'center' })
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    return true
  }
  return false
})()`

/** The scroll container of the document in the page: the nearest ancestor of the prose that scrolls on its own. */
const SCROLLER = `(() => {
  for (let el = document.querySelector('.artifact-prose').parentElement; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight) return el
  }
  return document.scrollingElement
})()`

const annotations = (apiUrl: string, id: string, passages: Array<[quote: string, comment: string, path: string]>) =>
  passages.reduce(
    (done, [quote, comment, path]) =>
      done.then(() => api(apiUrl, `/v1/artifacts/${id}/annotations`, { revision: 1, quote, path, comment })),
    Promise.resolve<unknown>(undefined),
  )

const ANNOTATIONS = '**/v1/artifacts/*/annotations'

// these tests hold the writes with page.route, which a service worker that has taken the page over answers around
test.use({ serviceWorkers: 'block' })

// "At once" is an order, never a time: the write is held until the test lets it go, so what shows while it is held did not
// wait for it. A bound in milliseconds measures the runner's CPU (the render and the frame after a click scale with it).
test('a comment shows at once while the write is held, and is kept when the write fails', async ({ page, apiUrl }) => {
  const { review } = seeded()
  await page.goto(`/artifacts/${review}`)
  await expect(page.locator('main header').getByRole('heading', { level: 2, name: 'Weather rollout' })).toBeVisible()

  let sent = 0
  const write = Promise.withResolvers<void>()
  await page.route(ANNOTATIONS, async (route: Route) => {
    if (route.request().method() !== 'POST') return route.continue()
    sent += 1
    await write.promise
    return route.continue()
  })
  await page.evaluate(SELECT(REVIEW_QUOTE))
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  const composer = page.getByRole('form', { name: 'Comment on the selection' })
  await expect(composer.getByRole('textbox', { name: 'Comment' })).toBeFocused()
  await composer.getByRole('textbox', { name: 'Comment' }).fill('Ten minutes is long for a storm.')
  await composer.getByRole('button', { name: 'Add comment' }).click()
  const mine = card(page, 'Ten minutes is long for a storm.')
  await expect(mine).toContainText('Sending')
  // its id is the server's only once it is read back: a click now would open a card that closes by itself then
  await expect(mine.getByRole('button')).toHaveCount(0)
  // painted in the document too, and the box is gone
  await expect
    .poll(() => page.evaluate("[...(CSS.highlights.get('annotation') ?? [])].map((range) => range.toString())"))
    .toContain(REVIEW_QUOTE)
  await expect(composer).toBeHidden()
  await expect(mine).toContainText('Sending')
  write.resolve()
  await expect(mine).not.toContainText('Sending')
  expect(sent).toBe(1)
  await mine.getByRole('button').first().click()
  await expect(mine).toHaveAttribute('aria-current', 'true')
  await expect
    .poll(async () =>
      (await api<{ annotations: { comment: string }[] }>(apiUrl, `/v1/artifacts/${review}`)).annotations.map(
        (a) => a.comment,
      ),
    )
    .toContain('Ten minutes is long for a storm.')
  await page.unroute(ANNOTATIONS)

  // a write that fails keeps the words, says so, and goes through on retry
  let attempts = 0
  await page.route(ANNOTATIONS, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    attempts += 1
    return attempts === 1 ? route.abort('failed') : route.continue()
  })
  await page.getByRole('button', { name: 'What you can do' }).click()
  await page.getByRole('menuitem', { name: 'Comment on the whole document' }).click()
  const general = page.getByRole('textbox', { name: 'General comment' })
  await general.fill('Who owns the cache?')
  await page.getByRole('button', { name: 'Add general comment' }).click()
  await expect(general).toHaveValue('')
  const lost = card(page, 'Who owns the cache?')
  await expect(lost).toBeVisible()
  await expect(lost.getByRole('alert')).toContainText('Could not send')
  await expect(lost.getByRole('button', { name: 'Retry' })).toBeVisible()
  await lost.getByRole('button', { name: 'Retry' }).click()
  await expect(lost.getByRole('alert')).toHaveCount(0)
  await expect
    .poll(async () =>
      (await api<{ annotations: { comment: string }[] }>(apiUrl, `/v1/artifacts/${review}`)).annotations.map(
        (a) => a.comment,
      ),
    )
    .toContain('Who owns the cache?')
  expect(attempts).toBe(2)
  await page.unroute(ANNOTATIONS)
})

test('edit and delete show at once too, and a failed delete comes back with a retry', async ({ page, apiUrl }) => {
  const { review } = seeded()
  await annotations(apiUrl, review, [
    ['Paragraph 1 on the options', 'An edit to make.', 'Weather rollout > Options'],
    ['Paragraph 1 on the proof', 'A comment to delete.', 'Weather rollout > Proof'],
  ])
  await page.goto(`/artifacts/${review}`)
  await expect(card(page, 'An edit to make.')).toBeVisible()

  const slow = '**/v1/artifacts/*/annotations/*'
  const write = Promise.withResolvers<void>()
  await page.route(slow, async (route) => {
    if (route.request().method() === 'PATCH') await write.promise
    return route.continue()
  })
  const edited = card(page, 'An edit to make.')
  await edited.getByRole('button', { name: 'Edit comment' }).click()
  const form = comments(page).getByRole('form', { name: 'Edit comment' })
  await form.getByRole('textbox', { name: 'Comment' }).fill('Edited, and shown before the server knows.')
  await form.getByRole('button', { name: 'Save' }).click()
  const now = card(page, 'Edited, and shown before the server knows.')
  await expect(now).toContainText('Sending')
  write.resolve()
  await expect(now).not.toContainText('Sending')
  await page.unroute(slow)

  // the delete fails once: the card leaves at once and comes back with its reason
  let tries = 0
  await page.route(slow, (route) => {
    if (route.request().method() !== 'DELETE') return route.continue()
    tries += 1
    return tries === 1 ? route.abort('failed') : route.continue()
  })
  const doomed = card(page, 'A comment to delete.')
  await doomed.getByRole('button', { name: 'Delete comment' }).click()
  await doomed.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(doomed.getByRole('alert')).toContainText('Could not delete')
  await doomed.getByRole('button', { name: 'Retry' }).click()
  await expect(doomed).toHaveCount(0)
  expect(tries).toBe(2)
  await page.unroute(slow)
})

// a card shown before its place is known slides there, and a press on one of its buttons is lost on the way
test('on a load a card is first seen where it stays', async ({ page, apiUrl }) => {
  const { review } = seeded()
  await annotations(apiUrl, review, [['Paragraph 1 on the rollout', 'Placed at once.', 'Weather rollout > Rollout']])
  // every height the card is seen at in its column, frame by frame from the start (the page above it may still settle)
  await page.addInitScript(`(() => {
    window.seenAt = new Set()
    const look = () => {
      for (const card of document.querySelectorAll('[data-mark-card]'))
        if (card.textContent.includes('Placed at once.') && getComputedStyle(card).visibility === 'visible')
          window.seenAt.add(card.offsetTop)
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })()`)
  // the web fonts arrive late, as on a cold load: they move the text under a card that was placed before them, and later
  // than a second, so a card that shows before it has its place is seen too
  await page.route(/\.woff2/, async (route) => {
    await new Promise((done) => setTimeout(done, 1500))
    await route.continue()
  })
  await page.goto(`/artifacts/${review}`)
  await expect(card(page, 'Placed at once.')).toBeVisible()
  // as long as the slide takes and more: nothing to wait on where nothing moves
  await page.evaluate('new Promise((done) => setTimeout(done, 1500))')
  expect(await page.evaluate('window.seenAt.size')).toBe(1)
  await card(page, 'Placed at once.').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(OUT, '..', 'look', 'cards-placed.png'), animations: 'disabled' })
})

test('a click on a highlight opens its comment in edit mode and brings it into view', async ({ page, apiUrl }) => {
  const { review } = seeded()
  // enough comments that the last one is below the fold of the comments column
  const quotes = [
    'Paragraph 2 on the context',
    'Paragraph 3 on the context',
    'Paragraph 4 on the context',
    'Paragraph 2 on the options',
    'Paragraph 3 on the options',
    'Paragraph 4 on the options',
    'Paragraph 2 on the risks',
    'Paragraph 3 on the risks',
    'Paragraph 2 on the proof',
    'Paragraph 3 on the proof',
    'Paragraph 2 on the rollout',
    'Paragraph 3 on the rollout',
    'Paragraph 4 on the open questions',
  ]
  await annotations(
    apiUrl,
    review,
    quotes.map((quote, i): [string, string, string] => [
      quote,
      `Seeded comment ${i + 1}.`,
      'Weather rollout > Options',
    ]),
  )
  await page.goto(`/artifacts/${review}`)
  const last = card(page, 'Seeded comment 13.')
  await expect(last).toBeVisible()
  await expect(last).not.toBeInViewport()

  // bring the passage under the pointer and click it
  await page.evaluate(`(() => {
    const [range] = [...CSS.highlights.get('annotation')].filter((r) => r.toString() === ${JSON.stringify(quotes.at(-1))})
    range.startContainer.parentElement.scrollIntoView({ block: 'center' })
  })()`)
  const point = await page.evaluate(`(() => {
    const [range] = [...CSS.highlights.get('annotation')].filter((r) => r.toString() === ${JSON.stringify(quotes.at(-1))})
    const r = range.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })()`)
  const { x, y } = point as { x: number; y: number }
  await expect
    .poll(() => page.evaluate(`document.querySelector('.artifact-prose').parentElement.style.cursor`))
    .toBe('')
  await page.mouse.move(x, y)
  await expect
    .poll(() => page.evaluate(`document.querySelector('.artifact-prose').parentElement.style.cursor`))
    .toBe('pointer')
  await page.mouse.click(x, y)

  const form = comments(page).getByRole('form', { name: 'Edit comment' })
  await expect(form).toBeVisible()
  await expect(form.getByRole('textbox', { name: 'Comment' })).toHaveValue('Seeded comment 13.')
  await expect(form.getByRole('textbox', { name: 'Comment' })).toBeFocused()
  await expect(form).toBeInViewport()
  // the passage is painted as the one in focus, and the document did not jump away from it
  await expect
    .poll(() => page.evaluate("[...(CSS.highlights.get('annotation-active') ?? [])].map((range) => range.toString())"))
    .toEqual([quotes.at(-1)])
  await page.keyboard.press('Escape')
  await expect(form).toBeHidden()

  // and the other way: a click on a card brings its passage to the middle of the document
  await card(page, 'Seeded comment 1.').getByRole('button').first().click()
  await expect
    .poll(() =>
      page.evaluate(`(() => {
        const [range] = [...CSS.highlights.get('annotation-active')]
        const r = range.getBoundingClientRect()
        return r.top > 0 && r.bottom < innerHeight
      })()`),
    )
    .toBe(true)
})

test('a general comment, an inline edit and a verdict note survive the pane switching between side by side and stacked', async ({
  page,
  apiUrl,
}) => {
  const { review } = seeded()
  await annotations(apiUrl, review, [
    ['Paragraph 1 on the options', 'A comment kept through a resize.', 'Weather rollout > Options'],
  ])
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto(`/artifacts/${review}`)
  await expect(card(page, 'A comment kept through a resize.')).toBeVisible()

  await page.getByRole('button', { name: 'What you can do' }).click()
  await page.getByRole('menuitem', { name: 'Comment on the whole document' }).click()
  await page.getByRole('textbox', { name: 'General comment' }).fill('A general draft, not sent.')
  await card(page, 'A comment kept through a resize.').getByRole('button', { name: 'Edit comment' }).click()
  await comments(page)
    .getByRole('form', { name: 'Edit comment' })
    .getByRole('textbox', { name: 'Comment' })
    .fill('An edit, not saved.')
  await page.getByRole('button', { name: 'Give your verdict' }).click()
  await page.getByRole('textbox', { name: 'Verdict note' }).fill('A note, not sent.')

  // 1280 keeps the panes side by side; 900 stacks them (the window class below 1024 px); back again builds them anew
  for (const size of [
    { width: 1280, height: 900 },
    { width: 900, height: 1200 },
    { width: 1800, height: 1200 },
  ]) {
    await page.setViewportSize(size)
    await expect(page.getByRole('textbox', { name: 'General comment' })).toHaveValue('A general draft, not sent.')
    // in the margin, or on the card from below where the document is too narrow for one
    await expect(
      page.getByRole('form', { name: 'Edit comment' }).getByRole('textbox', { name: 'Comment' }),
    ).toHaveValue('An edit, not saved.')
    await expect(page.getByRole('textbox', { name: 'Verdict note' })).toHaveValue('A note, not sent.')
  }
  // nothing was sent by the way
  const sent = await api<{ annotations: { comment: string }[] }>(apiUrl, `/v1/artifacts/${review}`)
  expect(sent.annotations.map((a) => a.comment)).not.toContain('A general draft, not sent.')
})

test('three verdicts, each says what it does to the lead in its tooltip, and nothing is printed under them', async ({
  page,
}) => {
  const { review } = seeded()
  await page.goto(`/artifacts/${review}`)
  await page.getByRole('button', { name: 'Give your verdict' }).click()
  const group = page.getByRole('group', { name: 'Verdict' })
  for (const [name, line] of [
    ['Looks good', 'The lead builds and applies your note and comments.'],
    ['Changes', 'The lead revises and resubmits before building.'],
    ['No longer applies', 'The lead drops this artifact and goes on.'],
  ] as const) {
    const button = group.getByRole('button', { name })
    await expect(button).toBeVisible()
    await expect(button).toHaveAccessibleDescription(line)
    await button.hover()
    await expect(page.locator('[data-slot="tooltip-content"]').filter({ hasText: line })).toBeVisible()
    await page.mouse.move(0, 0)
  }
  await expect(group.getByRole('button')).toHaveCount(3)
  await expect(group.getByRole('button', { name: 'With notes' })).toHaveCount(0)
  await expect(page.getByText('taste pass')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'What Taste pass means' })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Verdict note' })).toHaveAttribute(
    'placeholder',
    'A note for the lead (needed for Changes)',
  )
})

test('links in Markdown: an anchor scrolls the document, a web link opens a tab, a Console link opens its page', async ({
  page,
  context,
}) => {
  const { review, spec } = seeded()
  await context.route(EXTERNAL_URL, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>WeatherOrb V2</title>' }),
  )
  await page.goto(`/artifacts/${review}`)
  const prose = page.locator('.artifact-prose')

  const risks = prose.locator('h2#risks')
  await expect(risks).toBeAttached()
  await expect(risks).not.toBeInViewport()
  await prose.getByRole('link', { name: 'the risks' }).click()
  await expect(risks).toBeInViewport()
  await expect
    .poll(() =>
      page.evaluate(
        `document.querySelector('#risks').getBoundingClientRect().top - ${SCROLLER}.getBoundingClientRect().top < 80`,
      ),
    )
    .toBe(true)
  expect(new URL(page.url()).hash).toBe('')
  await page.evaluate(`${SCROLLER}.scrollTo(0, 0)`)

  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    prose.getByRole('link', { name: 'WeatherOrb V2' }).click(),
  ])
  await tab.waitForLoadState()
  expect(tab.url()).toBe(EXTERNAL_URL)
  expect(await tab.evaluate('window.opener')).toBeNull()
  await tab.close()

  // a link with no destination here is not a link
  await expect(prose.getByRole('link', { name: 'vault note' })).toHaveCount(0)
  await expect(prose.locator('span[title^="No page for"]', { hasText: 'vault note' })).toBeVisible()

  await prose.getByRole('link', { name: 'storage spec' }).click()
  await expect(page).toHaveURL(new RegExp(`/artifacts/${spec}$`))
  await expect(page.getByRole('heading', { level: 2, name: 'The storage spec' })).toBeVisible()
})

test('links in an HTML artifact work through the page: the frame has no network', async ({ page, context }) => {
  const { links } = seeded()
  await context.route(EXTERNAL_URL, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>WeatherOrb V2</title>' }),
  )
  await page.goto(`/artifacts/${links}`)
  const frame = page.frameLocator('iframe[title="Artifact"]')
  await expect(frame.getByRole('heading', { level: 1, name: 'Link report' })).toBeVisible()
  const origin = page.url()
  const inner = page.frames().find((f) => f.url().endsWith('/frame.html'))
  if (!inner) throw new Error('no frame')
  await expect.poll(() => inner.evaluate('scrollY')).toBe(0)

  // The artifact's own script can post what it likes: a link message with no click behind it goes nowhere. Playwright's
  // evaluate counts as a gesture, so the script posts after the transient activation (5 s) has run out.
  let opened = 0
  context.on('page', () => (opened += 1))
  // counts the link messages that reach the page; added after the page's own listener, so it runs once that has answered
  await page.evaluate(
    "window.linkMessages = 0; addEventListener('message', (event) => { if (event.data?.type === 'factory.link') window.linkMessages += 1 })",
  )
  const sameOrigin = `${new URL(page.url()).origin}/issues/1`
  await inner.evaluate(
    `setTimeout(() => { parent.postMessage({ type: 'factory.link', href: ${JSON.stringify(EXTERNAL_URL)} }, '*'); parent.postMessage({ type: 'factory.link', href: ${JSON.stringify(sameOrigin)} }, '*') }, 5500)`,
  )
  // waitForFunction polls inside the page: a poll by evaluate would be a gesture and renew the activation under test
  await page.waitForFunction(() => (window as unknown as { linkMessages: number }).linkMessages === 2, undefined, {
    timeout: 15_000,
  })
  expect(opened).toBe(0)
  expect(page.url()).toBe(origin)

  const [tab] = await Promise.all([context.waitForEvent('page'), frame.locator('#external').click()])
  await tab.waitForLoadState()
  expect(tab.url()).toBe(EXTERNAL_URL)
  expect(await tab.evaluate('window.opener')).toBeNull()
  await tab.close()
  expect(page.url()).toBe(origin)

  await frame.locator('#anchor').click()
  await expect.poll(() => inner.evaluate('scrollY')).toBeGreaterThan(600)
  expect(page.url()).toBe(origin)

  await frame.locator('#page').click()
  await expect(page).toHaveURL(/\/issues\/1$/)
})

test('the contents list the headings, mark the section in view while scrolling, and jump', async ({ page }) => {
  const { review } = seeded()
  await page.goto(`/artifacts/${review}`)
  const nav = contents(page)
  await expect(nav).toBeVisible()
  const names = [
    'Weather rollout',
    'Build',
    'Decided',
    'Context',
    'Options',
    'Risks',
    'Proof',
    'Rollout',
    'Open questions',
  ]
  for (const name of names) await expect(nav.getByRole('button', { name, exact: true })).toBeVisible()
  const current = nav.locator('[aria-current="location"]')
  await expect(current).toHaveText('Weather rollout')

  // Contents stands at the left, the comments in the margin at the right of the text
  const [t, c] = [await nav.boundingBox(), await comments(page).boundingBox()]
  if (!t || !c) throw new Error('no boxes')
  expect(c.x).toBeGreaterThanOrEqual(t.x + t.width - 1)

  // scrolling the document moves the mark
  await page.evaluate(
    `(() => { const top = ${SCROLLER}.getBoundingClientRect().top; ${SCROLLER}.scrollTop += document.querySelector('#proof').getBoundingClientRect().top - top - 8 })()`,
  )
  await expect(current).toHaveText('Proof')
  await page.evaluate(`${SCROLLER}.scrollTo(0, 0)`)
  await expect(current).toHaveText('Weather rollout')

  // a click on an entry scrolls to its heading, and the mark follows
  await nav.getByRole('button', { name: 'Open questions', exact: true }).click()
  await expect(page.locator('h2#open-questions')).toBeInViewport()
  await expect(current).toHaveText('Open questions')

  await page.screenshot({ path: join(OUT, 'review-after-xl.png'), animations: 'disabled' })
})

test('the contents of an HTML artifact follow the frame, and jump in it', async ({ page }) => {
  const { links } = seeded()
  await page.goto(`/artifacts/${links}`)
  const nav = contents(page)
  await expect(nav.getByRole('button', { name: 'Later', exact: true })).toBeVisible()
  const current = nav.locator('[aria-current="location"]')
  await expect(current).toHaveText('Link report')
  await nav.getByRole('button', { name: 'Later', exact: true }).click()
  await expect(current).toHaveText('Later')
  const inner = page.frames().find((f) => f.url().endsWith('/frame.html'))
  if (!inner) throw new Error('no frame')
  await expect.poll(() => inner.evaluate('scrollY')).toBeGreaterThan(600)
  await inner.evaluate('scrollTo(0, 0)')
  await expect(current).toHaveText('Link report')
})

test('in a pane under 900 px the passage carries its number, its card comes from below, and the contents stand in the menu', async ({
  page,
  apiUrl,
}) => {
  const { review } = seeded()
  await annotations(apiUrl, review, [
    ['Paragraph 1 on the options', 'Said in a narrow pane.', 'Weather rollout > Options'],
  ])
  await page.setViewportSize({ width: 940, height: 900 })
  await page.goto(`/artifacts/${review}`)
  await expect(page.getByRole('navigation', { name: 'Contents' })).toHaveCount(0)
  // no margin: the number stands at the passage, and the card opens under it
  const sheet = page.getByRole('dialog', { name: 'Comment', exact: true })
  await expect(sheet).toBeHidden()
  // numbers follow writing order, and this comment is the newest
  const pins = page.getByRole('button', { name: /^Comment \d+$/ })
  await expect(pins.first()).toBeVisible()
  const newest = Math.max(...(await pins.allTextContents()).flatMap((text) => text.split(/\D+/).map(Number)))
  await page.getByRole('button', { name: `Comment ${newest}`, exact: true }).click()
  await expect(sheet).toContainText('Said in a narrow pane.')
  await sheet.getByRole('button', { name: 'Close comment' }).click()
  await expect(sheet).toBeHidden()
  // the block above the document scrolls with it, so it never takes the document's room
  await expect(
    page.locator('[data-scroll-restoration-id="artifact-document"]').getByRole('complementary'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'What you can do' }).click()
  await page.getByRole('menuitem', { name: 'Contents' }).click()
  await page.getByRole('menuitem', { name: 'Proof', exact: true }).click()
  await expect(page.locator('h2#proof')).toBeInViewport()
})
