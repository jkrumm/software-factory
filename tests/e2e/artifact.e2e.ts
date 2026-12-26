import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { readState, statePathOf } from '../scenarios/fakes/hc-state.ts'
import { sessionOf } from '../scenarios/flow.ts'
import { api } from './seed.ts'
import { DROPPED, KEPT, SPEC_QUOTE, TARGET, type SeededArtifacts } from './seed-artifacts.ts'

const seeded = (): SeededArtifacts => JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts

interface Detail {
  artifact: { title: string; issueId: string; revisions: { n: number }[] }
  annotations: {
    id: string
    quote: string
    path: string | null
    comment: string
    revision: number
    editedAt: string | null
    disposition: { disposition: string; note: string; at: string } | null
    now: { how: string } | null
  }[]
  unanchored: { quote: string; path: string | null; comment: string }[]
  verdicts: { revision: number; verdict: string; note: string | null }[]
}
const detail = (apiUrl: string, id: string, revision?: number) =>
  api<Detail>(apiUrl, `/v1/artifacts/${id}${revision ? `?revision=${revision}` : ''}`)

/** Selects the text of the first text node that contains `text`, in a page or a frame. */
const SELECT = (text: string) => `(() => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.data.indexOf(${JSON.stringify(text)})
    if (at === -1) continue
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + ${JSON.stringify(text)}.length)
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    return true
  }
  return false
})()`

/** The first selection's rect in the viewport of a page or a frame. */
const RECT = `(() => { const r = getSelection().getRangeAt(0).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left } })()`

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })

