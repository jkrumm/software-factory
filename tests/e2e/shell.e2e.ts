import { expect, test } from './fixtures.ts'
import { badge, chip, expectLive, nav, unfoldBefore } from './shell-support.ts'
import { askHands, yoursCount } from './seed.ts'

const PLACES = [
  { label: 'Factory', path: '/', key: 'O' },
  { label: 'Yours', path: '/yours', key: 'Y' },
  { label: 'Documents', path: '/library', key: 'L' },
  { label: 'Work', path: '/work', key: 'C' },
  { label: 'Pulse', path: '/pulse', key: 'P' },
  { label: 'Figures', path: '/factory', key: 'F' },
] as const

test('the root is the Overview, the badge is the API count and no id leaks onto the page', async ({ page, apiUrl }) => {
  const count = await yoursCount(apiUrl)
  expect(count).toBeGreaterThan(1)
  await page.goto('/')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByTestId('overview-counts')).toBeVisible()
  await expect(badge(page)).toHaveText(String(count))
  // no internal id reaches the screen
  expect(await page.locator('main').innerText()).not.toMatch(/issue_\d+|lead-\d+/)
})

test('every address a screen had before leads to the place that took it', async ({ page }) => {
  for (const [from, to] of [
    // the list that stood here, by one of its filters; without one it is the Flow room
    ['/flow?project=argo', /\/work\?.*argo/],
    ['/chain', /\/work\?.*as=chain/],
    ['/artifacts', /\/reading$/],
    ['/accounts', /\/subscriptions$/],
    ['/throughput', /\/factory$/],
    ['/capacity', /\/factory$/],
    ['/targets', /\/factory$/],
    ['/improve', /\/factory$/],
    ['/checkpoints/unknown', /\/needs-you\?.*item=unknown/],
    ['/kit', /\/$/],
    ['/projects', /\/factory#projects$/],
  ] as const) {
    await page.goto(from)
    await expect(page, from).toHaveURL(to)
  }
})

test('the six places open from the rail, and from G then O, L, Y, C, P and F', async ({ page }) => {
  await page.goto('/needs-you')
  await unfoldBefore(page)
  for (const { label, path } of PLACES) {
    await nav(page)
      .getByRole('link', { name: new RegExp(`^${label}`) })
      .click()
    await expect(page).toHaveURL(new RegExp(`${path}$`))
  }
  await page.locator('main').click()
  for (const { path, key } of [...PLACES].reverse()) {
    await page.keyboard.press('g')
    await page.keyboard.press(key.toLowerCase())
    await expect(page).toHaveURL(new RegExp(`${path}$`))
  }
})

test.describe('with nothing waiting on the owner', () => {
  // page.route does not see requests a service worker answers
  test.use({ serviceWorkers: 'block' })

  test('the header has no count', async ({ page }) => {
    await page.route('**/v1/yours*', async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { head: { count: number } }
      body.head.count = 0
      await route.fulfill({ response, json: body })
    })
    await page.goto('/work')
    await expectLive(page)
    await expect(nav(page)).toBeVisible()
    await expect(page.getByTestId('header-yours')).toHaveCount(0)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })
})

