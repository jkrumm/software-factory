import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FullConfig } from '@playwright/test'
import { freePort, startServer, startWorld, type ServerProcess } from '../scenarios/harness.ts'
import { makeEstate } from '../scenarios/intake/support.ts'
import { startLab } from '../scenarios/planning/lab.ts'
import { ARGO_PROJECT_YAML, PROJECT, PROJECT_GROUPS, seedProjectPage } from './seed-projects.ts'
import { seedCapacity } from './seed-capacity.ts'
import { seedHost } from './seed-host.ts'
import { seedShown, seedThread, THREAD_PRODUCT } from './seed-thread.ts'
import { seedAgentFilings, seedTeam } from './seed-team.ts'
import { seedLeadTime, seedThroughput } from './seed-throughput.ts'
import { seedKpiHistory } from './seed-kpis.ts'
import { LEAD_REPOS, seed } from './seed.ts'
import { ARTIFACT_REPOS, LONG_REPO, type SeededArtifacts, seedArtifacts } from './seed-artifacts.ts'
import { MARK_REPOS, seedMarks } from './seed-marks.ts'
import { PAGE_REPO } from './marks-page.ts'
import { CHAIN_REPOS, chainPlan, seedChain } from './seed-chain.ts'
import { HISTORY_REPOS, seedHistory } from './seed-history.ts'

const DIST = join(import.meta.dir, '..', '..', 'apps', 'console', 'dist')
const TOOLBAR = join(import.meta.dir, '..', '..', 'packages', 'marks-bar', 'dist', 'toolbar.js')

/** What a world hands the tests: its URLs, its directory and the seeded ids, as the `E2E_*` variables the tests read. */
type WorldEnv = Record<string, string>

/**
 * One world per worker: a private Postgres and the real server with its Console listener on the built
 * `apps/console/dist` (the Makefile builds it first), seeded through the API with real leads (a repo with an origin, the
 * fake `hc`: tests/e2e/seed.ts). The global setup boots as many as the config has workers, in parallel, and hands them to
 * the workers as `E2E_WORLDS`; `playwright.config.ts`, which each worker loads, copies its own world's variables into its
 * environment (by `TEST_PARALLEL_INDEX`), so a test reads `E2E_*` as ever and never meets another worker's server.
 * The teardown stops them all.
 */
export default async function globalSetup(config: FullConfig): Promise<() => Promise<void>> {
  if (!existsSync(join(DIST, 'index.html')))
    throw new Error('apps/console/dist is not built: `make e2e` builds it first')
  if (!existsSync(TOOLBAR))
    throw new Error('packages/marks-bar/dist/toolbar.js is not built: `make e2e` builds it first')
  const worlds = await Promise.allSettled(Array.from({ length: Math.max(1, config.workers) }, () => bootWorld()))
  const booted = worlds.flatMap((outcome) => (outcome.status === 'fulfilled' ? [outcome.value] : []))
  const failed = worlds.find((outcome) => outcome.status === 'rejected')
  if (failed) {
    await Promise.allSettled(booted.map((one) => one.stop()))
    throw failed.reason
  }
  process.env.E2E_WORLDS = JSON.stringify(booted.map((one) => one.env))
  // the main process (and a bare read before any worker exists) sees the first world
  Object.assign(process.env, ...booted.slice(0, 1).map((one) => one.env))
  return async () => {
    await Promise.all(booted.map((one) => one.stop()))
  }
}

