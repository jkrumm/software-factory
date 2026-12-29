import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { yoursCount } from './seed.ts'
import { badge, expectLive, nav, pickFilter } from './shell-support.ts'

/**
 * The frame at the four sizes the Console is judged at: the rail or the section bar with its places, the header's needs
 * count and connection (each drawn only when it says something), no build fact and no top line, the filters in each page
 * bar, and nothing scrolling the document.
 */

const PLACES = ['Factory', 'Yours', 'Work', 'Results', 'Limits', 'Documents']
// the bar's middle one is an act, a button and no place
const BAR = ['Factory', 'Yours', 'Chats', 'Find']
const SIZES = [
  { width: 1800, height: 1200 },
  { width: 1280, height: 800 },
  { width: 900, height: 1200 },
  { width: 390, height: 844 },
] as const

const sideways = (page: Page) =>
  page.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth')
// the Factory card above the places and the chats under them link too: neither is a place
const placeNames = (page: Page) =>
  nav(page)
    .locator('a:not([data-slot="shell-rail-block-link"]):not([data-slot="shell-rail-block"] a)')
    // a folded section's links are not on screen
    .filter({ visible: true })
    // a badge's count or a dot's words follow the name
    .evaluateAll((els) =>
      els.map((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/(,.*|,? ?\d+)$/, '')),
    )

for (const size of SIZES) {
  const phone = size.width < 840

  test.describe(`${size.width}x${size.height}`, () => {
    test.use({ viewport: size })

    test('the header names the page, counts what needs the owner and draws the connection only when it is not live', async ({
      page,
      apiUrl,
    }) => {
      const count = await yoursCount(apiUrl)
      await page.goto('/work')
      await expect(nav(page)).toBeVisible()
      await expectLive(page)
      await expect(page.locator('[aria-label="Status"]')).toHaveCount(0)
      // no top line, no pace and no build fact anywhere in the frame
      await expect(page.getByTestId('flow-line')).toHaveCount(0)
      await expect(page.getByTestId('build-age')).toHaveCount(0)
      const frame = page.locator('body')
      for (const words of [/recent pace/i, /\bbuild\b.*(ago|just now)/i, /\bUp\b\s+\d/, /Server\s+\S+/])
        await expect(nav(page)).not.toContainText(words)
      await expect(frame.getByText(/above recent pace/i)).toHaveCount(0)
      if (phone) {
        await expect(page.getByTestId('header-yours')).toBeHidden()
        await expect(nav(page).getByRole('link', { name: /^Yours/ })).toContainText(String(count))
      } else await expect(badge(page)).toHaveText(String(count))
      expect(await sideways(page)).toBeLessThanOrEqual(0)
    })

    test(
      phone ? 'the section bar holds five places and no More' : 'the rail lists the six places',
      async ({ page }) => {
        await page.goto('/needs-you')
        await expect(nav(page)).toBeVisible()
        if (phone) {
          const bar = await nav(page).boundingBox()
          expect(bar?.y ?? 0).toBeGreaterThan(size.height / 2)
          expect((await placeNames(page)).map((name) => name.trim())).toEqual(BAR)
          await expect(nav(page).getByRole('button', { name: 'New chat' })).toBeVisible()
          await expect(page.getByRole('button', { name: /^More/ })).toHaveCount(0)
        } else {
          expect((await placeNames(page)).map((name) => name.trim())).toEqual(PLACES)
          const box = await nav(page).boundingBox()
          expect(box?.x ?? 999).toBeLessThan(40)
        }
      },
    )

    test('Work keeps its filters in its table and writes them to the address', async ({ page }) => {
      await page.goto('/work')
      await expect(nav(page)).toBeVisible()
      await page
        .locator('[data-slot="page-bar-controls"]')
        .getByRole('button', { name: /Filter$/ })
        .click()
      await page.getByRole('dialog').getByRole('button', { name: 'Project', exact: true }).click()
      await page
        .getByRole('dialog')
        .getByRole('checkbox', { name: /quartz|argo/ })
        .first()
        .check()
      await expect(page).toHaveURL(/\/work\?project=/)
      expect(await sideways(page)).toBeLessThanOrEqual(0)
    })
  })
}

test('the rail collapses to icons and keeps the choice across a reload', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('sidebar-logo').first()).toBeVisible()
  const width = async () => (await nav(page).boundingBox())?.width ?? 0
  const open = await width()
  await page
    .getByRole('button', { name: /sidebar/i })
    .first()
    .click()
  await expect.poll(width).toBeLessThan(open / 2)
  await page.reload()
  await expect.poll(width).toBeLessThan(open / 2)
  await page
    .getByRole('button', { name: /sidebar/i })
    .first()
    .click()
  await expect.poll(width).toBeCloseTo(open, 0)
})

test('the addresses of before keep opening what they opened', async ({ page }) => {
  const pressed = (name: string) =>
    page.locator('[data-slot="section-controls"]').getByRole('button', { name, exact: true })
  await page.goto('/improve?days=30')
  await expect(page).toHaveURL(/\/results\/fast\?(?=.*days=30d)(?=.*open=targets)/)
  await expect(page.getByTestId('fast-fold-targets').getByRole('button', { name: 'Window: 30 days' })).toBeVisible()
  await page.goto('/throughput?hours=336')
  await expect(page).toHaveURL(/\/factory\?hours=14d$/)
  await expect(pressed('14 days')).toHaveAttribute('aria-pressed', 'true')
  await page.goto('/?project=argo&state=inWork')
  await expect(page).toHaveURL(/\/work\?/)
  expect(new URL(page.url()).searchParams.get('project')).toBe('argo')
  await expect(page.locator('main [data-activatable][tabindex]').first()).toContainText('argo')
})

/** One open Decision as a row, on any Issue the world has. */
async function plantDecision(): Promise<void> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  await sql`INSERT INTO factory.decisions
    (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
    SELECT 'decision_frame', 'e2e-frame', id, 'argo', 1, 'Which date format should argo use?', 'ISO', 'Read the export.',
      '[{"label":"ISO","reversible":true,"cost":"none"},{"label":"local","reversible":true,"cost":"none"}]'::jsonb,
      '{"consequence":"The lead takes ISO.","default":"ISO","waitMinutes":600}'::jsonb, now()
    FROM factory.issues WHERE title = 'Pick a database' LIMIT 1 ON CONFLICT DO NOTHING`
  await sql`INSERT INTO factory.decision_steps (decision_id, step, outcome, at) VALUES ('decision_frame', 'owner', 'open', now())
    ON CONFLICT DO NOTHING`
  await sql.end()
}

test('Needs you: the page bar narrows to one kind, and a kind with nothing waiting links back', async ({ page }) => {
  // a spec that ran before in this shard may have answered or put off every Decision of the seed
  await plantDecision()
  // a row written here goes round the API, so a kept answer from before it would still be served: name the change, as
  // a page that heard of it on the stream does
  const read = await page.request.get('/v1/needs', { headers: { 'x-factory-since': String(Date.now()) } })
  expect(await read.text()).toContain('decision_frame')
  await page.goto('/needs-you')
  await pickFilter(page, 'Kind', /^Decisions/)
  await expect(page).toHaveURL(/kind=decision/)
  const group = (name: string) => page.getByRole('main').getByRole('region', { name, exact: true })
  await expect(group('Decisions')).toHaveCount(1)
  for (const name of ['Reviews', 'Errands', 'Quarantined signals']) await expect(group(name)).toHaveCount(0)
})
