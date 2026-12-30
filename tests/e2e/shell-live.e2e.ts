import { expect, test } from './fixtures.ts'
import { badge, chip, expectLive } from './shell-support.ts'
import { askHands, yoursCount } from './seed.ts'

// the first test restarts the server, which comes back on another port
test.describe.configure({ mode: 'serial' })
// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

test('after the server restarts, a new checkpoint appears without a reload and the chip is Live again', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000)
  const control = process.env.E2E_CONTROL_URL
  await page.goto('/yours')
  await expectLive(page)
  await page.evaluate('window.__kept = true')

  const restarting = request.post(`${control}/restart`)
  await expect(chip(page)).toBeVisible()
  const apiUrl = await (await restarting).text()

  const before = await yoursCount(apiUrl)
  await expect(badge(page)).toHaveText(String(before), { timeout: 30_000 })
  await askHands(apiUrl, 'After the restart')
  await expect(badge(page)).toHaveText(String(before + 1), { timeout: 30_000 })
  await expectLive(page, 30_000)
  expect(await page.evaluate('window.__kept')).toBe(true)
})

test('after the stream drops, the count follows by polling and the chip is Live again with the stream', async ({
  page,
  apiUrl,
}) => {
  test.setTimeout(90_000)
  // gives every stream the page opens a switch, so the test can cut the open one under the app
  await page.addInitScript(`
    const native = window.fetch
    window.__drops = []
    window.fetch = (input, init) => {
      if (!String(input).includes('/v1/stream')) return native(input, init)
      const drop = new AbortController()
      window.__drops.push(() => drop.abort(new TypeError('network error')))
      return native(input, { ...init, signal: AbortSignal.any([init.signal, drop.signal]) })
    }
  `)
  await page.goto('/yours')
  await expectLive(page)
  await page.evaluate('window.__kept = true')
  const before = await yoursCount(apiUrl)
  await expect(badge(page)).toHaveText(String(before))

  await page.route('**/v1/stream*', (route) => route.abort())
  await page.evaluate('window.__drops.forEach((drop) => drop())')
  await expect(chip(page)).toHaveText(/^Polling \d{1,2}:\d\d$/, { timeout: 30_000 })
  await askHands(apiUrl, 'While the stream is down')
  await expect(badge(page)).toHaveText(String(before + 1), { timeout: 30_000 })

  await page.unroute('**/v1/stream*')
  await expectLive(page, 40_000)
  expect(await page.evaluate('window.__kept')).toBe(true)
})

test.describe('a persisted snapshot', () => {
  test('never hides what the API says now', async ({ page, apiUrl }) => {
    await page.goto('/yours')
    await expectLive(page)
    // the count of the rail and the sentence of the page come from the `yours` read
    await expect
      .poll(() =>
        page.evaluate(`(JSON.parse(localStorage.getItem('console-snapshot') ?? '{}').clientState?.queries ?? [])
          .some((query) => query.queryKey[0] === 'yours' && query.state.data)`),
      )
      .toBe(true)

    await page.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem('console-snapshot') ?? '{}')
      const query = stored.clientState.queries.find((q: { queryKey: unknown[] }) => q.queryKey[0] === 'yours')
      if (!query) throw new Error('the snapshot holds no yours read')
      query.state.dataUpdatedAt = Date.now()
      query.state.data.head.count = 0
      query.state.data.head.sentence = 'Nothing is yours'
      query.state.data.matters = []
      stored.timestamp = Date.now()
      localStorage.setItem('console-snapshot', JSON.stringify(stored))
    })
    await page.reload()

    const truth = await yoursCount(apiUrl)
    expect(truth).toBeGreaterThan(0)
    await expect(badge(page)).toHaveText(String(truth))
    await expect(page.getByText('Nothing is yours')).toHaveCount(0)
  })
})
