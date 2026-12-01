#!/usr/bin/env bun
/**
 * `make demo`: one Issue from filed to verified on fakes. The real server runs on a private Postgres with a fake `hc` and a
 * fake `agw` on its PATH (the scenario suite's world, tests/scenarios/harness.ts) and serves the built Console. The Issue
 * is filed from a plan row of a scratch repo, settled, admitted, started on the fake terminal, built (a commit), shipped,
 * watched and closed done. It needs no agw, no terminal host, no Claude Code and no account, and reads no setting of the host.
 *
 * `DEMO_ONCE=1` exits 0 once the Issue has closed done; otherwise the demo stays up on the Console until it is interrupted.
 */
import { join } from 'node:path'
import { admitted, must, tick } from '../tests/scenarios/flow.ts'
import { factory, freePort } from '../tests/scenarios/harness.ts'
import {
  commit,
  leadCommits,
  projectMake,
  scriptReview,
  squashMerge,
  startQualityWorld,
  stateOf,
  until,
} from '../tests/scenarios/quality/support.ts'

const ROOT = join(import.meta.dir, '..')
const CONSOLE_DIST = join(ROOT, 'apps', 'console', 'dist')
const WATCH_WINDOW_S = 2

const PLAN = `version: 1
rows:
  - key: hello-demo
    title: Add a greeting to the demo repo
    facts:
      why: |-
        The demo repo has no code yet, so nothing shows a change landing.
      what: |-
        src/greeting.ts only.
      change: |-
        Export a greeting function in src/greeting.ts.
      acceptance: |-
        src/greeting.ts exists on master and make verify passes.
`

const say = (line: string): void => console.log(`==> ${line}`)

async function buildConsole(): Promise<void> {
  if (await Bun.file(join(CONSOLE_DIST, 'index.html')).exists()) return
  say('building the Console (bun run --cwd apps/console build)')
  const proc = Bun.spawn([process.execPath, 'run', '--cwd', join(ROOT, 'apps', 'console'), 'build'], {
    stdout: 'ignore',
    stderr: 'pipe',
  })
  const [err, code] = await Promise.all([proc.stderr.text(), proc.exited])
  if (code !== 0) throw new Error(`the Console build exited ${code}: ${err}`)
}

async function main(): Promise<void> {
  await buildConsole()
  say('starting a private Postgres, a fake hc and a fake agw, and the server with its Console')
  const consolePort = await freePort()
  const lw = await startQualityWorld(
    {
      FACTORY_WATCH_WINDOW_MS: String(WATCH_WINDOW_S * 1000),
      FACTORY_CONSOLE_PORT: String(consolePort),
      FACTORY_CONSOLE_DIR: CONSOLE_DIST,
    },
    { project: projectMake(WATCH_WINDOW_S) },
  )
  const consoleUrl = `http://127.0.0.1:${consolePort}`
  let stopping = false
  const stop = async (): Promise<void> => {
    if (stopping) return
    stopping = true
    await lw.stop()
  }
  try {
    const page = await fetch(consoleUrl)
    if (page.status !== 200) throw new Error(`the Console answered ${page.status}`)
    say(`the Console answers 200: ${consoleUrl}`)

    await scriptReview(lw.world, 'covered')
    const flow = { world: lw.world, server: lw.server }

    await commit(lw, 'docs/plan.yaml', PLAN, 'plan: a greeting')
    await must(flow, ['project', 'sync'])
    const pass = (await must(flow, ['planning', 'pass'])).json as { filed?: { issue?: unknown }[] } | null
    const issue = pass?.filed?.[0]?.issue
    if (typeof issue !== 'string') throw new Error(`the plan row was not filed: ${JSON.stringify(pass)}`)
    say(`filed from the plan row hello-demo: ${issue}`)

    await admitted(flow, issue)
    say(`settled and admitted: ${issue} is queued for a lead`)

    await tick(flow)
    const number = issue.slice('issue_'.length)
    const session = `lead-${number}-1`
    await until('the lead to start', async () => lw.terminals().some((t) => t.labels['factory.key'] === session))
    await until('the Issue to work', async () => (await stateOf(lw.world, issue)) === 'working')
    say(`a lead started on the fake terminal: ${session}`)

    const branch = `factory/${number}-1`
    await leadCommits(
      lw,
      branch,
      'src/greeting.ts',
      'export const greeting = (name: string): string => ["Hello,", name].join(" ")\n',
    )
    const landed = await squashMerge(lw, branch)
    say(`the lead committed on ${branch} and it landed on master: ${landed.slice(0, 9)}`)

    const shipped = await factory(
      lw.world,
      [
        'issue',
        'ship',
        issue,
        '--call',
        'ship-1',
        '--commits',
        landed,
        '--acceptance',
        'met: src/greeting.ts is on master',
        '--format',
        'json',
      ],
      { FACTORY_URL: lw.server.url, FACTORY_SESSION: session },
      { as: 'agent' },
    )
    if (shipped.code !== 0) throw new Error(`issue ship exited ${shipped.code}: ${shipped.err}${shipped.out}`)
    say('shipped: the Issue is watched for its window, then make verify runs')

    await until('the Issue to close', async () => (await stateOf(lw.world, issue)) === 'closed:done', 60_000)
    say(`the Issue closed done: ${issue} ran from filed to verified`)

    if (process.env.DEMO_ONCE) return
    say(`the demo stays up; open the Console at ${consoleUrl} (interrupt to stop)`)
    await new Promise<void>((resolve) => {
      process.once('SIGINT', () => resolve())
      process.once('SIGTERM', () => resolve())
    })
  } finally {
    await stop()
  }
}

await main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  },
)
