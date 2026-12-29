import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { srcHash } from '../../packages/contract/src/image-anchor.ts'
import type { Frame, Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'
import { settled } from './settled.ts'

/**
 * A new comment marks its passage in the artifact, in a Markdown page and in an HTML artifact's frame: at once, after the
 * server has it and the page has read it back, after a reload, and a click on the mark opens the comment. The passages are
 * the shapes a Spec has besides a plain paragraph (a table row, a list item with code, a link and emphasis, a name with an
 * accent): the server decides which comments are anchored from the source, so a shape its text model does not know would
 * quote the comment as gone words and take its mark away at the read-back.
 */
test.describe.configure({ mode: 'serial' })

interface Passage {
  /** the element that is selected, as a CSS selector of the page's own tags, and the text it holds */
  tag: string
  key: string
  comment: string
}

const MARKDOWN = `# Queue notes

## Order

The queue drains oldest first, and a retry goes to the back of it.

## Options

| Option | Cost | Note |
|-|-|-|
| Fair queue | low cost | one lane for all |
| Priority lane | high cost | two lanes, a starved one |

## Steps

- First step **matters** most and holds \`retry\` apart
- Second step reads [the wait rule](https://example.com/wait) before it runs
${Array.from({ length: 24 }, (_, i) => `\nLine ${i} of the notes, only here to make the page scroll.`).join('\n')}
`

const HTML = `<!doctype html><html><head><title>Queue notes</title></head><body><main><h1>Queue notes</h1>
<h2>Order</h2>
<p>The queue drains oldest first, and a retry goes to the back of it.</p>
<h2>Options</h2>
<table><thead><tr><th>Option</th><th>Cost</th><th>Note</th></tr></thead><tbody>
<tr><td>Fair queue</td><td>low cost</td><td>one lane for all</td></tr>
<tr><td>Priority lane</td><td>high cost</td><td>two lanes, a starved one</td></tr>
</tbody></table>
<h2>Steps</h2>
<ul><li>First step <strong>matters</strong> most and holds <code>retry</code> apart</li>
<li>Second step reads <a href="https://example.com/wait">the wait rule</a> before it runs</li></ul>
<p>The caf&eacute; owner says na&iuml;ve &check; is fine.</p>
${Array.from({ length: 24 }, (_, i) => `<p>Line ${i} of the notes, only here to make the page scroll.</p>`).join('\n')}
</main></body></html>`

const COMMON: Passage[] = [
  { tag: 'p', key: 'The queue drains oldest first', comment: 'Is a retry fair to the rest?' },
  { tag: 'tr', key: 'Priority lane', comment: 'Why two lanes?' },
  { tag: 'li', key: 'First step', comment: 'What does retry hold apart?' },
  { tag: 'li', key: 'Second step', comment: 'Where is the wait rule?' },
]
const MARKDOWN_PASSAGES = COMMON
const HTML_PASSAGES: Passage[] = [...COMMON, { tag: 'p', key: 'The café owner', comment: 'Who is the owner?' }]

/** A line that makes a fixture new on every run: filing the same content again is a replay onto the same artifact. */
const unique = () => `Run ${Date.now()}-${Math.random().toString(36).slice(2, 8)}.`

/** Selects the contents of the first `tag` that holds `key`, under `root`, as a drag over it would. */
const SELECT = (root: string, { tag, key }: Passage) => `(() => {
  const el = [...${root}.querySelectorAll(${JSON.stringify(tag)})].find((e) => e.textContent.includes(${JSON.stringify(key)}))
  if (!el) return false
  const range = document.createRange()
  range.selectNodeContents(el)
  el.scrollIntoView({ block: 'center' })
  const selection = getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
  return true
})()`

/** The painted passages of a highlight, their whitespace folded. */
const PAINTED = (name: string) =>
  `[...(CSS.highlights.get(${JSON.stringify(name)}) ?? [])].map((range) => range.toString().replace(/\\s+/g, ' ').trim())`

/** A point on the painted passage that holds `key`, and its edges, in the viewport of its page or frame. */
const SPOT = (name: string, key: string) => `(() => {
  const range = [...CSS.highlights.get(${JSON.stringify(name)})].find((r) => r.toString().includes(${JSON.stringify(key)}))
  range.startContainer.parentElement.scrollIntoView({ block: 'center' })
  const r = range.getBoundingClientRect()
  const line = range.getClientRects()[0] ?? r
  return { x: line.left + Math.min(12, line.width / 2), y: line.top + line.height / 2 }
})()`

const comments = (page: Page) => page.getByRole('complementary', { name: 'Comments' })
const card = (page: Page, text: string) => comments(page).getByRole('listitem').filter({ hasText: text })
const editForm = (page: Page) => comments(page).getByRole('form', { name: 'Edit comment' })

async function file(apiUrl: string, title: string, content: string, contentFormat: 'markdown' | 'html' | 'view') {
  const made = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'ember',
    title,
    content,
    contentFormat,
  })
  return made.artifact.id
}

