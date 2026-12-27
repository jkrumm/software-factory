import type { Frame, Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { shellReady } from './shell-support.ts'
import { api } from './seed.ts'
import { SQL } from 'bun'
import { addMessage, makeChat } from './seed-thread.ts'

/** The command palette of the Console: what it finds and what it shows on an empty query. */

interface World {
  issue: { number: number; title: string }
  word: string
  project: string
}

/** Facts to search for, read from the API. */
async function world(apiUrl: string): Promise<World> {
  const { issues } = await api<{ issues: { id: number; title: string }[] }>(apiUrl, '/v1/issues?state=all&limit=500')
  const flow = await api<{ perProject: { repo: string }[] }>(apiUrl, '/v1/flow')
  const issue = issues.find((candidate) => /[A-Za-z]{5,}/.test(candidate.title))
  const project = flow.perProject[0]?.repo
  if (!issue || !project) throw new Error('the world has no Issue or project to search for')
  const word = [...issue.title.matchAll(/[A-Za-z]{5,}/g)].map((m) => m[0]).sort((a, b) => b.length - a.length)[0] ?? ''
  return {
    issue: { number: issue.id, title: issue.title },
    word,
    project,
  }
}

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

/** A word no other test has written, so a search finds this test's documents only. */
const unique = (stem: string): string => `${stem}${Date.now().toString(36)}`

/** Enough before the passage that it is off the screen until the page scrolls to it. */
const FILLER = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} says nothing in particular.`)

/** A Report of its own, its text stored for the search (the checkpoints pass stores it). */
async function file(apiUrl: string, title: string, sentence: string, format: 'markdown' | 'html' = 'markdown') {
  const content =
    format === 'markdown'
      ? [`# ${title}`, ...FILLER, sentence].join('\n\n')
      : `<!doctype html><html><body><h1>${title}</h1>${[...FILLER, sentence].map((p) => `<p>${p}</p>`).join('')}</body></html>`
  const { artifact } = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'ember',
    title,
    content,
    contentFormat: format,
  })
  await api(apiUrl, '/v1/loops/checkpoints/run', {})
  return artifact.id
}

const painted = (frame: Page | Frame, name: string) => frame.evaluate((n) => CSS.highlights.has(n), name)

