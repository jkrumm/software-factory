import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { frameOf } from './artifact-frame-of.ts'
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
  await expect(page.getByRole('heading', { level: 2, name: 'The storage spec' })).toBeVisible()
  const header = page.locator('[data-shot="artifact-header"]')
  await expect(header).toContainText('Spec')
  await expect(header).toContainText('written ')
  await expect(header.getByRole('button', { name: 'Give your verdict' })).toBeVisible()
  // the Issue it belongs to is a link back, by number
  await page.getByRole('button', { name: 'What you can do' }).click()
  await expect(page.getByRole('menuitem', { name: /^Open Issue \d+/ })).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await page.locator('body').innerText()).not.toMatch(/artifact_|issue_\d+|lead-\d+|#\d+/)

  // Escape cancels the box, and the same passage can be chosen again
  await page.evaluate(SELECT(SPEC_QUOTE))
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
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
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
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

  const listed = page.getByRole('complementary', { name: 'Comments' })
  await expect(listed).toContainText('Say why not Redis.')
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
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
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

  await page.getByRole('button', { name: 'What you can do' }).click()
  await page.getByRole('menuitem', { name: 'Comment on the whole document' }).click()
  await page.getByRole('textbox', { name: 'General comment' }).fill('Overall: good direction.')
  await page.getByRole('button', { name: 'Add general comment' }).click()
  await expect(page.getByRole('complementary', { name: 'Comments' })).toContainText('Overall: good direction.')
  // sent in the background like the others, and the verdict below must not overtake it: a stored comment can be deleted
  const general = page
    .getByRole('complementary', { name: 'Comments' })
    .getByRole('listitem')
    .filter({ hasText: 'Overall: good direction.' })
  await expect(general.getByRole('button', { name: 'Delete comment' })).toHaveCount(1)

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
  await expect(replied.getByTestId('mark-state')).toHaveText('No')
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
    await page.goto('/yours')
    await page.evaluate('navigator.serviceWorker.ready.then(() => true)')
    await page.reload()
    await expect.poll(() => page.evaluate('navigator.serviceWorker.controller !== null')).toBe(true)
    await page.goto(`/artifacts/${report}`)
    // The annotator is a script the frame loads after the artifact's text, and a selection made before it listens is never
    // posted. It posts the headings last, so once the Console lists them it listens; nothing is run in the frame before that,
    // where a navigation still under way would destroy it.
    const contents = page.getByRole('navigation', { name: 'Contents' })
    await expect(contents.getByRole('button', { name: 'Launch report' })).toBeVisible()
    const frame = await frameOf(page)
    const claim = 'The probe ships on Friday and nobody pays for it.'
    expect(await frame.evaluate(SELECT(claim))).toBe(true)
    const inFrame = await frame.evaluate<{ top: number; bottom: number }>(RECT)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    const composer = page.getByRole('form', { name: 'Comment on the selection' })
    await expect(composer).toContainText(claim)
    // beside the passage: just below it (the frame's rect plus the frame's own position)
    const frameBox = await page.locator('iframe[title="Artifact"]').boundingBox()
    const box = await composer.boundingBox()
    if (!frameBox || !box) throw new Error('no boxes')
    expect(box.y).toBeGreaterThanOrEqual(frameBox.y + inFrame.bottom - 1)
    expect(box.y).toBeLessThanOrEqual(frameBox.y + inFrame.bottom + 24)
    // the frame fills its pane's height and width: no box, no border
    expect(frameBox.height).toBeGreaterThan(800)
    expect(frameBox.width).toBeGreaterThan(550)
    // cancelled, the same passage can be chosen again
    await composer.getByRole('button', { name: 'Cancel' }).click()
    await expect(composer).toBeHidden()
    await expect.poll(() => frame.evaluate('getSelection().isCollapsed')).toBe(true)
    await expect.poll(() => frame.evaluate(SELECT(claim))).toBe(true)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await expect(composer).toBeVisible()
    await expect(composer).toContainText(claim)
    await composer.getByRole('textbox', { name: 'Comment' }).fill('Who pays on Saturday?')
    // the write is held until the pending card stands at its passage, so the stored one replaces a card that stood there
    const sent = Promise.withResolvers<void>()
    await page.route(
      '**/annotations',
      async (route) => {
        await sent.promise
        await route.continue()
      },
      { times: 1 },
    )
    // every frame from the press on: where the comment's cards stand, the pending one and the stored one
    await page.evaluate(`window.cardTops = []; (function sample() {
      for (const card of document.querySelectorAll('[data-mark-card]'))
        if (card.textContent.includes('Who pays on Saturday?')) window.cardTops.push(card.getBoundingClientRect().top)
      requestAnimationFrame(sample)
    })()`)
    await composer.getByRole('button', { name: 'Add comment' }).click()
    await expect(page.getByRole('complementary', { name: 'Comments' })).toContainText('Who pays on Saturday?')
    await expect.poll(() => frame.evaluate("CSS.highlights.get('factory')?.size ?? 0")).toBe(1)

    // clicking the comment brings its passage into view and paints it as the one in focus, inside the frame too
    const card = page
      .getByRole('complementary', { name: 'Comments' })
      .getByRole('listitem')
      .filter({ hasText: 'Who pays on Saturday?' })
    const passage = frameBox.y + inFrame.top
    const offPassage = async () => Math.abs(((await card.boundingBox())?.y ?? 0) - passage)
    await expect.poll(offPassage).toBeLessThan(2)
    sent.resolve()
    // the stored comment (the one with Edit) takes over its pending card's place: once at its passage, it never leaves it
    await expect(card.getByRole('button', { name: 'Edit comment' })).toBeAttached()
    await expect.poll(offPassage).toBeLessThan(2)
    const tops = await page.evaluate<number[]>('window.cardTops')
    const stood = tops.findIndex((top) => Math.abs(top - passage) < 2)
    expect(stood).toBeGreaterThan(-1)
    expect(tops.slice(stood).filter((top) => Math.abs(top - passage) >= 2)).toEqual([])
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
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await expect(composer).toContainText(markup)
    await composer.getByRole('textbox', { name: 'Comment' }).fill('Which target?')
    await composer.getByRole('button', { name: 'Add comment' }).click()
    await expect(page.getByRole('complementary', { name: 'Comments' })).toContainText('Which target?')
    await expect.poll(() => frame.evaluate("CSS.highlights.get('factory')?.size ?? 0")).toBe(2)
    // the comment shows at once, before its write lands: read the stored side by polling
    await expect.poll(async () => (await detail(apiUrl, report)).annotations.map((a) => a.quote)).toContain(markup)
    expect((await detail(apiUrl, report)).unanchored).toEqual([])
  })

  test('is not written to by a message of its own', async ({ page, apiUrl }) => {
    const { report } = seeded()
    const before = await detail(apiUrl, report)
    await page.goto(`/artifacts/${report}`)
    await expect(page.getByRole('heading', { level: 2, name: 'The launch report' })).toBeVisible()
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
  // both comments were made on revision 1: each stands where the new text has its place, with no group of its own
  const column = page.getByRole('complementary', { name: 'Comments' })
  const moved = column.getByRole('listitem').filter({ hasText: 'Why a minute?' })
  await expect(column.getByRole('listitem').filter({ hasText: 'Name the lock.' })).toBeVisible()
  // the words he marked are gone: they are quoted on the card, which says that only the heading was found
  await expect(moved).toContainText('About here')
  await expect(moved).toContainText(DROPPED)
  await expect
    .poll(() => page.evaluate("[...(CSS.highlights.get('annotation') ?? [])].map((range) => range.toString())"))
    .toEqual([KEPT, 'Risk'])
  await expect(region(page, 'Revision 2')).toBeVisible()
  await expect(region(page, 'Revision 2')).not.toContainText(DROPPED)

  await page.goto(`/artifacts/${revised}?revision=1`)
  await expect(page.getByRole('complementary', { name: 'Comments' })).toContainText('Why a minute?')
  await expect(region(page, 'Revision 1')).toContainText(DROPPED)

  await page.goto(`/artifacts/${revised}?revision=2&compare=1`)
  const left = region(page, 'Revision 2')
  const right = region(page, 'Revision 1')
  await expect(left).toBeVisible()
  await expect(right).toBeVisible()
  await expect(right).toContainText(DROPPED)
  await expect(left).not.toContainText(DROPPED)
  await expect(left).toContainText('A failed row is retried at once.')
  await page.getByRole('button', { name: 'What you can do' }).click()
  await page.getByRole('menuitem', { name: 'Compare with' }).hover()
  await page.getByRole('menuitemradio', { name: 'None' }).click()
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
        page.locator('[data-shot="artifact-header"]').getByRole('heading', { level: 2 }).first(),
      ).toBeVisible()
      await networkQuiet(page)
      const widths = await scrolls(page)
      expect(widths.scroll, `${path} scrolls sideways`).toBeLessThanOrEqual(widths.client)
    }
    await page.goto(`/artifacts/${shotSpec}`)
    await expect(page.locator('[data-shot="artifact-header"]').getByRole('heading', { level: 2 }).first()).toBeVisible()
    await page.evaluate(SELECT(SPEC_QUOTE))
    // the passage is read again on every poll: the document still settles after its head shows and moves the passage down,
    // and the box follows it. A range of its own, since the box takes the focus and the selection with it.
    await page.evaluate('window.passage = getSelection().getRangeAt(0).cloneRange()')
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    const composer = page.getByRole('form', { name: 'Comment on the selection' })
    await expect(composer).toBeVisible()
    const dialog = page.getByRole('dialog', { name: 'Comment on the selection' })
    // under the passage, or over it where the screen has no room below; never across it (polled: the popup scales in)
    await expect
      .poll(async () => {
        const at = await dialog.boundingBox()
        const passage = await page.evaluate<{ top: number; bottom: number }>(
          'window.passage.getBoundingClientRect().toJSON()',
        )
        return !!at && (at.y >= passage.bottom || at.y + at.height <= passage.top)
      })
      .toBe(true)
    const box = await dialog.boundingBox()
    if (!box) throw new Error('no box')
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    await page.keyboard.press('Escape')
    await expect(composer).toBeHidden()
  })
})