/** Makes the comment through the box, with the write held for a second so the pending state is seen too. */
async function comment(page: Page, where: Page | Frame, root: string, passage: Passage) {
  const composer = page.getByRole('form', { name: 'Comment on the selection' })
  // a frame's annotator loads after its text is written: a selection made before it listens is made again
  await expect(async () => {
    expect(await where.evaluate(SELECT(root, passage))).toBe(true)
    await page.getByRole('button', { name: 'Comment', exact: true }).click({ timeout: 1500 })
    await expect(composer).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 20_000 })
  await composer.getByRole('textbox', { name: 'Comment' }).fill(passage.comment)
  await composer.getByRole('button', { name: 'Add comment' }).click()
  await expect(composer).toBeHidden()
}

/** Every passage commented so far is marked: one mark each, the one of `key` among them. */
async function expectMarked(where: Page | Frame, name: string, passages: readonly Passage[]) {
  await expect
    .poll(async () => {
      const painted = await where.evaluate<string[]>(PAINTED(name))
      const missing = passages.filter((p) => !painted.some((text) => text.includes(p.key))).map((p) => p.key)
      return { marks: painted.length, missing, painted: missing.length > 0 ? painted : [] }
    })
    .toEqual({ marks: passages.length, missing: [], painted: [] })
}

/** The comments, one after the other: each is marked at once, and still after the server has it and the page has read it back. */
async function commentOnEach(
  page: Page,
  where: Page | Frame,
  root: string,
  name: string,
  passages: readonly Passage[],
) {
  await page.route('**/v1/artifacts/*/annotations', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    await new Promise((resolve) => setTimeout(resolve, 1000))
    return route.continue()
  })
  for (const [i, passage] of passages.entries()) {
    await comment(page, where, root, passage)
    const done = passages.slice(0, i + 1)
    await expectMarked(where, name, done)
    await expect(card(page, passage.comment)).toBeVisible()
    await expect(card(page, passage.comment)).not.toContainText('Sending', { timeout: 8000 })
    await expect(comments(page).locator('li[data-annotation^="pending:"]')).toHaveCount(0)
    // the artifact has been read again, and the server's comment is on the text: its mark holds
    await expectMarked(where, name, done)
  }
  await page.unroute('**/v1/artifacts/*/annotations')
}

test('Markdown: a new comment marks its passage at once, after the read-back and after a reload, and the mark opens it', async ({
  page,
  apiUrl,
}) => {
  const id = await file(apiUrl, 'Queue notes, Markdown', `${MARKDOWN}\n\n${unique()}`, 'markdown')
  await page.goto(`/artifacts/${id}`)
  await expect(page.getByRole('heading', { level: 2, name: 'Queue notes, Markdown' })).toBeVisible()

  const root = "document.querySelector('.artifact-prose')"
  await commentOnEach(page, page, root, 'annotation', MARKDOWN_PASSAGES)

  await page.reload()
  await expect(card(page, MARKDOWN_PASSAGES.at(0)?.comment ?? '')).toBeVisible()
  await expectMarked(page, 'annotation', MARKDOWN_PASSAGES)

  for (const passage of MARKDOWN_PASSAGES) {
    const at = await page.evaluate<{ x: number; y: number }>(SPOT('annotation', passage.key))
    // the passage rests where it is clicked: the scroll that brought it has ended
    const spot = await settled(() => page.evaluate<{ x: number; y: number }>(SPOT('annotation', passage.key)))
    await page.mouse.click(spot.x || at.x, spot.y || at.y)
    await expect(editForm(page).getByRole('textbox', { name: 'Comment' })).toHaveValue(passage.comment)
    // the passage clicked is the one painted as active
    await expect
      .poll(async () => (await page.evaluate<string[]>(PAINTED('annotation-active'))).join('|'))
      .toContain(passage.key)
    await page.keyboard.press('Escape')
    await expect(editForm(page)).toBeHidden()
  }
})