test('the palette opens on Mod+K, filters, navigates on Enter, closes on Escape and gives focus back', async ({
  page,
}) => {
  await page.goto('/needs-you')
  const trigger = page.getByRole('button', { name: 'Find', exact: true })
  await trigger.focus()
  const dialog = page.getByRole('dialog')

  await page.keyboard.press('ControlOrMeta+K')
  await expect(dialog).toBeVisible()
  const input = dialog.getByRole('combobox')
  await expect(input).toBeFocused()
  await input.fill('go to figures')
  await expect(dialog.getByRole('option', { name: /Go to Figures/ })).toHaveAttribute('data-highlighted', '')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/factory$/)

  await trigger.focus()
  await page.keyboard.press('ControlOrMeta+K')
  await expect(dialog).toBeVisible()
  await expect(input).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()

  await page.keyboard.press('ControlOrMeta+K')
  await dialog.getByRole('combobox').fill('theme: light')
  await page.keyboard.press('Enter')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.keyboard.press('ControlOrMeta+K')
  await dialog.getByRole('combobox').fill('theme: dark')
  await page.keyboard.press('Enter')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('a new thing that waits on the owner moves the badge without a reload, and the chip says Live', async ({
  page,
  apiUrl,
}) => {
  await page.goto('/needs-you')
  const before = await yoursCount(apiUrl)
  await expect(badge(page)).toHaveText(String(before))
  await expectLive(page)
  await page.evaluate('window.__kept = true')

  await askHands(apiUrl, 'Live update')
  await expect(badge(page)).toHaveText(String(before + 1))
  await expectLive(page)
  expect(await page.evaluate('window.__kept')).toBe(true)
})

test.describe('without the event stream', () => {
  test.use({ serviceWorkers: 'block' })
  test.setTimeout(60_000)

  test('the chip says Polling and the count still follows within the polling interval', async ({ page, apiUrl }) => {
    await page.route('**/v1/stream*', (route) => route.abort())
    await page.goto('/needs-you')
    const before = await yoursCount(apiUrl)
    await expect(chip(page)).toHaveText(/Polling/)
    await expect(badge(page)).toHaveText(String(before))

    await askHands(apiUrl, 'Polled update')
    await expect(badge(page)).toHaveText(String(before + 1), { timeout: 25_000 })
    await expect(chip(page)).toHaveText(/Polling/)
  })
})

test('offline after one load: the shell comes from the service worker and the header says Offline', async ({
  page,
  context,
}) => {
  await page.goto('/needs-you')
  await expectLive(page)
  await page.evaluate('navigator.serviceWorker.ready.then(() => true)')
  // the snapshot is written to storage a moment after the data arrives
  await expect.poll(() => page.evaluate("localStorage.getItem('console-snapshot')?.includes('counts')")).toBe(true)
  // the worker controls the page from its next load on
  await page.reload()
  await expect.poll(() => page.evaluate('navigator.serviceWorker.controller !== null')).toBe(true)

  await context.setOffline(true)
  await page.reload()
  await expect(nav(page)).toBeVisible()
  await expect(chip(page)).toHaveText(/Offline/)
})

test('the listener serves without any header and refuses a write', async ({ playwright, consoleUrl }) => {
  const anonymous = await playwright.request.newContext({ baseURL: consoleUrl, extraHTTPHeaders: {} })
  for (const path of ['/', '/v1/needs', '/manifest.webmanifest']) {
    expect((await anonymous.get(path)).status(), path).toBe(200)
  }
  expect((await anonymous.post('/v1/issues', { data: {} })).status()).toBe(405)
  await anonymous.dispose()
})

test('the app is installable: a manifest with its icons and an active service worker', async ({ page, request }) => {
  const response = await request.get('/manifest.webmanifest')
  expect(response.status()).toBe(200)
  const manifest = (await response.json()) as {
    name: string
    start_url: string
    display: string
    icons: { src: string; sizes: string }[]
  }
  expect(manifest).toMatchObject({ name: 'Software Factory', start_url: '/', display: 'standalone' })
  expect(manifest.icons.map((icon) => icon.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']))
  for (const icon of manifest.icons) {
    const png = await request.get(icon.src)
    expect(png.status(), icon.src).toBe(200)
    expect(png.headers()['content-type'], icon.src).toContain('image/png')
  }

  await page.goto('/')
  await expect
    .poll(() => page.evaluate('navigator.serviceWorker.ready.then((r) => r.active?.state ?? null)'))
    .toBe('activated')
  await page.reload()
  await expect.poll(() => page.evaluate('navigator.serviceWorker.controller?.state ?? null')).toBe('activated')
})
