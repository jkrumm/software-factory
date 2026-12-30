import { join } from 'node:path'
import { patient } from '../scenarios/patience.ts'
import { PROXIED } from '../tailnet-proxy.ts'
import { defineConfig, devices } from '@playwright/test'

// A worker's own world (tests/e2e/global-setup.ts boots one per worker and lists them in E2E_WORLDS): the config is loaded in
// every worker with TEST_PARALLEL_INDEX set, and the `E2E_*` variables the tests read become that world's.
const worlds = process.env.E2E_WORLDS
const slot = process.env.TEST_PARALLEL_INDEX
if (worlds && slot !== undefined)
  Object.assign(process.env, (JSON.parse(worlds) as Record<string, string>[])[Number(slot)])

// tests/e2e/wide/ walks every screen at the other widths and themes: nightly (`make e2e-walks`), or named by a lead.
const notWide = process.env.E2E_WIDE === '1' ? [] : ['**/wide/**']

/**
 * Run as `bunx --bun playwright test -c tests/e2e/playwright.config.ts` (`make e2e`). The global setup boots the server and
 * seeds it; the tests reach it through `E2E_CONSOLE_URL` (see fixtures.ts). `*.e2e.ts` keeps `bun test ./tests` away.
 */
export default defineConfig({
  // E2E_TEST: the words of one test's title, matched as plain text
  ...(process.env.E2E_TEST ? { grep: new RegExp(process.env.E2E_TEST.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) } : {}),
  testDir: import.meta.dir,
  testMatch: '**/*.e2e.ts',
  outputDir: join(import.meta.dir, 'out', 'results'),
  globalSetup: './global-setup.ts',
  // A local run spreads the files over three workers, each with a world of its own (global-setup.ts); CI runs two per shard
  // (`E2E_WORKERS=<n>` sets it, `--workers=<n>` wins). `make e2e E2E_FILES` passes `--workers` as the files named when fewer than three.
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : process.env.CI ? 1 : 3,
  fullyParallel: false,
  retries: 0,
  // In a test slot (FACTORY_JUNIT_DIR is set) and in a pull request's CI run the run stops at the first failing test: one broken
  // screen used to fail the rest of its file one 30 s timeout at a time, and a red CI shard ran all its other tests before the
  // fail-fast matrix cancelled the others. A test running in another worker then ends "interrupted" and is listed beside the
  // failure. Master pushes and the nightly runs run every test; `--max-failures=0` does too.
  maxFailures: process.env.FACTORY_JUNIT_DIR || process.env.GITHUB_EVENT_NAME === 'pull_request' ? 1 : 0,
  // stretched by the host's load when the run starts (Issue 719): a screenshot that takes 3 s idle took 35 s at load 40
  timeout: patient(30_000),
  expect: { timeout: patient(10_000) },
  // `factory slot run` sets FACTORY_JUNIT_DIR and posts what is left there as the run's test results.
  reporter: process.env.FACTORY_JUNIT_DIR
    ? [
        ['list'],
        ['junit', { outputFile: `${process.env.FACTORY_JUNIT_DIR}/e2e.xml`, includeRetries: true }],
        ['./again-reporter.ts'],
      ]
    : [['list'], ['./again-reporter.ts']],
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1800, height: 1200 },
    // the tests are the owner's browser behind the tailnet's proxy: without its header a write carries no owner token
    extraHTTPHeaders: PROXIED,
  },
  // The screenshot files walk every screen in full-page shots, which grow a renderer to 700 MiB and more: three at once put
  // the whole suite over its 4 GiB (project.yaml `budgets.peak`). One at a time, listed first so it runs beside the rest.
  projects: [
    {
      name: 'screenshots',
      testMatch: 'screenshots-*.e2e.ts',
      testIgnore: notWide,
      workers: 1,
      use: { browserName: 'chromium' },
    },
    { name: 'chromium', testIgnore: ['screenshots-*.e2e.ts', ...notWide], use: { browserName: 'chromium' } },
  ],
})