test.describe('the palette', () => {
  const dialog = (page: Page) => page.getByRole('dialog')
  const open = async (page: Page, query?: string) => {
    await shellReady(page)
    await page.keyboard.press('ControlOrMeta+K')
    await expect(dialog(page)).toBeVisible()
    if (query !== undefined) await dialog(page).getByRole('combobox').fill(query)
  }

  test('finds an Issue by number, first, and opens its page', async ({ page, apiUrl }) => {
    const { issue } = await world(apiUrl)
    await page.goto('/needs-you')
    for (const query of [String(issue.number), `#${issue.number}`]) {
      await open(page, query)
      const first = dialog(page).getByRole('option').first()
      await expect(first).toContainText(`#${issue.number}`)
      await expect(first).toContainText('Issue')
      await expect(first).toHaveAttribute('data-highlighted', '')
      await page.keyboard.press('Escape')
      await expect(dialog(page)).toBeHidden()
    }
    await open(page, `#${issue.number}`)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/issues/${issue.number}$`))
  })

  test('finds an Issue by a word of its title and opens its page', async ({ page, apiUrl }) => {
    const { issue, word } = await world(apiUrl)
    await page.goto('/needs-you')
    await open(page, word.toUpperCase())
    const row = dialog(page)
      .getByRole('option')
      .filter({ hasText: `#${issue.number}` })
    await expect(row).toBeVisible()
    await row.click()
    await expect(page).toHaveURL(new RegExp(`/issues/${issue.number}$`))
  })

  test('finds a project and opens its page', async ({ page, apiUrl }) => {
    const { project } = await world(apiUrl)
    await page.goto('/needs-you')
    await open(page, project)
    const row = dialog(page).getByRole('option').filter({ hasText: 'Project' }).filter({ hasText: project })
    await row.first().click()
    await expect(page).toHaveURL(new RegExp(`/projects/${project}$`))
  })

  test('finds an artifact and opens it', async ({ page, apiUrl }) => {
    // one of its own: which artifact is listed first, and whether its words hit a passage too, depends on the files before
    const title = `Findable ${unique('palette')}`
    const id = await file(apiUrl, title, 'Short.')
    await page.goto('/needs-you')
    await open(page, title)
    await dialog(page).getByRole('option').filter({ hasText: title }).first().click()
    // a hit on its heading opens it there
    await expect(page).toHaveURL(new RegExp(`/artifacts/${id}(\\?|$)`))
  })

  test('shows the keys of the commands and the recent Issues on an empty query', async ({ page }) => {
    await page.goto('/needs-you')
    await open(page)
    const flow = dialog(page).getByRole('option', { name: /Go to Pulse/ })
    await expect(flow.locator('kbd')).toHaveText(['g', 'p'], { ignoreCase: true })
    await expect(flow).toContainText('Command')
    await expect(dialog(page).getByText('Recently active')).toBeVisible()
    await expect(dialog(page).getByRole('option').filter({ hasText: 'Issue' }).first()).toBeVisible()
    // the places are listed once: as commands with the Console's keys, not again as basalt's navigation rows
    await expect(dialog(page).getByRole('option', { name: /Go to Pulse/ })).toHaveCount(1)
  })

  const option = (page: Page, text: string) => dialog(page).getByRole('option').filter({ hasText: text })

  test('brings back the document he had open with Enter alone', async ({ page, apiUrl }) => {
    const title = `Again ${unique('notes')}`
    const id = await file(apiUrl, title, 'Short.')
    const marked = page.waitForResponse((response) => response.url().endsWith(`/v1/artifacts/${id}/read`))
    await page.goto(`/artifacts/${id}`)
    await marked
    await page.goto('/needs-you')
    await open(page)
    await expect(dialog(page).getByText('Open again')).toBeVisible()
    await expect(dialog(page).getByRole('option').first()).toContainText(title)
    await expect(dialog(page).getByRole('option').first()).toHaveAttribute('data-highlighted', '')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/artifacts/${id}$`))
  })

  test('finds a word of the body, a German one too, and opens a Markdown document at it', async ({ page, apiUrl }) => {
    const word = unique('Übergabeprotokoll')
    const title = `Handover ${unique('h')}`
    const id = await file(apiUrl, title, `Die Schicht endet mit dem ${word} am Abend.`)
    await page.goto('/needs-you')
    // as written: the test database's C locale does not fold "Ü", production's does
    await open(page, word)
    const row = option(page, title)
    await expect(row).toContainText(word)
    await row.click()
    await expect(page).toHaveURL(new RegExp(`/artifacts/${id}\\?at=`))
    await expect(page.getByText(`Die Schicht endet`)).toBeInViewport()
    await expect.poll(() => painted(page, 'annotation-active')).toBe(true)
    // he clicks: the paint and the words in the address go
    await page.getByText(`Die Schicht endet`).click()
    await expect(page).toHaveURL(new RegExp(`/artifacts/${id}$`))
    await expect.poll(() => painted(page, 'annotation-active')).toBe(false)
  })

  test('a link in a document opened at a passage still leads where it points', async ({ page, apiUrl }) => {
    const other = await file(apiUrl, `Target ${unique('t')}`, 'Elsewhere.')
    const id = await file(apiUrl, `Source ${unique('s')}`, `The ledger [points on](/artifacts/${other}).`)
    await page.goto(`/artifacts/${id}?at=ledger`)
    await page.getByRole('link', { name: 'points on' }).click()
    await expect(page).toHaveURL(new RegExp(`/artifacts/${other}$`))
  })

  test('opens an HTML document at the passage', async ({ page, apiUrl }) => {
    const word = unique('ledger')
    const title = `Frame ${unique('f')}`
    const id = await file(apiUrl, title, `The ${word} holds a week.`, 'html')
    await page.goto('/needs-you')
    await open(page, word)
    await option(page, title).click()
    await expect(page).toHaveURL(new RegExp(`/artifacts/${id}\\?at=`))
    const passage = page.frameLocator('iframe[title="Artifact"]').getByText(`The ${word} holds`)
    await expect(passage).toBeInViewport()
    const frame = await (await page.locator('iframe[title="Artifact"]').elementHandle())?.contentFrame()
    if (!frame) throw new Error('the artifact has no frame')
    await expect.poll(() => painted(frame, 'factory-active')).toBe(true)
    await passage.click()
    await expect(page).toHaveURL(new RegExp(`/artifacts/${id}$`))
    await expect.poll(() => painted(frame, 'factory-active')).toBe(false)
  })

  test('lists a comment of his as a row of its own, and all results lead to the Library', async ({ page, apiUrl }) => {
    const word = unique('tardy')
    const title = `Commented ${unique('c')}`
    const id = await file(apiUrl, title, 'The lead writes a plan.')
    await api(apiUrl, `/v1/artifacts/${id}/annotations`, {
      revision: 1,
      quote: 'writes a plan',
      comment: `Too ${word}`,
    })
    await page.goto('/needs-you')
    await open(page, word)
    const row = option(page, `Too ${word}`)
    await expect(row).toContainText(/You, \d+ \p{L}+:/u)
    await expect(row).toContainText(title)
    // only his comment holds the word, so the document has no row of its own
    await expect(option(page, title)).toHaveCount(1)
    await row.click()
    await expect(page).toHaveURL(new RegExp(`/artifacts/${id}\\?at=writes`))

    await open(page, word)
    await option(page, 'All results').click()
    await expect(page).toHaveURL(new RegExp(`/library\\?q=${word}`))
    await expect(page.getByRole('list', { name: 'Found' })).toContainText(title)
  })

  test('drops a slow answer that arrives after a newer one', async ({ page, apiUrl }) => {
    const [first, second] = [unique('slow'), unique('quick')]
    const slowTitle = `Late ${unique('l')}`
    const quickTitle = `Early ${unique('e')}`
    await file(apiUrl, slowTitle, `The ${first} one.`)
    await file(apiUrl, quickTitle, `The ${second} one.`)
    const held = Promise.withResolvers<void>()
    const late = Promise.withResolvers<void>()
    await page.route(`**/v1/artifacts/search?q=${first}*`, async (route) => {
      await held.promise
      // the page gave the request up: there is nothing left to answer
      await route.continue().catch(() => undefined)
      late.resolve()
    })
    await page.goto('/needs-you')
    const asked = page.waitForRequest((request) => request.url().includes(`q=${first}`))
    await open(page, first)
    await asked
    await dialog(page).getByRole('combobox').fill(second)
    await expect(option(page, quickTitle)).toBeVisible()
    held.resolve()
    await late.promise
    await expect(option(page, quickTitle)).toBeVisible()
    await expect(option(page, slowTitle)).toHaveCount(0)
  })

  test('finds a chat by a word said in it, and Enter stands at the message', async ({ page }) => {
    const word = unique('quokka')
    const said = `The ${word} was said long ago.`
    const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
    const at = new Date(Date.now() - 200 * 60_000)
    const thread = await (async () => {
      try {
        // ended, so it stands in no rail another test reads
        const made = await makeChat(sql, unique('Zoo talk '), at, new Date())
        await addMessage(sql, made, { id: `find-${word}`, kind: 'news', author: 'thread', text: said, at })
        // two pages of talk after it: the chat reads back until it holds the message
        await sql`
          INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
          SELECT ${word} || '-' || i, ${made}, 'thread', 'news', 'Line ' || i, now() - (120 - i) * interval '1 minute'
          FROM generate_series(1, 120) AS i`
        await sql`
          INSERT INTO factory.thread_notes (thread, version, text, author, at)
          VALUES (${made}, 1, ${`Decided: the ${word}note stays.`}, 'thread', now())`
        return made
      } finally {
        await sql.end()
      }
    })()
    await page.goto('/needs-you')
    await open(page, word)
    const row = option(page, 'was said long ago').first()
    await expect(row).toContainText('Zoo talk')
    await expect(row).toContainText('ended')
    await expect(row).toHaveAttribute('data-highlighted', '')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/chats/${thread}$`))
    await expect(page.getByRole('region', { name: 'Conversation' }).getByText(said)).toBeInViewport()

    await open(page, `${word}note`)
    await option(page, `${word}note stays`).click()
    await expect(page).toHaveURL(new RegExp(`/chats/${thread}\\?tab=notes`))
    await expect(page.getByTestId('talk-side').getByText(`${word}note stays`)).toBeVisible()

    // the standing chat draws no plan pane: its notes open all the same
    await page.route(
      (url) => url.pathname === `/v1/threads/${thread}`,
      async (route) => {
        const response = await route.fetch()
        await route.fulfill({ response, json: { ...(await response.json()), standing: true } })
      },
    )
    await page.reload()
    await expect(page.getByTestId('talk-side').getByText(`${word}note stays`)).toBeVisible()
  })

  test('searches titles and says so while the text search is away', async ({ page, apiUrl }) => {
    const title = `Offline ${unique('o')}`
    const id = await file(apiUrl, title, 'Anything.')
    await page.route('**/v1/artifacts/search?*', (route) => route.abort())
    await page.goto('/needs-you')
    await open(page, title)
    await expect(dialog(page).getByText('Titles only: the text search does not answer')).toBeVisible()
    await option(page, title).click()
    await expect(page).toHaveURL(new RegExp(`/artifacts/${id}$`))
  })
})
