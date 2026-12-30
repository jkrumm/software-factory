/**
 * `make old-bundle [BASE=<commit>]`: a page stays open while the server moves on, so the Console of an older commit is tried
 * against today's server. Over one seeded world (global-setup.ts) the old and the present build's Overview stand side by
 * side, and the reads of `/v1` each sends are counted for a minute with nothing filed and a minute with two requests for the
 * owner's hands. It fails when the old page asks in a storm, shows the error page or misses the two in its count.
 *
 * The argument is the folder of the old build (`apps/console/dist` of that commit).
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, expect } from '@playwright/test'
import type { Browser, FullConfig, Page } from '@playwright/test'
import { PROXIED } from '../tailnet-proxy.ts'
import { serveBuild } from './build-swap.ts'
import globalSetup from './global-setup.ts'
import { networkQuiet, watchNetwork } from './network.ts'
import { askHands, yoursCount } from './seed.ts'
import { badge, nav } from './shell-support.ts'

/** A page of a day ago reads about ten lists for each change and polls once a minute: about 35 in the busy minute. A storm makes over 120. */
const MOST_READS = 60
const MINUTE_MS = 60_000
const QUIET_WITHIN_MS = 30_000

interface Tried {
  name: string
  page: Page
  /** how often each address was read in the minute being counted */
  reads: Map<string, number>
}

async function open(browser: Browser, name: string, url: string): Promise<Tried> {
  // no service worker: the page stays the build it loaded, and every read it sends is its own
  const context = await browser.newContext({
    viewport: { width: 1800, height: 1200 },
    extraHTTPHeaders: PROXIED,
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  const tried: Tried = { name, page, reads: new Map() }
  page.on('request', (request) => {
    const { pathname, search, searchParams } = new URL(request.url())
    if (!pathname.startsWith('/v1/') || pathname.endsWith('/stream')) return
    // each read of a batch counts as one
    const asked = pathname === '/v1/batch' ? searchParams.getAll('read') : [`${pathname}${search}`]
    for (const address of asked) tried.reads.set(address, (tried.reads.get(address) ?? 0) + 1)
  })
  watchNetwork(page)
  await page.goto(url)
  await nav(page).waitFor()
  return tried
}

/** Counts every page's reads over one minute while `during` runs, prints them by address and says who asked too often. */
async function minute(title: string, pages: Tried[], during: () => Promise<void>): Promise<string[]> {
  for (const { reads } of pages) reads.clear()
  await Promise.all([Bun.sleep(MINUTE_MS), during()])
  const counted = pages.map(({ name, reads }) => ({ name, reads: [...reads].sort((a, b) => b[1] - a[1]) }))
  const failures: string[] = []
  for (const { name, reads } of counted) {
    const total = reads.reduce((sum, [, times]) => sum + times, 0)
    console.log(`\n${name}, ${title}: ${total} reads`)
    for (const [address, times] of reads) console.log(`${String(times).padStart(4)}  ${address}`)
    if (name === 'old page' && total > MOST_READS)
      failures.push(`${name}, ${title}: ${total} reads, at most ${MOST_READS}`)
  }
  return failures
}

const oldBuild = process.argv[2]
if (!oldBuild) throw new Error('name the folder of the old Console build (`make old-bundle` builds it)')

const teardown = await globalSetup({ workers: 1 } as FullConfig)
let browser: Browser | undefined
let site: Awaited<ReturnType<typeof serveBuild>> | undefined
const dir = await mkdtemp(join(tmpdir(), 'console-old-'))
try {
  const { E2E_CONSOLE_URL: consoleUrl, E2E_API_URL: apiUrl } = process.env
  if (!consoleUrl || !apiUrl) throw new Error('the seeded world names no Console or API address')
  site = await serveBuild(dir, consoleUrl, resolve(oldBuild))
  browser = await chromium.launch()
  const old = await open(browser, 'old page', site.url)
  const pages = [old, await open(browser, 'present page', consoleUrl)]
  for (const { page } of pages) await networkQuiet(page, { timeout: QUIET_WITHIN_MS })

  const before = await yoursCount(apiUrl)
  const failures = [
    ...(await minute('a minute with nothing filed', pages, async () => {})),
    ...(await minute('a minute with two Errands', pages, async () => {
      await askHands(apiUrl, 'Filed at the start of the minute')
      await Bun.sleep(MINUTE_MS / 2)
      await askHands(apiUrl, 'Filed half a minute in')
    })),
  ]

  if (await old.page.getByText('This screen could not be drawn').isVisible())
    failures.push('old page: it shows the error page')
  // an older shell kept its count in the header, today's on the rail
  const count = badge(old.page).or(old.page.getByTestId('header-yours').locator('span')).first()
  const wanted = String(before + 2)
  await expect(count)
    .toHaveText(wanted, { timeout: 5000 })
    .catch(async () => {
      const shown = await count.textContent({ timeout: 1000 }).catch(() => null)
      failures.push(`old page: its count shows ${shown ?? 'nothing'}, with both Errands it is ${wanted}`)
    })

  console.log(failures.length ? `\nold-bundle failed:\n${failures.join('\n')}` : '\nold-bundle passed')
  if (failures.length) process.exitCode = 1
} finally {
  await browser?.close()
  await site?.stop()
  await teardown()
  await rm(dir, { recursive: true, force: true })
}