test('HTML: a new comment marks its passage at once, after the read-back and after a reload, and the mark opens it', async ({
  page,
  apiUrl,
}) => {
  const id = await file(apiUrl, 'Queue notes, HTML', HTML.replace('</main>', `<p>${unique()}</p></main>`), 'html')
  // the frame is a navigation of its own: once the service worker controls the page, it must not answer it with the app shell
  await page.goto('/needs-you')
  await page.evaluate('navigator.serviceWorker.ready.then(() => true)')
  await page.reload()
  await expect.poll(() => page.evaluate('navigator.serviceWorker.controller !== null')).toBe(true)

  const frameOf = async (): Promise<Frame> => {
    const frame = await (await page.locator('iframe[title="Artifact"]').elementHandle())?.contentFrame()
    if (!frame) throw new Error('no frame')
    return frame
  }
  await page.goto(`/artifacts/${id}`)
  let frame = await frameOf()
  await commentOnEach(page, frame, 'document.body', 'factory', HTML_PASSAGES)

  await page.reload()
  await expect(card(page, HTML_PASSAGES.at(0)?.comment ?? '')).toBeVisible()
  frame = await frameOf()
  await expectMarked(frame, 'factory', HTML_PASSAGES)

  const iframe = page.locator('iframe[title="Artifact"]')
  for (const passage of HTML_PASSAGES) {
    await frame.evaluate(SPOT('factory', passage.key))
    // the passage and the frame rest where they are read: the scroll that brought the passage has ended
    const { spot, box } = await settled(async () => {
      const [at, frameBox] = await Promise.all([
        frame.evaluate<{ x: number; y: number }>(SPOT('factory', passage.key)),
        iframe.boundingBox(),
      ])
      return { spot: at, box: frameBox }
    })
    if (!box) throw new Error('no frame box')
    const at = { x: box.x + spot.x, y: box.y + spot.y }
    // the frame reads the point on each mouse move, so a move made before it was ready is made again
    await expect(async () => {
      await page.mouse.move(at.x - 3, at.y)
      await page.mouse.move(at.x, at.y)
      expect(await frame.evaluate('document.documentElement.style.cursor')).toBe('pointer')
    }).toPass({ timeout: 20_000 })
    await page.mouse.click(at.x, at.y)
    await expect(editForm(page).getByRole('textbox', { name: 'Comment' })).toHaveValue(passage.comment)
    await expect
      .poll(async () => (await frame.evaluate<string[]>(PAINTED('factory-active'))).join('|'))
      .toContain(passage.key)
    await page.keyboard.press('Escape')
    await expect(editForm(page)).toBeHidden()
  }
})

const BOARD = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="240" viewBox="0 0 640 240"><rect width="640" height="240" fill="#2a4d3a"/></svg>')}`

const filler = (n: number) =>
  Array.from({ length: n }, (_, i) => `Filler line ${i} of the plan, only here to hold the passages apart.`)

const PLAN = `# Night run

## Order

The oldest row goes first. A retry goes to the back.

${filler(4).join('\n\n')}

## Proof

The proof is one screenshot of the board.

## Rollout

The rollout starts on the mini.

${filler(4).join('\n\n')}

## Open questions

Who stops the run at night?
`

const paragraphs = (lines: string[]) => lines.map((line) => `<p>${line}</p>`).join('')

const REPORT = `<!doctype html><html><head><title>Night run</title></head><body><main><h1>Night run</h1>
<h2>Order</h2><p>The oldest row goes first. A retry goes to the back.</p>${paragraphs(filler(4))}
<h2>Proof</h2><p>The proof is one screenshot of the board.</p><img alt="Board" src="${BOARD}" width="640" height="240">
<h2>Rollout</h2><p>The rollout starts on the mini.</p>${paragraphs(filler(4))}
<h2>Open questions</h2><p>Who stops the run at night?</p></main></body></html>`

/** his five marks: two on one line, one on a picture */
const MARKS = [
  { quote: 'The oldest row goes first.', comment: 'Why the oldest?' },
  { quote: 'A retry goes to the back.', comment: 'Say when it runs again.' },
  { quote: 'The proof is one screenshot of the board.', comment: 'Two widths, please.' },
  { quote: '', comment: 'This picture hides the state.' },
  { quote: 'Who stops the run at night?', comment: 'Name the person.' },
]

