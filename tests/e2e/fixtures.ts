import { test as base, type Page } from '@playwright/test'
import { watchNetwork } from './network.ts'

export { expect } from '@playwright/test'

function fromEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: the global setup starts the server`)
  return value
}

/**
 * `baseURL` and `consoleUrl` are the Console listener itself (reads need no header: the perimeter is the tailnet ACL;
 * a write gets the owner's token behind the proxy header `playwright.config.ts` sends);
 * `apiUrl` is the main port of the server running now, where the tests read the truth and file new things.
 */
/**
 * The instant the suite reads as now: `E2E_PAGE_CLOCK` (an ISO instant) when set, else the wall clock. A run with it set
 * fixes every page's clock to that instant too (`page` below), so a fixture and the page agree on the hour, whatever
 * the hour the run is made in. Unset, the suite runs on real time.
 */
export const suiteNow = (): number => {
  const fixed = process.env.E2E_PAGE_CLOCK
  if (!fixed) return Date.now()
  const at = Date.parse(fixed)
  if (Number.isNaN(at)) throw new Error(`E2E_PAGE_CLOCK is not an ISO instant: ${fixed}`)
  return at
}

/** What every page a test reads gets before its first load; the `page` fixture does it, a page a test makes itself needs it too. */
export async function preparePage(page: Page): Promise<void> {
  if (process.env.E2E_PAGE_CLOCK) await page.clock.setFixedTime(suiteNow())
  watchNetwork(page)
}

export const test = base.extend<{ apiUrl: string; consoleUrl: string }>({
  // every page is followed from its first request, for `networkQuiet`
  // and its routes are dropped before it closes: a handler still in `route.fetch` would fail the next test
  page: async ({ page }, use) => {
    await preparePage(page)
    await use(page)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  },
  // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright reads the fixture's destructuring pattern; {} is the only form it accepts
  baseURL: async ({}, use) => use(fromEnv('E2E_CONSOLE_URL')),
  // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright reads the fixture's destructuring pattern; {} is the only form it accepts
  consoleUrl: async ({}, use) => use(fromEnv('E2E_CONSOLE_URL')),
  // asked per test: shell-live restarts the server, which comes back on another port
  // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright reads the fixture's destructuring pattern; {} is the only form it accepts
  apiUrl: async ({}, use) => use(await (await fetch(`${fromEnv('E2E_CONTROL_URL')}/api-url`)).text()),
})