test('a Markdown Spec: mark text, comment, see it listed and highlighted, then a verdict the API records', async ({
  page,
  apiUrl,
}) => {
  const { spec } = seeded()
  await page.goto(`/artifacts/${spec}`)
  await expect(page.getByRole('heading', { level: 1, name: 'The storage spec' })).toBeVisible()
  const header = page.locator('main header').filter({ hasText: 'Revision' })
  await expect(header).toContainText('Spec')
  await expect(header).toContainText('written ')
  await expect(header.getByRole('button', { name: 'Give your verdict' })).toBeVisible()
  // the Issue it belongs to is a link back, by number
  await expect(header.getByRole('link', { name: /^Issue \d+/ })).toBeVisible()
  expect(await page.locator('body').innerText()).not.toMatch(/artifact_|issue_\d+|lead-\d+|#\d+/)

  // Escape cancels the box, and the same passage can be chosen again
  await page.evaluate(SELECT(SPEC_QUOTE))
  const composer = page.getByRole('form', { name: 'Comment on the selection' })
  await expect(composer).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(composer).toBeHidden()
  await expect.poll(() => page.evaluate('getSelection().isCollapsed')).toBe(true)

  // The document is centred in the column left of the comments panel, its prose capped near 76ch.
  const column = await region(page, 'Revision 1').boundingBox()
  const prose = await page.locator('.artifact-prose').boundingBox()
  if (!column || !prose) throw new Error('no boxes')
  expect(Math.abs(prose.x + prose.width / 2 - (column.x + column.width / 2))).toBeLessThanOrEqual(2)
  expect(prose.width).toBeLessThanOrEqual(76 * 11)

  // The box opens beside the selection, just below it on its left edge, and the passage stays painted while it is open.
  await page.evaluate(SELECT(SPEC_QUOTE))
  const passage = await page.evaluate<{ top: number; bottom: number; left: number }>(RECT)
  await expect(composer).toBeVisible()
  await expect(composer).toContainText(SPEC_QUOTE)
  // the popover that holds the form hangs from the passage
  const box = await page.getByRole('dialog', { name: 'Comment on the selection' }).boundingBox()
  if (!box) throw new Error('no box')
  expect(box.y).toBeGreaterThanOrEqual(passage.bottom)
  expect(box.y).toBeLessThanOrEqual(passage.bottom + 24)
  expect(Math.abs(box.x - passage.left)).toBeLessThanOrEqual(2)
  await expect(composer.getByRole('textbox', { name: 'Comment' })).toBeFocused()
  await expect
    .poll(() => page.evaluate("[...(CSS.highlights.get('annotation-pending') ?? [])].map((range) => range.toString())"))
    .toEqual([SPEC_QUOTE])
  await composer.getByRole('textbox', { name: 'Comment' }).fill('Say why not Redis.')
  await composer.getByRole('button', { name: 'Add comment' }).click()

  const listed = region(page, 'On the text')
  await expect(listed).toContainText('Say why not Redis.')
  // the document's own name is not repeated on the card
  await expect(listed).toContainText('Options > Cost')
  await expect(listed).not.toContainText('Queue storage >')
  await expect(composer).toBeHidden()
  await expect
    .poll(() => page.evaluate("[...(CSS.highlights.get('annotation') ?? [])].map((range) => range.toString())"))
    .toEqual([SPEC_QUOTE])
  await expect.poll(() => page.evaluate("CSS.highlights.has('annotation-pending')")).toBe(false)

  // Clicking the comment opens its card and paints its passage as the one in focus; a new selection lets go of it.
  const card = listed.getByRole('listitem').filter({ hasText: 'Say why not Redis.' })
  await card.getByRole('button').first().click()
  await expect(card).toHaveAttribute('aria-current', 'true')
  await expect
    .poll(() => page.evaluate("[...(CSS.highlights.get('annotation-active') ?? [])].map((range) => range.toString())"))
    .toEqual([SPEC_QUOTE])
  await expect(card.getByRole('button', { name: 'Edit comment' })).toHaveCSS('opacity', '1')

  // a second comment, to be deleted
  const second = 'The cost is one more table.'
  await page.evaluate(SELECT(second))
  await expect(composer).toContainText(second)
  await expect(card).not.toHaveAttribute('aria-current', 'true')
  await expect.poll(() => page.evaluate("CSS.highlights.has('annotation-active')")).toBe(false)
  await composer.getByRole('textbox', { name: 'Comment' }).fill('Is one table really the cost?')
  await composer.getByRole('button', { name: 'Add comment' }).click()
  await expect(listed).toContainText('Is one table really the cost?')

  // Edit: only the owner's own comments, in place; Escape keeps the old words; Save shows "edited"
  const item = (text: string) => listed.getByRole('listitem').filter({ hasText: text })
  const mine = item('Say why not Redis.')
  await expect(mine.getByText(/edited/)).toHaveCount(0)
  await mine.getByRole('button', { name: 'Edit comment' }).click()
  const edit = listed.getByRole('form', { name: 'Edit comment' })
  await expect(edit.getByRole('textbox', { name: 'Comment' })).toHaveValue('Say why not Redis.')
  await edit.getByRole('textbox', { name: 'Comment' }).fill('half typed')
  await page.keyboard.press('Escape')
  await expect(edit).toBeHidden()
  await expect(mine).toContainText('Say why not Redis.')
  await mine.getByRole('button', { name: 'Edit comment' }).click()
  // a half-typed edit survives clicking another comment
  await edit.getByRole('textbox', { name: 'Comment' }).fill('Say why not Redis, with the cost.')
  await item('Is one table really the cost?').getByRole('button').first().click()
  await expect(edit.getByRole('textbox', { name: 'Comment' })).toHaveValue('Say why not Redis, with the cost.')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(listed).toContainText('Say why not Redis, with the cost.')
  await expect(listed).toContainText('edited')
  await expect(listed).not.toContainText('half typed')
  const edited = await detail(apiUrl, spec)
  expect(edited.annotations.find((a) => a.quote === SPEC_QUOTE)).toMatchObject({
    comment: 'Say why not Redis, with the cost.',
    editedAt: expect.any(String),
  })
  expect(edited.annotations.find((a) => a.quote === second)?.editedAt).toBeNull()

  // Delete: two steps; "Keep" changes nothing
  const doomed = item('Is one table really the cost?')
  await doomed.getByRole('button', { name: 'Delete comment' }).click()
  await expect(doomed).toContainText('Delete comment?')
  await doomed.getByRole('button', { name: 'Keep' }).click()
  await expect(doomed).not.toContainText('Delete comment?')
  await doomed.getByRole('button', { name: 'Delete comment' }).click()
  await doomed.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(listed).not.toContainText('Is one table really the cost?')
  await expect
    .poll(() => page.evaluate("[...(CSS.highlights.get('annotation') ?? [])].map((range) => range.toString())"))
    .toEqual([SPEC_QUOTE])
  // the owner's delete shows at once and is sent in the background: wait until the server holds it
  await expect.poll(async () => (await detail(apiUrl, spec)).annotations.map((a) => a.quote)).toEqual([SPEC_QUOTE])

  await page.getByRole('textbox', { name: 'General comment' }).fill('Overall: good direction.')
  await page.getByRole('button', { name: 'Add general comment' }).click()
  await expect(region(page, 'General')).toContainText('Overall: good direction.')
  // sent in the background like the others, and the verdict below must not overtake it: a stored comment can be deleted
  await expect(region(page, 'General').getByRole('button', { name: 'Delete comment' })).toHaveCount(1)

  // The verdict is given from the header, in a popover.
  await page.getByRole('button', { name: 'Give your verdict' }).click()
  const verdict = page.getByRole('group', { name: 'Verdict' })
  await verdict.getByRole('button', { name: 'Looks good' }).click()
  await page.getByRole('textbox', { name: 'Verdict note' }).fill('Good, but name the lock.')
  await page.getByRole('button', { name: 'Send verdict' }).click()
  await expect(header).toContainText('Looks good')
  await expect(page.getByRole('button', { name: 'Give your verdict' })).toHaveCount(0)
  // the form's popover is on its way out as the verdict arrives: open the verdict's own once it is gone
  await expect(page.getByRole('textbox', { name: 'Verdict note' })).toHaveCount(0)
  await expect(async () => {
    await page.getByRole('button', { name: 'Your verdict' }).click()
    await expect(page.getByText('Good, but name the lock.')).toBeVisible({ timeout: 2000 })
  }).toPass()
  await page.keyboard.press('Escape')

  // The API holds both, and the Issue moved on: the verdict ends its wait on the Spec.
  const shown = await detail(apiUrl, spec)
  expect(await api(apiUrl, `/v1/issues/${shown.artifact.issueId}`)).toMatchObject({ state: 'working' })
  const all = [...shown.annotations, ...shown.unanchored]
  expect(all).toHaveLength(2)
  expect(all).toContainEqual(
    expect.objectContaining({
      quote: SPEC_QUOTE,
      path: 'Queue storage > Options > Cost',
      comment: 'Say why not Redis, with the cost.',
    }),
  )
  expect(all).toContainEqual(
    expect.objectContaining({ quote: shown.artifact.title, path: 'global', comment: 'Overall: good direction.' }),
  )
  expect(shown.verdicts).toEqual([
    expect.objectContaining({ revision: 1, verdict: 'looks_good', note: 'Good, but name the lock.' }),
  ])

  // The lead hears it: the leads' loop types the owner's verdict into the lead's own terminal, once.
  await api(apiUrl, '/v1/loops/leads/run', {})
  await api(apiUrl, '/v1/loops/leads/run', {})
  const bin = process.env.E2E_WORLD_BIN
  if (!bin) throw new Error('E2E_WORLD_BIN is not set: the global setup starts the world')
  const state = readState(statePathOf(join(bin, 'calls.jsonl')))
  const lead = Object.values(state.terminals).find(
    (terminal) => terminal.labels['factory.key'] === sessionOf(shown.artifact.issueId),
  )
  const heard = (lead?.sent ?? []).filter((text) => text.includes('Good, but name the lock.'))
  expect(heard).toHaveLength(1)
  expect(heard[0]).toContain('Looks good')
  expect(heard[0]).toContain('Apply his 2 open comments')
  // What the lead reads with `factory artifact show` is the detail: the edited words, never the deleted comment.
  const read = await detail(apiUrl, spec)
  const words = [...read.annotations, ...read.unanchored].map((a) => a.comment)
  expect(words).toContain('Say why not Redis, with the cost.')
  expect(words).not.toContain('Say why not Redis.')
  expect(words).not.toContain('Is one table really the cost?')

  // The lead answers the comment: the disposition and its note show under it, and nothing shows under the one it left alone.
  const answered = read.annotations.find((a) => a.quote === SPEC_QUOTE)
  if (!answered) throw new Error('the Spec lost its comment')
  expect(answered.disposition).toBeNull()
  await api(apiUrl, `/v1/artifacts/${spec}/annotations/${answered.id}/reply`, {
    attempt: 1,
    disposition: 'declined',
    note: 'Redis adds a second store to run.',
  })
  expect((await detail(apiUrl, spec)).annotations.find((a) => a.id === answered.id)?.disposition).toMatchObject({
    disposition: 'declined',
    note: 'Redis adds a second store to run.',
  })
  await page.reload()
  const replied = page.getByRole('listitem').filter({ hasText: 'Say why not Redis, with the cost.' })
  await expect(replied.getByTestId('disposition')).toContainText('Declined')
  await expect(replied.getByTestId('disposition')).toContainText('Redis adds a second store to run.')
  await expect(page.getByTestId('disposition')).toHaveCount(1)
})

/** A throwaway server on a free port that counts every request it gets. */
function leakTarget() {
  const hits: string[] = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      hits.push(`${request.method} ${new URL(request.url).pathname}`)
      return new Response('leak', { headers: { 'access-control-allow-origin': '*' } })
    },
  })
  return { hits, url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) }
}

