// scans: scripts/gameday
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DRILL = join(import.meta.dir, '..', 'gameday', 'host-drill.sh')
const FACTORY_STUB = join(import.meta.dir, 'host-drill-factory.ts')
const CASES = ['link cut for 3 minutes', 'link cut past the allowed silence', 'lead container killed']

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'host-drill-'))
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

const gitIn = async (args: string[], cwd?: string): Promise<void> => {
  const proc = Bun.spawn(['git', '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    stdout: 'ignore',
    stderr: 'ignore',
  })
  expect(await proc.exited).toBe(0)
}

/** A home with a scratch repo and stubs for every program the drill asks; `others` are leads already on the host. */
async function drillHome(others: string[] = []): Promise<Record<string, string>> {
  const stubs = join(home, 'stubs')
  await mkdir(stubs)
  const stub = async (name: string, body: string): Promise<void> => {
    const path = join(stubs, name)
    await writeFile(path, `#!/usr/bin/env bash\n${body}\n`)
    await chmod(path, 0o755)
  }
  const called = (name: string) => `echo "${name} $*" >>"$HOME/called"`
  await stub('secrets-run', 'until [[ $1 == -- ]]; do shift; done\nshift\nexec "$@"')
  await stub('factory', `${called('factory')}\nexec "${process.execPath}" "${FACTORY_STUB}" "$@"`)
  // the host's shell: the command runs here, where `docker` is the stub
  await stub('ssh', `${called('ssh')}\nexec bash -c "\${!#}"`)
  await stub('docker', `${called('docker')}\n[[ $1 == rm ]] && : >"$HOME/killed"\nexit 0`)
  await stub('hc', called('hc'))
  await stub('psql', 'echo host_lost')
  await stub('curl', 'echo \'{"status":"ok","version":"abc"}\'')
  await stub('sleep', 'exit 0')

  const remote = join(home, 'remotes', 'factory-gameday.git')
  const src = join(home, 'src', 'factory-gameday')
  await mkdir(join(home, 'remotes'))
  await mkdir(join(home, 'src'))
  await gitIn(['init', '-q', '--bare', '-b', 'master', remote])
  await gitIn(['init', '-q', '-b', 'master', src])
  await writeFile(join(src, 'README.md'), 'scratch\n')
  await gitIn(['add', '-A'], src)
  await gitIn(['commit', '-q', '-m', 'init'], src)
  await gitIn(['remote', 'add', 'origin', remote], src)
  await gitIn(['push', '-q', 'origin', 'master'], src)
  await gitIn(['config', 'user.name', 'test'], src)
  await gitIn(['config', 'user.email', 'test@example.com'], src)
  await writeFile(join(src, '.git', 'factory-gameday'), '')
  await writeFile(join(home, 'others.json'), JSON.stringify(others))

  const hosts = [
    {
      name: 'box',
      target: 'lead@box',
      projects: ['*'],
      leads: { atMost: 2, projects: ['factory-gameday'], accounts: ['a'], silenceMinutes: 1 },
    },
  ]
  return {
    HOME: home,
    PATH: `${stubs}:${process.env.PATH ?? ''}`,
    HOST: 'box',
    FACTORY_STEP_HOSTS: JSON.stringify(hosts),
    FACTORY_ROOT: join(home, 'factory'),
    FACTORY_ENV_FILE: join(home, 'no-env-file'),
    GAMEDAY_EVIDENCE: join(home, 'evidence'),
    GAMEDAY_REMOTES: join(home, 'remotes'),
    GAMEDAY_SOURCE_ROOT: join(home, 'src'),
    LOAD_MAX: '0',
  }
}

async function drill(env: Record<string, string>) {
  const proc = Bun.spawn(['bash', DRILL], { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { lines: out.trim().split('\n'), err, code }
}

const called = async (): Promise<string> =>
  existsSync(join(home, 'called')) ? await readFile(join(home, 'called'), 'utf8') : ''

test('DRY_RUN=1 prints the three cases and calls no ssh, docker, hc or factory', async () => {
  const { lines, code } = await drill({ ...(await drillHome()), DRY_RUN: '1' })
  expect(code).toBe(0)
  expect(lines).toHaveLength(3)
  for (const [at, name] of CASES.entries()) expect(lines[at]).toStartWith(`[dry-run] would run ${name}: `)
  expect(await called()).toBe('')
})

test('a HOST that takes no leads is refused by name', async () => {
  const { err, code } = await drill({ ...(await drillHome()), HOST: 'other' })
  expect(code).toBe(2)
  expect(err).toContain('no step host other that takes leads')
})

test('HOST=mini is refused, dry or not', async () => {
  const env = await drillHome()
  for (const DRY_RUN of ['', '1']) expect((await drill({ ...env, HOST: 'mini', DRY_RUN })).code).not.toBe(0)
  expect(await called()).toBe('')
})

test("beside a lead that is not the drill's, no link is cut; the container kill removes the scratch lead's alone", async () => {
  const { lines, code } = await drill(await drillHome(['issue_1']))
  expect(code).toBe(0)
  for (const [at, name] of CASES.slice(0, 2).entries())
    expect(lines[at]).toStartWith(`SKIPPED ${name}: box runs a lead`)
  expect(lines[2]).toStartWith(`GREEN ${CASES[2]}: `)
  expect(existsSync(join(home, '.software-factory', 'data', 'drill'))).toBe(false)
  expect((await called()).match(/^docker rm .*$/gm)).toEqual(['docker rm -f factory-lead-9001-1'])
}, 120_000)

test("link cuts refused for another lead's sake call no ssh, docker, hc or factory issue", async () => {
  const env = { ...(await drillHome(['issue_1'])), CASES: 'short-cut long-cut' }
  const { lines } = await drill(env)
  expect(lines).toEqual(CASES.slice(0, 2).map((name) => expect.stringContaining(`SKIPPED ${name}: box runs a lead`)))
  expect(await called()).not.toMatch(/^(ssh|docker|hc|factory issue) /m)
})

test('CASES names the cases to run', async () => {
  const { lines, code, err } = await drill({ ...(await drillHome()), CASES: 'container-killed' })
  expect({ lines, err }).toMatchObject({ lines: [expect.stringContaining(`GREEN ${CASES[2]}: `)] })
  expect(code).toBe(0)
  expect(await called()).toContain('docker rm -f factory-lead-9001-1')
}, 120_000)

test('an unknown case is refused before anything is touched', async () => {
  const { code } = await drill({ ...(await drillHome()), CASES: 'reboot' })
  expect(code).toBe(2)
  expect(await called()).toBe('')
})

test('the three cases run green on a host that breaks as told, and leave no cut behind', async () => {
  const { lines, code, err } = await drill(await drillHome())
  expect({ lines, err }).toMatchObject({ lines: CASES.map((name) => expect.stringContaining(`GREEN ${name}: `)) })
  expect(lines.filter((line) => line.startsWith('GREEN '))).toHaveLength(3)
  expect(code).toBe(0)
  expect(await readdir(join(home, '.software-factory', 'data', 'drill'))).toEqual([])
  expect(await called()).toContain('docker rm -f factory-lead-9003-1')
}, 120_000)