test('a triple-click on the last block of a Markdown artifact opens the comment box', async ({ page }) => {
  const { spec } = seeded()
  await page.goto(`/artifacts/${spec}`)
  await expect(page.getByRole('heading', { level: 2, name: 'The storage spec' })).toBeVisible()
  // the last cell of the Spec's table: its triple-click selection runs past the end of the document prose
  await page.getByText('one more service', { exact: true }).click({ clickCount: 3 })
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  await expect(page.getByRole('form', { name: 'Comment on the selection' })).toBeVisible()
})

/** A Report of its own, with two sections that stay as they are: what "changes since your last look" steps through. */
const STAY = [
  'The page reads its data from the factory and draws it for the owner. It never writes anything back by itself.',
  'Every figure says when it was read, and an old one turns grey with a line above it.',
  'A figure nobody counted is hatched pale and says so. It never shows a zero in its place.',
].join('\n\n')
const FIRST = `# Lines

The limit is 200 entries. It holds for every list.

This paragraph goes away entirely.

| Topic | Taken |
|-|-|
| Badge | about sixty words |

- one point here
- two points here

## Stays

${STAY}
`
const SECOND = FIRST.replace('200 entries', '300 entries')
  .replace('This paragraph goes away entirely.\n\n', '')
  .replace('about sixty words', 'shown as a fourth badge')
  .replace('- two points here', '- a new point between\n- two points here')

