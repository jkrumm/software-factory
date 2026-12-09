/**
 * `make words [WORDS_ROUTES="/ /reading"]`: the words a person reads in the main area of each place at 1800 by 1200, over one seeded
 * world (the same boot as `make shot`). A word is a run of characters with a letter or digit in it; only text that is on screen
 * counts (a hidden or clipped element, a screen-reader-only label and a tooltip that is not open do not). The table is the
 * evidence of the text sweep (docs/plan/console-simplify): `bun tests/e2e/words.ts` prints one row per place.
 */
import { chromium } from '@playwright/test'
import type { FullConfig } from '@playwright/test'
import { PROXIED } from '../tailnet-proxy.ts'
import globalSetup from './global-setup.ts'

const PLACES: Record<string, string> = {
  Pulse: '/',
  Reading: '/reading',
  'Needs you': '/needs-you',
  Work: '/work',
  Factory: '/factory',
}

const argv = process.argv.slice(2)
const routes = argv.length ? argv : Object.values(PLACES)

/** Runs in the page: the words of the text nodes inside `main` that a person can see. */
function wordsOnScreen(): string[] {
  const main = document.querySelector('main')
  if (!main) return []
  const words: string[] = []
  const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement
    if (!parent || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(parent.tagName)) continue
    if (!parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const box = parent.getBoundingClientRect()
    if (box.width <= 1 || box.height <= 1) continue
    for (const word of (node.textContent ?? '').split(/\s+/)) if (/[\p{L}\p{N}]/u.test(word)) words.push(word)
  }
  return words
}

const teardown = await globalSetup({ workers: 1 } as FullConfig)
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  browser = await chromium.launch()
  const base = process.env.E2E_CONSOLE_URL
  if (!base) throw new Error('the seeded world names no E2E_CONSOLE_URL')
  const context = await browser.newContext({ viewport: { width: 1800, height: 1200 }, extraHTTPHeaders: PROXIED })
  try {
    const page = await context.newPage()
    const rows: string[] = []
    for (const route of routes) {
      await page.goto(new URL(route, base).href)
      await page.getByRole('navigation', { name: 'Primary' }).waitFor()
      // settled: the count is the same twice, a second apart (the page streams and loads its figures)
      let count = -1
      let words: string[] = []
      for (let tries = 0; tries < 20; tries++) {
        await page.waitForTimeout(1000)
        words = await page.evaluate(wordsOnScreen)
        if (words.length === count) break
        count = words.length
      }
      rows.push(`${route}\t${words.length}`)
      if (process.env.WORDS_DUMP) console.log(`--- ${route}\n${words.join(' ')}`)
    }
    console.log(`route\twords\n${rows.join('\n')}`)
  } finally {
    await context.close()
  }
} finally {
  await browser?.close()
  await teardown()
}
