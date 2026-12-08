/**
 * `make shot [SHOT_ROUTES="/ /work"]`: the design round's shots over one seeded world. global-setup.ts boots it (the Console served
 * from apps/console/dist), then `basalt-ui shot <route…> --base <its url>` writes into apps/console/.shots/seeded, emptied first, so
 * metrics.json and board.html hold the seeded data. Playwright resolves from the workspace: no symlink, no install in the app.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { FullConfig } from '@playwright/test'
import globalSetup from './global-setup.ts'

const APP = join(import.meta.dir, '..', '..', 'apps', 'console')
const OUT = '.shots/seeded'

const routes = process.argv.slice(2)
const teardown = await globalSetup({ workers: 1 } as FullConfig)
try {
  const base = process.env.E2E_CONSOLE_URL
  if (!base) throw new Error('the seeded world names no E2E_CONSOLE_URL')
  await rm(join(APP, OUT), { recursive: true, force: true })
  const shot = Bun.spawn(
    ['./node_modules/.bin/basalt-ui', 'shot', ...(routes.length ? routes : ['/']), '--base', base, '--out', OUT],
    {
      cwd: APP,
      stdout: 'inherit',
      stderr: 'inherit',
    },
  )
  process.exitCode = await shot.exited
} finally {
  await teardown()
}