async function filed(apiUrl: string, title: string, content: string) {
  const made = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', { repo: 'ember', title, content })
  return made.artifact.id
}
const revise = (apiUrl: string, id: string, content: string) =>
  api(apiUrl, `/v1/artifacts/${id}/revisions`, { content })
/** Opens the page and waits until the server holds that he had it open. */
async function openAt(page: Page, apiUrl: string, id: string) {
  await page.goto(`/artifacts/${id}`)
  await expect
    .poll(
      async () =>
        (await api<{ artifact: { openedAt: string | null } }>(apiUrl, `/v1/artifacts/${id}`)).artifact.openedAt,
    )
    .not.toBeNull()
}
const painted = (page: Page, name: string) =>
  page.evaluate<string[]>(`[...(CSS.highlights.get('${name}') ?? [])].map((range) => range.toString())`)

test('what is new since his last look: stepped by key and button, commented on, offered when newer, plain next day', async ({
  page,
  apiUrl,
}) => {
  const id = await filed(apiUrl, 'What changed, stepped through', FIRST)
  await openAt(page, apiUrl, id)
  await expect(page.getByRole('navigation', { name: 'Changes' })).toHaveCount(0)

  await revise(apiUrl, id, SECOND)
  await page.goto(`/artifacts/${id}`)
  const steps = page.getByRole('navigation', { name: 'Changes' })
  await expect(steps).toContainText('1 of 4 changes')
  // at rest the first change is the current one
  await expect.poll(() => painted(page, 'change-current')).toEqual(['The limit is 300 entries.'])
  // the old words stand struck through before the new ones, and are no part of the text
  await expect(page.locator('.artifact-prose del[data-was]')).toHaveAttribute('data-was', 'The limit is 200 entries. ')
  await expect(page.locator('.artifact-prose')).not.toContainText('200 entries')

  await page.keyboard.press('n')
  await expect.poll(() => painted(page, 'change-current')).toEqual(['The limit is 300 entries.'])
  await steps.getByRole('button', { name: 'Next change' }).click()
  await expect(steps).toContainText('2 of 4 changes')
  await expect(page.locator('[data-shot="change-before"]')).toContainText('Removed: This paragraph goes away entirely.')
  await steps.getByRole('button', { name: 'Next change' }).click()
  await expect(page.locator('[data-shot="change-before"]')).toContainText('Before: Badge about sixty words')
  await page.keyboard.press('p')
  await expect(steps).toContainText('2 of 4 changes')

  // a comment on a painted passage works as on any other
  await page.evaluate(SELECT('a new point between'))
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  const composer = page.getByRole('form', { name: 'Comment on the selection' })
  await composer.getByRole('textbox', { name: 'Comment' }).fill('Which point?')
  await composer.getByRole('button', { name: 'Add comment' }).click()
  await expect(composer).toBeHidden()
  await expect.poll(() => painted(page, 'annotation')).toContain('a new point between')

  // a newer version is offered above the text, which stays as he is reading it
  await revise(apiUrl, id, SECOND.replace('a new point between', 'another point between'))
  const offer = page.locator('[data-shot="newer-version"]')
  await expect(offer).toContainText('A newer version, 1 change')
  await expect(page.locator('.artifact-prose')).toContainText('a new point between')
  await offer.getByRole('button', { name: 'Show' }).click()
  await expect(page.locator('.artifact-prose')).toContainText('another point between')
  await expect(offer).toHaveCount(0)

  await page.getByRole('button', { name: 'Show it plain' }).click()
  await expect.poll(() => painted(page, 'change')).toEqual([])
  await page.reload()
  await expect(page.getByRole('button', { name: 'Show the changes' })).toBeVisible()

  // the next day, with that version open since, it is plain by itself
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '', { max: 1 })
  try {
    await sql`UPDATE factory.artifact_seen SET opened_revision_at = now() - interval '13 hours' WHERE subject_id = ${id}`
  } finally {
    await sql.close()
  }
  await page.reload()
  await expect(page.locator('.artifact-prose')).toContainText('another point between')
  await expect(page.locator('[data-shot="change-steps"]')).toHaveCount(0)
})

