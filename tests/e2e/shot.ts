/**
 * `make shot [SHOT_ROUTES="/ /work"]`: the design round's shots over one seeded world. global-setup.ts boots it (the Console served
 * from apps/console/dist), then `basalt-ui shot <route…> --base <its url> --profile app` (four widths and the named `states` of .basalt/) writes into apps/console/.shots/seeded, emptied first, so
 * metrics.json and board.html hold the seeded data. The seeded world has no plan folder, so the shots go through a loopback proxy that
 * answers the plan roadmap and the machines with the e2e fixtures (`roadmap-fixture.ts`, `machines-fixture.ts`) and forwards the rest: the Pulse's plan card shows plans, not its empty arm. Playwright resolves from the workspace: no symlink, no install in the app.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { FullConfig } from '@playwright/test'
import globalSetup from './global-setup.ts'
import { machinesFixture, machineUseFixture } from './machines-fixture.ts'
import { roadmapOf } from './roadmap-fixture.ts'

const APP = join(import.meta.dir, '..', '..', 'apps', 'console')
const OUT = '.shots/seeded'

const routes = process.argv.slice(2)
const teardown = await globalSetup({ workers: 1 } as FullConfig)
try {
  const base = process.env.E2E_CONSOLE_URL
  if (!base) throw new Error('the seeded world names no E2E_CONSOLE_URL')
  await rm(join(APP, OUT), { recursive: true, force: true })
  const upstream = new URL(base)
  const proxy = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/v1/plan-roadmap') return Response.json(roadmapOf(Date.now()))
      // the seeded world configures no step host
      if (url.pathname === '/v1/machines') return Response.json(machinesFixture())
      if (url.pathname === '/v1/machine-use')
        return Response.json(machineUseFixture(Number(url.searchParams.get('hours'))))
      url.protocol = upstream.protocol
      url.host = upstream.host
      return fetch(new Request(url, request))
    },
  })
  const shot = Bun.spawn(
    [
      './node_modules/.bin/basalt-ui',
      'shot',
      ...(routes.length ? routes : ['/']),
      '--profile',
      'app',
      '--base',
      proxy.url.origin,
      '--out',
      OUT,
    ],
    {
      cwd: APP,
      stdout: 'inherit',
      stderr: 'inherit',
    },
  )
  process.exitCode = await shot.exited
  await proxy.stop()
} finally {
  await teardown()
}