async function mark(apiUrl: string, id: string, marks: typeof MARKS) {
  const ids: string[] = []
  for (const { quote, comment } of marks) {
    const image = { occurrence: 0, srcHash: srcHash(BOARD), label: 'Board' }
    await api(apiUrl, `/v1/artifacts/${id}/annotations`, {
      revision: 1,
      comment,
      ...(quote ? { quote } : { image }),
    })
    const detail = await api<{ annotations: { id: string; comment: string }[] }>(apiUrl, `/v1/artifacts/${id}`)
    ids.push(detail.annotations.find((a) => a.comment === comment)?.id ?? '')
  }
  return ids
}

const answer = (apiUrl: string, id: string, annotation: string, disposition: string, note: string, now?: string) =>
  api(apiUrl, `/v1/artifacts/${id}/annotations/${annotation}/reply`, { disposition, note, now })

/** The cards' boxes, in the page. */
const CARDS = `[...document.querySelectorAll('li[data-annotation]')].map((card) => {
  const box = card.getBoundingClientRect()
  return { text: card.textContent, top: box.top, bottom: box.bottom, left: box.left }
})`

/** The top and the right edge of each painted passage, in the frame. */
const PASSAGES = `[...(CSS.highlights.get('factory') ?? [])].map((range) => ({ text: range.toString(), top: range.getClientRects()[0].top, right: range.getBoundingClientRect().right }))`

test.describe('marks at their places', () => {
  // the frame is a navigation of its own, which a service worker that has taken the page over answers with the app
  test.use({ serviceWorkers: 'block' })

  test('marks stand at the height of their place, an answer and a rewrite arrive while he reads', async ({
    page,
    apiUrl,
  }) => {
    const id = await file(apiUrl, 'Night run', REPORT.replace('</main>', `<p>${unique()}</p></main>`), 'html')
    const ids = await mark(apiUrl, id, MARKS)
    await page.goto(`/artifacts/${id}`)
    for (const { comment } of MARKS) await expect(card(page, comment)).toBeVisible()
    const frameOf = async () => {
      const frame = await (await page.locator('iframe[title="Artifact"]').elementHandle())?.contentFrame()
      if (!frame) throw new Error('no frame')
      return frame
    }
    await expect(page.frameLocator('iframe[title="Artifact"]').locator('#factory-number-layer button')).toHaveCount(4)

    await expect(async () => {
      const frame = await frameOf()
      const offset = (await page.locator('iframe[title="Artifact"]').boundingBox())?.y ?? 0
      const cards = await settled(() =>
        page.evaluate<{ text: string; top: number; bottom: number; left: number }[]>(CARDS),
      )
      const passages = await frame.evaluate<{ text: string; top: number; right: number }[]>(PASSAGES)
      expect(cards).toHaveLength(5)
      const ordered = cards.toSorted((a, b) => a.top - b.top)
      // none touches the next
      for (const [i, one] of ordered.slice(1).entries())
        expect(one.top).toBeGreaterThanOrEqual((ordered[i]?.bottom ?? 0) + 7)
      const of = (comment: string) => cards.find((c) => c.text.includes(comment))
      const beside = (quote: string) => offset + (passages.find((p) => p.text.includes(quote))?.top ?? 9999)
      // the first stands at its passage, its neighbour on the same line is pushed under it
      expect(Math.abs((of('Why the oldest?')?.top ?? 0) - beside('The oldest row'))).toBeLessThan(24)
      expect(of('Say when it runs again.')?.top).toBeGreaterThanOrEqual(of('Why the oldest?')?.bottom ?? 0)
      expect(Math.abs((of('Name the person.')?.top ?? 0) - beside('Who stops'))).toBeLessThan(24)
      // the picture's card is between its neighbours' heights, beside the picture
      const picture = await frame.locator('img[alt="Board"]').boundingBox()
      expect(Math.abs((of('This picture hides the state.')?.top ?? 0) - (picture?.y ?? 9999))).toBeLessThan(120)
    }).toPass()

    // an answer arrives while the page is open: the card says it, and the words under his eyes do not move
    const heading = page.frameLocator('iframe[title="Artifact"]').locator('h2', { hasText: 'Proof' })
    const before = await settled(() => heading.boundingBox())
    await answer(apiUrl, id, ids[2] ?? '', 'declined', 'One width is the whole board.')
    await expect(card(page, 'Two widths, please.').getByTestId('mark-state')).toHaveText('No', { timeout: 30_000 })
    await expect(card(page, 'Two widths, please.')).toContainText('One width is the whole board.')
    expect((await heading.boundingBox())?.y).toBe(before?.y)

    // a rewrite: the answered mark goes to the new words, and his old ones are quoted
    const rewritten = REPORT.replace('A retry goes to the back.', 'A failed row waits for the next pass.')
    await api(apiUrl, `/v1/artifacts/${id}/revisions`, {
      content: rewritten.replace('</main>', `<p>${unique()}</p></main>`),
      note: 'retry',
    })
    await answer(
      apiUrl,
      id,
      ids[1] ?? '',
      'applied',
      'It waits for the next pass.',
      'A failed row waits for the next pass.',
    )
    const changed = card(page, 'Say when it runs again.')
    await expect(changed.getByTestId('mark-state')).toHaveText('In the text', { timeout: 30_000 })
    // the text under his eyes stays; the newer version is offered above it
    await page.locator('[data-shot="newer-version"]').getByRole('button', { name: 'Show' }).click()
    await expect(changed).toContainText('A retry goes to the back.')
    await changed.getByText('Say when it runs again.').click()
    await expect
      .poll(async () => (await (await frameOf()).evaluate<string[]>(PAINTED('factory-active'))).join('|'))
      .toContain('A failed row waits')
    await expect(page.getByText('Previous revision')).toHaveCount(0)
  })
})