test('a comment keeps its mark when the struck words leave the paragraph', async ({ page, apiUrl }) => {
  const text = (limit: string) => `# Lines\n\nAlpha stays. The limit is ${limit} entries. Omega holds.\n\n${STAY}\n`
  const id = await filed(apiUrl, 'A mark beside struck words', text('200'))
  await openAt(page, apiUrl, id)
  await revise(apiUrl, id, text('300'))
  await page.goto(`/artifacts/${id}`)
  await expect(page.locator('.artifact-prose del[data-was]')).toHaveCount(1)
  await page.evaluate(SELECT('Omega holds'))
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  const composer = page.getByRole('form', { name: 'Comment on the selection' })
  await composer.getByRole('textbox', { name: 'Comment' }).fill('Since when?')
  await composer.getByRole('button', { name: 'Add comment' }).click()
  await expect.poll(() => painted(page, 'annotation')).toEqual(['Omega holds'])
  await page.getByRole('button', { name: 'Show it plain' }).click()
  await expect(page.locator('.artifact-prose del[data-was]')).toHaveCount(0)
  await expect.poll(() => painted(page, 'annotation')).toEqual(['Omega holds'])
})

test('a rewrite says which headings are new instead of marking', async ({ page, apiUrl }) => {
  const id = await filed(
    apiUrl,
    'Written anew',
    '# Plan\n\n## Old way\n\nWe poll the queue every minute and hope for the best.',
  )
  await openAt(page, apiUrl, id)
  await revise(apiUrl, id, '# Plan\n\n## New way\n\nA signal wakes the pass, so nothing waits and nobody has to look.')
  await page.goto(`/artifacts/${id}`)
  const rewritten = page.locator('[data-shot="rewritten"]')
  await expect(rewritten).toContainText('Rewritten since')
  await expect(rewritten.getByRole('list', { name: 'New headings' })).toContainText('New way')
  await expect(rewritten.getByRole('list', { name: 'Gone' })).toContainText('Old way')
  await expect.poll(() => painted(page, 'change')).toEqual([])
})

