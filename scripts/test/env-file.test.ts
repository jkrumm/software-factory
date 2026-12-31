// scans: apps/server/src scripts/env-file.sh
import { expect, test } from 'bun:test'
import { chmod, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')

/** Settings the server reads that the settings file must not set, and why. */
const NEVER: Record<string, string> = {
  FACTORY_TOKEN: 'secret (.env.tpl)',
  FACTORY_AGENT_TOKEN: 'secret (.env.tpl)',
  FACTORY_DOOR_TOKEN: 'secret (.env.tpl)',
  FACTORY_SIGNAL_TOKEN: 'secret (.env.server.tpl)',
  FACTORY_ORCHESTRATOR_TOKEN: 'secret (.env.server.tpl)',
  FACTORY_HERMES_TOKEN: 'secret (.env.server.tpl)',
  FACTORY_IRIS_CALLER_TOKEN: 'secret (.env.server.tpl)',
  FACTORY_READ_TOKEN: 'secret (.env.tpl)',
  FACTORY_GITHUB_TOKEN: 'secret (.env.tpl)',
  FACTORY_INSTABOX_KEY: 'secret (.env.server.tpl)',
  FACTORY_DB_PASSWORD: 'secret (.env.tpl); launch.sh builds DATABASE_URL from it',
  FACTORY_UPTIME_TOKEN: 'secret (.env.server.tpl)',
  FACTORY_OTEL_KEY: 'secret, no longer read: the scrub list keeps it out of a child (adapters/secret-env.ts)',
  FACTORY_OTEL_ENDPOINT:
    "a literal of .env.server.tpl (the host agent's loopback URL): the launcher copies it, the settings file does not carry it",
  FACTORY_VERSION: "the plist's: the deployed sha",
  FACTORY_COMMITS: 'the server sets it on `make version`: the shas a ship asks about',
  FACTORY_LAUNCH_ENTRY:
    "deploy.sh's, for one launch of the migration dry check: a settings file must never redirect the server's start",
  FACTORY_TEST_MODE: 'scenarios only; the server refuses the test settings outside a test',
  FACTORY_HEALTH_PROBE_MS: 'scenarios only: how often /health re-reads the database facts',
  FACTORY_PS_CACHE_MS: 'scenarios only: how long the host ps is shared; a scenario sets 0 to read it fresh',
  FACTORY_TEST_CLOCK_OFFSET_MS: 'scenarios only',
  FACTORY_TEST_NPM_REGISTRY: 'scenarios only: a fake package registry for the release gates',
  FACTORY_URL: "the leads' terminals and the CLI read it; the server's own URL follows its port",
  FACTORY_API_SOCKET: "a lead on another machine gets it: the CLI's socket to the server, no server setting",
  FACTORY_LEAD_ACCOUNT: 'a lead on a lead host: its start sets it, the claude-account shim prints it',
  FACTORY_SESSION: "the lead's terminal sets it",
  FACTORY_THREAD: "a chat's terminal sets it",
  FACTORY_MESSAGE: "a chat's agent sets it on one command; the server only names it in a refusal",
  FACTORY_THREAD_DIR: "a chat's terminal sets it",
  FACTORY_THREAD_REPOS: "a chat's terminal sets it",
  FACTORY_SLOT_ACTIVE:
    "`factory slot run` sets it for its step; the host loop reads it in other processes' environment",
  FACTORY_ROLE: "the lead's terminal sets it",
  FACTORY_CALLER: "a member's terminal sets it, for `factory --help`",
  FACTORY_SLOT_HOST: "a `factory slot run` caller's: pins one call to a host (the server reads it from the request)",
  FACTORY_MERGE_LOCK_WAIT_MS:
    "`factory merge-lock` reads it; the hygiene landing sets it in its child's environment: how long it waits for the window",
  FACTORY_STEP_CORES: "`factory slot run` sets it in a step's container: the cores the step host granted it",
}

async function sources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const found = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return sources(path)
      return entry.name.endsWith('.ts') ? [path] : []
    }),
  )
  return found.flat()
}

async function allowed(): Promise<string[]> {
  const proc = Bun.spawn(
    ['bash', '-c', `source ${join(ROOT, 'scripts', 'env-file.sh')} && printf '%s' "$EF_ALLOWED"`],
    { stdout: 'pipe' },
  )
  return (await new Response(proc.stdout).text()).split(/\s+/).filter(Boolean)
}

test('every setting the server reads is either on the settings file allow-list or named as never settable', async () => {
  const read = new Set<string>()
  for (const file of await sources(join(ROOT, 'apps', 'server', 'src'))) {
    for (const match of (await readFile(file, 'utf8')).matchAll(/FACTORY_[A-Z0-9_]+/g)) read.add(match[0])
  }
  const list = new Set(await allowed())
  const unplaced = [...read].filter((name) => !list.has(name) && !(name in NEVER)).sort()
  expect(unplaced).toEqual([])
})

test('nothing is both allowed and never settable, and the secrets are not on the allow-list', async () => {
  const list = await allowed()
  expect(list.filter((name) => name in NEVER)).toEqual([])
  expect(list.filter((name) => /TOKEN|PASSWORD|SECRET/.test(name))).toEqual([])
})

test('the allow-list is sorted words of FACTORY_ names, each once', async () => {
  const list = await allowed()
  expect(new Set(list).size).toBe(list.length)
  expect(list.every((name) => /^FACTORY_[A-Z0-9_]+$/.test(name))).toBe(true)
})

test('a file that still sets a retired setting is accepted: the line is dropped with a warning and the rest is exported', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'env-file-'))
  const path = join(dir, 'env')
  const script = await readFile(join(ROOT, 'scripts', 'env-file.sh'), 'utf8')
  const retired = (/^EF_RETIRED="([^"]*)"/m.exec(script)?.[1] ?? '').replaceAll('\\', ' ').split(/\s+/).filter(Boolean)
  expect(retired.length).toBeGreaterThanOrEqual(3)
  await writeFile(path, `${retired.map((name) => `${name}=on`).join('\n')}\nFACTORY_SLOTS=3\n`)
  await chmod(path, 0o600)
  const proc = Bun.spawn(
    [
      'bash',
      '-c',
      `source ${join(ROOT, 'scripts', 'env-file.sh')} && load_env_file ${path}; echo "rc=$? slots=$FACTORY_SLOTS"; env | grep -cE "^(${retired.join('|')})="`,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  )
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  expect(out.trim()).toBe('rc=0 slots=3\n0')
  expect(err.match(/is retired and ignored/g)?.length).toBe(retired.length)
})
