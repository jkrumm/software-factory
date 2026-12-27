/**
 * `make shot [SHOT_ROUTES="/ /work"]`: the design round's shots over one seeded world. global-setup.ts boots it (the Console served
 * from apps/console/dist), then `basalt-ui shot <route…> --base <its url> --profile app` (four widths; a bare run adds the named `states` of .basalt/) writes into apps/console/.shots/seeded, emptied first, so
 * metrics.json and board.html hold the seeded data. The seeded world has no plan folder, so the shots go through a loopback proxy that
 * answers the plan roadmap, the machines and the factory now with the e2e fixtures (`roadmap-fixture.ts`, `machines-fixture.ts`, `now-fixture.ts`) and forwards the rest: the Pulse's plan card shows plans, not its empty arm, and the Overview a day with work.
 * `SHOT_LIMIT=1` gives the Overview a limit to name, `SHOT_PRODUCTS` says how many products stand under its clock (34). Playwright resolves from the workspace: no symlink, no install in the app.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { SQL } from 'bun'
import { seedResults } from './seed-results.ts'
import { seedPlanShots } from './seed-thread.ts'
import type { FullConfig } from '@playwright/test'
import { type LimitKind, NowQuery, type PlacesModel, PlanRoadmapModel } from '@software-factory/contract'
import { changesFixture, limitsFixture } from './band-fixture.ts'
import { flowAnswer } from './flow-map-fixture.ts'
import { bottleneckFixture, cureFixture, limitReply } from './limit-fixture.ts'
import globalSetup from './global-setup.ts'
import { shotLookEntries, shotLookedEntries } from './look-fixture.ts'
import { impactAnswerOf, impactShipped } from './impact-fixture.ts'
import { machinesFixture, machineUseFixture } from './machines-fixture.ts'
import { macbookFixture, withMacbook } from './places-fixture.ts'
import { faultFixture, githubFixture, limitFixture, nowFixture } from './now-fixture.ts'
import { queueFixture, queueRunwayFixture } from './queue-fixture.ts'
import { roadmapOf } from './roadmap-fixture.ts'
import { wayFixture } from './delivery-fixture.ts'
import { WAY } from './way-fixture.ts'
import { pictureFixture, shippedFixture } from './shipped-fixture.ts'

const APP = join(import.meta.dir, '..', '..', 'apps', 'console')
const OUT = '.shots/seeded'

/** The places name the same reads as the host's budget, as the server does from one record. */
const oneReadFigure = (model: PlacesModel): PlacesModel => {
  const used = githubFixture()[0]?.used ?? null
  return { ...model, places: model.places.map((p) => (p.key === 'github-reads' ? { ...p, used } : p)) }
}