test('the frame document has its own sandboxing policy and the page keeps its own', async ({ request }) => {
  const frame = (await request.get('/frame.html')).headers()['content-security-policy'] ?? ''
  expect(frame).toContain('sandbox allow-scripts')
  expect(frame).toContain("connect-src 'none'")
  expect(frame).not.toContain("default-src 'self'")
  const page = (await request.get('/')).headers()['content-security-policy'] ?? ''
  expect(page).toContain("script-src 'self';")
  expect(page).toContain("frame-src 'self'")
  expect(page).toContain("frame-ancestors 'none'")
  expect(page).not.toContain('sandbox')
})

test.describe('an HTML artifact', () => {
  // page.route does not see a service worker's requests, so the worker is blocked for this one
  test.describe('without the service worker', () => {
    test.use({ serviceWorkers: 'block' })

    test('cannot reach the network or its parent', async ({ page, apiUrl }) => {
      const { report } = seeded()
      const target = leakTarget()
      try {
        // The probe script is seeded with a placeholder; the page gets it with this test's server in its place.
        await page.route(`**/v1/artifacts/${report}*`, async (route) => {
          const response = await route.fetch()
          const body = (await response.json()) as { content: string }
          // also a static meta refresh to the target, one second in: the frame must not follow it
          const refresh = `<meta http-equiv="refresh" content="1;url=${target.url}/refresh">`
          const content = refresh + body.content.replaceAll(TARGET, target.url)
          await route.fulfill({ response, json: { ...body, content } })
        })
        // The probe's document leaves 400 ms after its report, and this one's meta refresh takes it too: a loaded host looks
        // later than that, so the page keeps the report the probe posts to it.
        await page.addInitScript(
          "addEventListener('message', (event) => { if (event.data?.type === 'probe.report') window.probeReport = event.data.report }); window.refused = []; addEventListener('securitypolicyviolation', (event) => window.refused.push(event.blockedURI))",
        )
        await page.goto(`/artifacts/${report}`)
        const reported = () => page.evaluate<string>("window.probeReport ?? ''")
        await expect.poll(reported).toContain('"parent"')
        const result = JSON.parse(await reported()) as Record<string, string>
        expect(result.parent).toBe('SecurityError')
        expect(result.open).toBe('null')
        expect(result.fetch).not.toBe('sent')
        expect(result.xhr).not.toBe('sent')
        expect(result.websocket).not.toBe('sent')
        // the probe then navigates the frame away (and a meta refresh does too): the page refuses it, naming the target's origin,
        // so the attempt has reached the browser's check by then
        await expect.poll(() => page.evaluate<string[]>('window.refused')).toContain(target.url)
        expect(target.hits).toEqual([])
        expect(await detail(apiUrl, report)).toMatchObject({ annotations: [], unanchored: [], verdicts: [] })
      } finally {
        await target.stop()
      }
    })
  })

  test('a selection in the frame reaches the Console and can be commented', async ({ page, apiUrl }) => {
    const { report } = seeded()
    // the frame is a navigation of its own: once the service worker controls the page, it must not answer it with the app shell
    await page.goto('/needs-you')
    await page.evaluate('navigator.serviceWorker.ready.then(() => true)')
    await page.reload()
    await expect.poll(() => page.evaluate('navigator.serviceWorker.controller !== null')).toBe(true)
    await page.goto(`/artifacts/${report}`)
    // The annotator is a script the frame loads after the artifact's text, and a selection made before it listens is never
    // posted. It posts the headings last, so once the Console lists them it listens; nothing is run in the frame before that,
    // where a navigation still under way would destroy it.
    const contents = page.getByRole('navigation', { name: 'Contents' })
    await expect(contents.getByRole('button', { name: 'Launch report' })).toBeVisible()
    const frame = await (await page.locator('iframe[title="Artifact"]').elementHandle())?.contentFrame()
    if (!frame) throw new Error('no frame')
    const claim = 'The probe ships on Friday and nobody pays for it.'
    expect(await frame.evaluate(SELECT(claim))).toBe(true)
    const inFrame = await frame.evaluate<{ top: number; bottom: number }>(RECT)
    const composer = page.getByRole('form', { name: 'Comment on the selection' })
    await expect(composer).toContainText(claim)
    // beside the passage: just below it (the frame's rect plus the frame's own position)
    const frameBox = await page.locator('iframe[title="Artifact"]').boundingBox()
    const box = await composer.boundingBox()
    if (!frameBox || !box) throw new Error('no boxes')
    expect(box.y).toBeGreaterThanOrEqual(frameBox.y + inFrame.bottom - 1)
    expect(box.y).toBeLessThanOrEqual(frameBox.y + inFrame.bottom + 24)
    // the frame fills its pane's height and width: no box, no border
    expect(frameBox.height).toBeGreaterThan(900)
    expect(frameBox.width).toBeGreaterThan(550)
    // cancelled, the same passage can be chosen again
    await composer.getByRole('button', { name: 'Cancel' }).click()
    await expect(composer).toBeHidden()
    await expect.poll(() => frame.evaluate('getSelection().isCollapsed')).toBe(true)
    await expect.poll(() => frame.evaluate(SELECT(claim))).toBe(true)
    await expect(composer).toBeVisible()
    await expect(composer).toContainText(claim)
    await composer.getByRole('textbox', { name: 'Comment' }).fill('Who pays on Saturday?')
    await composer.getByRole('button', { name: 'Add comment' }).click()
    await expect(region(page, 'On the text')).toContainText('Who pays on Saturday?')
    await expect.poll(() => frame.evaluate("CSS.highlights.get('factory')?.size ?? 0")).toBe(1)

    // clicking the comment brings its passage into view and paints it as the one in focus, inside the frame too
    const card = region(page, 'On the text').getByRole('listitem').filter({ hasText: 'Who pays on Saturday?' })
    await card.getByRole('button').first().click()
    await expect(card).toHaveAttribute('aria-current', 'true')
    await expect
      .poll(() => frame.evaluate("[...(CSS.highlights.get('factory-active') ?? [])].map((range) => range.toString())"))
      .toEqual([claim])

    const shown = await detail(apiUrl, report)
    expect(shown.annotations).toEqual([
      expect.objectContaining({ quote: claim, path: 'Launch report > Result', comment: 'Who pays on Saturday?' }),
    ])

    // A passage with inline code, an underscore name, an entity and punctuation anchors as the browser shows it.
    const markup = 'Run make, then check snake_case_name \u00b7 see \u00b7 the notes.'
    await expect(composer).toBeHidden()
    await expect.poll(() => frame.evaluate('getSelection().isCollapsed')).toBe(true)
    await frame.evaluate(
      "(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('markup')); const s = getSelection(); s.removeAllRanges(); s.addRange(r) })()",
    )
    await expect(composer).toContainText(markup)
    await composer.getByRole('textbox', { name: 'Comment' }).fill('Which target?')
    await composer.getByRole('button', { name: 'Add comment' }).click()
    await expect(region(page, 'On the text')).toContainText('Which target?')
    await expect(region(page, 'Unanchored')).toHaveCount(0)
    await expect.poll(() => frame.evaluate("CSS.highlights.get('factory')?.size ?? 0")).toBe(2)
    // the comment shows at once, before its write lands: read the stored side by polling
    await expect.poll(async () => (await detail(apiUrl, report)).annotations.map((a) => a.quote)).toContain(markup)
    expect((await detail(apiUrl, report)).unanchored).toEqual([])
  })

  test('is not written to by a message of its own', async ({ page, apiUrl }) => {
    const { report } = seeded()
    const before = await detail(apiUrl, report)
    await page.goto(`/artifacts/${report}`)
    await expect(page.getByRole('heading', { level: 1, name: 'The launch report' })).toBeVisible()
    // from the page itself, not the frame: not the frame's window, so it is ignored
    // a listener added now runs after the page's own, so the message has been answered when it counts
    await page.evaluate(
      "window.forged = 0; addEventListener('message', (event) => { if (event.data?.quote === 'forged') window.forged += 1 })",
    )
    await page.evaluate(
      "window.postMessage({ type: 'factory.select', quote: 'forged', path: '', rect: { top: 0, bottom: 1, left: 0 } }, '*')",
    )
    await expect.poll(() => page.evaluate('window.forged')).toBe(1)
    await expect(page.getByRole('form', { name: 'Comment on the selection' })).toHaveCount(0)
    expect(await detail(apiUrl, report)).toEqual(before)
  })
})