test('an HTML page fills the window, Esc brings the head back, and the choice is kept', async ({ page }) => {
  const { report } = seeded()
  await page.goto(`/artifacts/${report}`)
  const header = page.locator('[data-shot="artifact-header"]')
  const frame = page.locator('iframe[title="Artifact"]')
  await expect(header).toBeVisible()
  // a narrow layout already gives the frame the whole width, so nothing offers it
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'What you can do' }).click()
  await expect(page.getByRole('menuitem', { name: 'About this page' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Fill the window' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1600, height: 1000 })
  const narrow = (await frame.boundingBox())?.width ?? 0
  await page.getByRole('button', { name: 'What you can do' }).click()
  await page.getByRole('menuitem', { name: 'Fill the window' }).click()
  const width = page.viewportSize()?.width ?? 0
  await expect.poll(async () => (await frame.boundingBox())?.width).toBe(width)
  expect(narrow).toBeLessThan(width)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Back to the page' })).toBeVisible()
  // words selected in the filled window are commented there: the button and the box stand over it
  await frame.contentFrame().locator('p').first().selectText()
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  const composer = page.getByRole('form', { name: 'Comment on the selection' })
  await composer.getByRole('textbox', { name: 'Comment' }).fill('Seen in the whole window.')
  await composer.getByRole('button', { name: 'Add comment' }).click()
  await expect(composer).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Back to the page' })).toBeHidden()
  await expect(page).toHaveURL(new RegExp(report))
  await expect(header).toBeVisible()
})