const shotFaults = () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
  return [
    faultFixture({ name: 'argo', what: 'Argo does not answer' }),
    faultFixture({
      name: 'mail',
      what: 'The mail backup fails and needs its password again',
      projects: ['argo'],
      matter: { id: 'errand_1', act: 'Type the backup password on the box' },
    }),
    faultFixture({ name: 'github', what: "GitHub's reads for this hour are used up", endedAt: ago(10 * 60_000) }),
  ]
}
const teardown = await globalSetup({ workers: 1 } as FullConfig)
try {
  // `{plan}`, `{none}` and `{many}` in a route are chats seeded here: a plan, no plan, 56 plans, `{results}` one with shipped results and marks
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const plans = await seedPlanShots(sql)
  const chats = { ...plans, results: (await seedResults(sql, process.env.E2E_DATA_DIR ?? '')).thread }
  await sql.end()
  const routes = process.argv
    .slice(2)
    .map((route) => route.replace(/\{(plan|none|many|results)\}/g, (_, key: keyof typeof chats) => String(chats[key])))
  const base = process.env.E2E_CONSOLE_URL
  if (!base) throw new Error('the seeded world names no E2E_CONSOLE_URL')
  await rm(join(APP, OUT), { recursive: true, force: true })
  const upstream = new URL(base)
  const proxy = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      // the Flow room's reads, on that room alone: the others keep the seeded agents
      const flow = routes.some((route) => route.startsWith('/flow')) ? flowAnswer(url.pathname, { jam: true }) : null
      if (flow) return Response.json(flow)
      if (url.pathname === '/v1/way') return Response.json(wayFixture(url.searchParams))
      if (url.pathname === '/v1/shipped' && !url.searchParams.has('thread')) {
        // Impact reads the list with its own counts; the Shipped list keeps its fixture, a chat's results the seeded world's
        const impact = url.searchParams.get('first') === 'picture'
        return Response.json(impact ? impactShipped(url.searchParams) : shippedFixture(url.searchParams))
      }
      const impact = request.method === 'GET' ? impactAnswerOf(url.pathname) : null
      if (impact) return Response.json(impact)
      // the seeded world stores no minutes: an Issue's way is the three-ring case
      const spans = /^\/v1\/issues\/(\d+)\/spans$/.exec(url.pathname)
      if (spans) return Response.json(WAY.three(`issue_${spans[1]}`))
      const picture = /^\/v1\/issues\/(9\d{3})\/picture$/.exec(url.pathname)
      if (picture)
        return new Response(pictureFixture(Number(picture[1])), { headers: { 'content-type': 'image/svg+xml' } })
      if (url.pathname === '/v1/look-at') {
        const seen = url.searchParams.get('seen') === 'true'
        // what he has looked at is no part of what is new
        const listed = seen ? shotLookedEntries() : shotLookEntries()
        const entries = seen || url.searchParams.get('all') === 'true' ? listed : listed.slice(0, 5)
        const minutes = listed.reduce((sum, one) => sum + (one.minutes ?? 0), 0)
        return Response.json({ at: new Date().toISOString(), entries, more: listed.length - entries.length, minutes })
      }
      if (url.pathname === '/v1/plan-roadmap') {
        // the fixture's plans, and those of the seeded chats as the world itself reads them
        const read = await fetch(new URL(`${url.pathname}${url.search}`, upstream), { headers: request.headers })
        // the seeded world has no working times, so the seeded plans are given days left
        const own = PlanRoadmapModel.parse(await read.json())
          .entries.filter((entry) => entry.plan.startsWith('argo/'))
          .map((entry) => ({ ...entry, estimateDays: 2 }))
        const fixture = roadmapOf(Date.now())
        return Response.json({ ...fixture, entries: [...fixture.entries, ...own] })
      }
      // the seeded world stores no look of admission; the runway beside it, on this room alone
      if (url.pathname === '/v1/queue') return Response.json(queueFixture())
      if (url.pathname === '/v1/runway' && routes.includes('/queue')) return Response.json(queueRunwayFixture())
      // the seeded world configures no step host
      if (url.pathname === '/v1/machines') return Response.json(machinesFixture())
      if (url.pathname === '/v1/places') return Response.json(oneReadFigure(withMacbook()))
      if (url.pathname === '/v1/machines/macbook/mode') return Response.json(macbookFixture())
      if (url.pathname === '/v1/machine-use')
        return Response.json(machineUseFixture(Number(url.searchParams.get('hours'))))
      // `SHOT_FAULTS=1`: two that last (one is his) and one that is over, above the limit and on a product's page
      if (url.pathname === '/v1/faults' && process.env.SHOT_FAULTS)
        return Response.json({ at: new Date().toISOString(), faults: shotFaults() })
      // `SHOT_LIMIT=1`: the line under the head, and the room behind it (`SHOT_KIND`, else the merge line)
      if (url.pathname === '/v1/limit' && process.env.SHOT_LIMIT) return Response.json(limitReply(cureFixture()))
      if (url.pathname === '/v1/bottleneck' && process.env.SHOT_LIMIT)
        return Response.json(bottleneckFixture((process.env.SHOT_KIND as LimitKind | undefined) ?? 'merge'))
      if (url.pathname === '/v1/now')
        return Response.json(
          nowFixture({
            productCount: Number(process.env.SHOT_PRODUCTS ?? 34),
            window: NowQuery.parse(Object.fromEntries(url.searchParams)).window,
            limit: process.env.SHOT_LIMIT ? limitFixture() : null,
          }),
        )
      if (url.pathname === '/v1/limits') return Response.json(limitsFixture(Number(url.searchParams.get('hours'))))
      if (url.pathname === '/v1/changes')
        return Response.json({
          days: Number(url.searchParams.get('days')),
          readAt: new Date().toISOString(),
          changes: changesFixture(),
        })
      url.protocol = upstream.protocol
      url.host = upstream.host
      const answer = await fetch(new Request(url, request))
      // the seeded world reads no GitHub budget
      if (url.pathname === '/v1/host')
        return Response.json({ ...((await answer.json()) as object), github: githubFixture() })
      return answer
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