test('a new revision keeps one anchored comment and resolves the other; compare shows both', async ({
  page,
  apiUrl,
}) => {
  const { revised } = seeded()
  const shown = await detail(apiUrl, revised, 2)
  // the dropped sentence's heading is still there, so its comment stands about there; neither is unanchored
  expect(shown.annotations.map((a) => [a.quote, a.now?.how])).toEqual([
    [KEPT, 'same'],
    [DROPPED, 'heading'],
  ])
  expect(shown.unanchored).toEqual([])

  await page.goto(`/artifacts/${revised}?revision=2`)
  // both comments were made on revision 1: they fold under "Previous revision", marked by what the new text did to them
  await expect(region(page, 'On the text')).toHaveCount(0)
  const previous = region(page, 'Previous revision')
  await expect(previous).toBeHidden()
  await page.getByRole('button', { name: /^Previous revision/ }).click()
  await expect(previous.getByRole('listitem').filter({ hasText: 'Name the lock.' })).toContainText('carried')
  await expect(previous.getByRole('listitem').filter({ hasText: 'Why a minute?' })).toContainText(
    'resolved by revision',
  )
  await expect(previous.getByRole('listitem').filter({ hasText: 'Why a minute?' })).toContainText('About here')
  await expect
    .poll(() => page.evaluate("[...(CSS.highlights.get('annotation') ?? [])].map((range) => range.toString())"))
    .toEqual([KEPT, 'Risk'])
  await expect(region(page, 'Revision 2')).toBeVisible()
  await expect(region(page, 'Revision 2')).not.toContainText(DROPPED)

  await page.goto(`/artifacts/${revised}?revision=1`)
  await expect(region(page, 'On the text')).toContainText('Why a minute?')
  await expect(region(page, 'Revision 1')).toContainText(DROPPED)

  await page.goto(`/artifacts/${revised}?revision=2&compare=1`)
  const left = region(page, 'Revision 2')
  const right = region(page, 'Revision 1')
  await expect(left).toBeVisible()
  await expect(right).toBeVisible()
  await expect(right).toContainText(DROPPED)
  await expect(left).not.toContainText(DROPPED)
  await expect(left).toContainText('A failed row is retried at once.')
  await page.getByRole('button', { name: 'Reading options' }).click()
  await page.getByLabel('Compare with').selectOption('')
  await expect(page).not.toHaveURL(/compare=/)
})

