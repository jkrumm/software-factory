/**
 * `make shot SHOT_SEEDED=1 [SHOT_ROUTES="/ /work"]`: the design round's shots over one seeded world, for a run with no live server. global-setup.ts boots it (the Console served
 * from apps/console/dist), then `basalt-ui shot <route…> --base <its url> --profile app` (four widths; a bare run adds the named `states` of .basalt/) writes into apps/console/.shots/seeded, emptied first, so
 * metrics.json and board.html hold the seeded data. The seeded world has no plan folder, so the shots go through a loopback proxy that
 * answers the routes the fixtures answer (each `*-fixture.ts` exports `shotAnswers`, read by shot-answers.ts) and forwards the rest: the plan cards show plans, not its empty arm, and the Overview a day with work.
 * `SHOT_LIMIT=1` gives the Overview a limit to name, `SHOT_PRODUCTS` says how many products stand under its clock (34). Playwright resolves from the workspace: no symlink, no install in the app.
 */
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SQL } from 'bun'
import type { SeededChain } from './seed-chain.ts'
import type { SeededHistory } from './seed-history.ts'
import { seedResults } from './seed-results.ts'
import { type SeededChat, seedPlanShots, shotChips } from './seed-thread.ts'
import type { FullConfig } from '@playwright/test'
import globalSetup from './global-setup.ts'
import { matches, type ShotRequest, shotAnswers } from './shot-answers.ts'

const APP = join(import.meta.dir, '..', '..', 'apps', 'console')
const OUT = '.shots/seeded'

const teardown = await globalSetup({ workers: 1 } as FullConfig)
try {
  // `{plan}`, `{none}`, `{many}` and `{long}` in a route are chats seeded here: a plan, no plan, 56 plans, a plan of 130 steps, `{results}` one with shipped results and marks
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const plans = await seedPlanShots(sql)
  const chats = { ...plans, results: (await seedResults(sql, process.env.E2E_DATA_DIR ?? '')).thread }
  await sql.end()
  // `{working}` is a change with a lead on it, `{done}` a shipped one
  const history = JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory
  const chain = JSON.parse(process.env.E2E_CHAIN ?? '{}') as SeededChain
  const all = {
    ...chats,
    shown: (JSON.parse(process.env.E2E_CHATS ?? '{}') as SeededChat).shown,
    working: history.working.replace('issue_', ''),
    rich: history.rich.replace('issue_', ''),
    done: chain.done.replace('issue_', ''),
  }
  const routes = process.argv
    .slice(2)
    .map((route) =>
      route.replace(/\{(plan|none|many|long|results|shown|working|rich|done)\}/g, (_, key: keyof typeof all) =>
        String(all[key]),
      ),
    )
  const base = process.env.E2E_CONSOLE_URL
  if (!base) throw new Error('the seeded world names no E2E_CONSOLE_URL')
  await rm(join(APP, OUT), { recursive: true, force: true })
  const chipsFile = join(tmpdir(), `factory-shot-chips-${process.pid}.json`)
  await Bun.write(chipsFile, JSON.stringify({ v: 1, value: shotChips(new Date()) }))
  const upstream = new URL(base)
  const answers = await shotAnswers()
  const proxy = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      const forward = async (): Promise<Response> => {
        const target = new URL(request.url)
        target.protocol = upstream.protocol
        target.host = upstream.host
        return fetch(new Request(target, request))
      }
      const asked: ShotRequest = { url, request, routes, upstream, forward }
      for (const one of answers) {
        if (!matches(one.path, url.pathname)) continue
        const response = await one.answer(asked)
        if (response) return response
      }
      return forward()
    },
  })
  const shot = Bun.spawn(
    [
      './node_modules/.bin/basalt-ui',
      'shot',
      // routes asked for are walked alone; a bare run adds every named state
      ...(routes.length ? [...routes, '--own-states'] : ['/']),
      '--profile',
      'app',
      '--base',
      proxy.url.origin,
      // the drawing's chat has three chips in its box
      '--local-storage',
      `basalt:talk:about:${chats.plan}=@file:${chipsFile}`,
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