test('answers he has seen fold into one line, the open one never does', async ({ page, apiUrl }) => {
  const id = await file(apiUrl, 'Twenty answers', `${PLAN}\n\n${unique()}`, 'markdown')
  for (let i = 0; i < 21; i++) {
    await api(apiUrl, `/v1/artifacts/${id}/annotations`, {
      revision: 1,
      quote: 'The rollout starts on the mini.',
      comment: `Mark ${i}.`,
    })
  }
  const { annotations } = await api<{ annotations: { id: string; comment: string }[] }>(apiUrl, `/v1/artifacts/${id}`)
  for (const one of annotations.filter((a) => a.comment !== 'Mark 20.'))
    await answer(apiUrl, id, one.id, 'applied', 'Done.')

  // the first visit reads them: every one is new to him
  await page.goto(`/artifacts/${id}`)
  await expect(comments(page).getByRole('listitem')).toHaveCount(21)
  await expect
    .poll(
      async () =>
        (await api<{ artifact: { openedAt: string | null } }>(apiUrl, `/v1/artifacts/${id}`)).artifact.openedAt,
    )
    .not.toBeNull()
  await page.reload()
  await expect(comments(page).getByRole('listitem')).toHaveCount(1)
  await expect(card(page, 'Mark 20.')).toBeVisible()
  await comments(page).getByRole('button', { name: '20 more, all in the text' }).click()
  await expect(comments(page).getByRole('listitem')).toHaveCount(21)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('a drawn view paints no numbers, so its comments stand on top as cards', async ({ page, apiUrl }) => {
    const spec = readFileSync(
      join(import.meta.dirname, '../../packages/contract/test/fixtures/view/valid.json'),
      'utf8',
    )
    const id = await file(apiUrl, `Figures ${unique()}`, spec, 'view')
    await mark(apiUrl, id, [{ quote: 'free-planning-poker, this week', comment: 'Which week is this?' }])
    await page.goto(`/artifacts/${id}`)
    await expect(card(page, 'Which week is this?')).toBeVisible()
  })

  test('in the peek, Escape closes the card from below and leaves the panel', async ({ page, apiUrl }) => {
    const id = await file(apiUrl, 'Night run, peek', `${PLAN}\n\n${unique()}`, 'markdown')
    await mark(apiUrl, id, MARKS.slice(0, 1))
    await page.goto(`/documents/reading?peek=artifacts/${id}`)
    await page.getByRole('button', { name: 'Comment 1', exact: true }).tap()
    const sheet = page.getByRole('dialog', { name: 'Comment', exact: true })
    await expect(sheet).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(page.getByRole('button', { name: 'Comment 1', exact: true })).toBeVisible()
    expect(page.url()).toContain('peek=')
  })

  test('html: the numbers are drawn while the document is still below the fold', async ({ page, apiUrl }) => {
    // Chromium runs no animation frame in a sandboxed frame that is off screen: a number that waits for one is not there
    await page.setViewportSize({ width: 390, height: 300 })
    const body = `<h1>Plan</h1><p>The lock is held for a minute.</p><p>${unique()}</p>`
    const id = await file(apiUrl, 'Below the fold', `<!doctype html><html><body>${body}</body></html>`, 'html')
    await mark(apiUrl, id, [{ quote: 'The lock is held for a minute.', comment: 'Why a minute?' }])
    await page.goto(`/artifacts/${id}`)
    const frame = page.locator('iframe[title="Artifact"]')
    await expect(frame.contentFrame().locator('#factory-number-layer button')).toHaveCount(1)
    expect((await frame.boundingBox())?.y).toBeGreaterThanOrEqual(150)
  })

  for (const format of ['html', 'markdown'] as const)
    test(`${format}: a comment inside a closed block has no number, so its card stands on top until the block is opened`, async ({
      page,
      apiUrl,
    }) => {
      const block = '<details><summary>Detail</summary>\n\n<p>The lock is held for a minute.</p>\n\n</details>'
      const content =
        format === 'html'
          ? `<!doctype html><html><body><h1>Plan</h1>${block}<p>${unique()}</p></body></html>`
          : `# Plan\n\n<details>\n<summary>Detail</summary>\n\nThe lock is held for a minute.\n\n</details>\n\n${unique()}`
      const id = await file(apiUrl, `Closed block ${format}`, content, format)
      await mark(apiUrl, id, [{ quote: 'The lock is held for a minute.', comment: 'Why a minute?' }])
      await page.goto(`/artifacts/${id}`)
      await expect(card(page, 'Why a minute?')).toBeVisible()
      const where = format === 'html' ? page.frameLocator('iframe[title="Artifact"]') : page
      await where.locator('summary').tap()
      await expect(where.getByRole('button', { name: 'Comment 1', exact: true })).toBeVisible()
      await expect(card(page, 'Why a minute?')).toHaveCount(0)
    })

  test('a number opens its card from below with the passage above it, and steps to the next and the last one', async ({
    page,
    apiUrl,
  }) => {
    const id = await file(apiUrl, 'Night run, phone', `${PLAN}\n\n${unique()}`, 'markdown')
    await mark(
      apiUrl,
      id,
      MARKS.filter((one) => one.quote !== ''),
    )
    await page.goto(`/artifacts/${id}`)
    await expect(page.locator('button[data-pin]')).toHaveCount(4)
    await page.getByRole('button', { name: 'Comment 1', exact: true }).tap()
    const sheet = page.getByRole('dialog', { name: 'Comment', exact: true })
    await expect(sheet).toContainText('Why the oldest?')
    await expect(sheet).toContainText('1 of 4')
    // his passage is still on the screen, above the card
    await expect(async () => {
      const bottom = await page.evaluate<number>(
        "[...CSS.highlights.get('annotation-active')][0].getBoundingClientRect().bottom",
      )
      const top = (await sheet.boundingBox())?.y ?? 0
      expect(bottom).toBeGreaterThan(0)
      expect(bottom).toBeLessThan(top)
      // the card itself is on the screen, not hung below its edge
      const box = await sheet.boundingBox()
      expect((box?.y ?? 0) + (box?.height ?? 9999)).toBeLessThanOrEqual(844)
    }).toPass()
    await sheet.getByRole('button', { name: 'Next comment' }).tap()
    await expect(sheet).toContainText('Say when it runs again.')
    await sheet.getByRole('button', { name: 'Previous comment' }).tap()
    await expect(sheet).toContainText('Why the oldest?')
    // the last passage stands at the document's end, and still above the card
    for (let step = 0; step < 3; step++) await sheet.getByRole('button', { name: 'Next comment' }).tap()
    await expect(sheet).toContainText('Name the person.')
    await expect(async () => {
      const bottom = await page.evaluate<number>(
        "[...CSS.highlights.get('annotation-active')][0].getBoundingClientRect().bottom",
      )
      expect(bottom).toBeLessThanOrEqual((await sheet.boundingBox())?.y ?? 0)
    }).toPass()
    await sheet.getByRole('button', { name: 'Close comment' }).tap()
    await expect(sheet).toBeHidden()
  })
})