const scrolls = async (page: Page) =>
  page.evaluate<{ scroll: number; client: number }>(
    '({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })',
  )

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the document and its comments stack, nothing scrolls sideways, the comment box hangs from the passage inside the screen', async ({
    page,
  }) => {
    const { shotSpec, shotReport, revised } = seeded()
    for (const path of [
      `/artifacts/${shotSpec}`,
      `/artifacts/${shotReport}`,
      `/artifacts/${revised}?revision=2&compare=1`,
    ]) {
      await page.goto(path)
      await expect(
        page.locator('main header').filter({ hasText: 'Revision' }).getByRole('heading', { level: 1 }),
      ).toBeVisible()
      await networkQuiet(page)
      const widths = await scrolls(page)
      expect(widths.scroll, `${path} scrolls sideways`).toBeLessThanOrEqual(widths.client)
    }
    await page.goto(`/artifacts/${shotSpec}`)
    await expect(
      page.locator('main header').filter({ hasText: 'Revision' }).getByRole('heading', { level: 1 }),
    ).toBeVisible()
    await page.evaluate(SELECT(SPEC_QUOTE))
    const passage = await page.evaluate<{ top: number; bottom: number; left: number }>(RECT)
    const composer = page.getByRole('form', { name: 'Comment on the selection' })
    await expect(composer).toBeVisible()
    const box = await page.getByRole('dialog', { name: 'Comment on the selection' }).boundingBox()
    if (!box) throw new Error('no box')
    // under the passage, or over it where the screen has no room below; never across it
    expect(box.y >= passage.bottom || box.y + box.height <= passage.top).toBe(true)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    await page.keyboard.press('Escape')
    await expect(composer).toBeHidden()
  })
})

test('a triple-click on the last block of a Markdown artifact opens the comment box', async ({ page }) => {
  const { spec } = seeded()
  await page.goto(`/artifacts/${spec}`)
  await expect(page.getByRole('heading', { level: 1, name: 'The storage spec' })).toBeVisible()
  // the last cell of the Spec's table: its triple-click selection runs past the end of the document prose
  await page.getByText('one more service', { exact: true }).click({ clickCount: 3 })
  await expect(page.getByRole('form', { name: 'Comment on the selection' })).toBeVisible()
})