async function bootWorld(): Promise<{ env: WorldEnv; stop: () => Promise<void> }> {
  const world = await startWorld()
  const estate = await makeEstate(world, [{ repo: 'argo' }, { repo: 'chat', work: true }, { repo: 'orion' }])
  const consolePort = await freePort()
  // a port of its own for the marks listener: one world each, and never the host's
  const marksPort = await freePort()
  const dataDir = await mkdtemp(join(tmpdir(), 'factory-e2e-data-'))
  // the counting epoch ten days back: the day's and the week's windows are whole, the fortnight's is cut (the seeded rows are relative to now)
  const epochFile = join(dataDir, 'throughput.json')
  await Bun.write(epochFile, JSON.stringify({ epoch: new Date(Date.now() - 240 * 3_600_000).toISOString() }))
  // the owner's Herdr groups, so the e2e server never reads the host's own file
  const groupsFile = join(dataDir, 'groups.json')
  await Bun.write(groupsFile, JSON.stringify(PROJECT_GROUPS))
  // the owner's line: a page being sent is what puts a Decision on the owner's list
  const ntfy = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') })
  // `chat` is the work repo of the estate (outside text redacted for the read token); these have project files, so leads run in them
  const labEnv = {
    ...estate.env,
    FACTORY_NTFY_URL: `http://127.0.0.1:${ntfy.port}`,
    FACTORY_NTFY_TOPIC: 'factory',
    NTFY_TOKEN: 'e2e-token',
    FACTORY_CONSOLE_URL: 'https://console.example.test',
    FACTORY_CONSOLE_PORT: String(consolePort),
    FACTORY_CONSOLE_DIR: DIST,
    FACTORY_DATA_DIR: dataDir,
    FACTORY_MARKS_PORT: String(marksPort),
    FACTORY_THROUGHPUT_FILE: epochFile,
    FACTORY_PROJECT_GROUPS_FILE: groupsFile,
    // admission looks only at the seed's ticks: ten minutes into a run every /work page called its queue old
    FACTORY_QUEUE_LOOK_OLD_MS: '86400000',
    // `chat` is the estate's work repo: listed like any other, and a chat may be started for it
    FACTORY_THREADS: `${THREAD_PRODUCT},chat`,
  }
  const lab = await startLab({
    world,
    leads: true,
    repos: Object.fromEntries(
      [...LEAD_REPOS, ...ARTIFACT_REPOS, LONG_REPO, ...HISTORY_REPOS, ...CHAIN_REPOS, ...MARK_REPOS, PAGE_REPO].map(
        (name) => [
          name,
          {
            project: name === PROJECT ? ARGO_PROJECT_YAML : `apiVersion: factory/v2\nname: ${name}\n`,
            ...(CHAIN_REPOS.includes(name) ? { plan: chainPlan() } : {}),
          },
        ],
      ),
    ),
    env: labEnv,
  })
  // before `seed`, which leaves a project row the planning of a new Issue cannot read
  const env: WorldEnv = {}
  env.E2E_ARTIFACTS = JSON.stringify(await seedArtifacts(lab))
  env.E2E_HISTORY = JSON.stringify(await seedHistory(lab))
  env.E2E_CHAIN = JSON.stringify(await seedChain(lab))
  await seedHost(world.db.sql)
  await seedThroughput(world.db.sql)
  await seedCapacity(world.db.sql)
  await seedKpiHistory(world.db.sql, 'argo')
  await seed(lab)
  const consoleUrl = `http://127.0.0.1:${consolePort}`
  env.E2E_MARKS = JSON.stringify(await seedMarks(lab, consoleUrl, world.db.sql, dataDir))
  await seedLeadTime(world.db.sql)
  await seedProjectPage(world.db.sql)
  await seedTeam(world.db.sql)
  await seedAgentFilings(world.db.sql)
  const { spec } = JSON.parse(env.E2E_ARTIFACTS) as SeededArtifacts
  env.E2E_CHATS = JSON.stringify({
    ...(await seedThread(world.db.sql)),
    ...(await seedShown(world.db.sql, dataDir, spec)),
  })
  // the chat suite writes its results' pictures where this world's server keeps them
  env.E2E_DATA_DIR = dataDir
  // the same environment the lab used, so the restarted server keeps the Console port and the repos
  const serverEnv = { FACTORY_REPO_ROOTS: lab.root, FACTORY_GRACE_MS: '0', ...labEnv }
  let current: ServerProcess = lab.server
  const control = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      const path = new URL(request.url).pathname
      if (request.method === 'GET' && path === '/api-url') return new Response(current.url)
      if (request.method !== 'POST' || path !== '/restart') return new Response('not found', { status: 404 })
      await current.stop()
      current = await startServer(world, { env: serverEnv })
      return new Response(current.url)
    },
  })
  env.E2E_CONTROL_URL = `http://127.0.0.1:${control.port}`
  env.E2E_API_URL = lab.server.url
  env.E2E_DATABASE_URL = world.db.url
  env.E2E_CONSOLE_URL = consoleUrl
  env.E2E_WORLD_BIN = world.bin
  env.E2E_MARKS_URL = `http://127.0.0.1:${marksPort}`
  return {
    env,
    stop: async () => {
      await control.stop(true)
      await current.stop()
      await lab.stop()
      await ntfy.stop(true)
      await estate.stop()
      await rm(dataDir, { recursive: true, force: true })
    },
  }
}
