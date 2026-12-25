import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
const DEPLOY = join(ROOT, 'scripts', 'deploy.sh')
const LIVE_SHA = 'a'.repeat(40)
const PREV_SHA = 'b'.repeat(40)

const DOOR_LAUNCHER = await Bun.file(join(ROOT, 'scripts', 'launch-door.sh')).text()

let work = ''
/** The HOME of every script these tests run: deploy.sh puts `$HOME/.local/bin` first on its PATH, so the stubs there win. */
let fakeHome = ''

/** launchd's tools and the secrets shim: no test reaches the real ones, and Linux has neither launchctl nor plutil. */
const TOOLS = {
  launchctl: 'exit 113',
  plutil: '[[ -x /usr/bin/plutil ]] && exec /usr/bin/plutil "$@"\n[[ "$1" == -extract ]] && echo 120\nexit 0',
  'secrets-run': 'exit 0',
}

async function stubHome(home: string, own: Record<string, string> = {}): Promise<Record<string, string>> {
  const bin = join(home, '.local', 'bin')
  await mkdir(bin, { recursive: true })
  for (const [tool, body] of Object.entries({ ...TOOLS, ...own })) {
    await writeFile(join(bin, tool), `#!/bin/bash\n${body}\n`, { mode: 0o755 })
  }
  return { HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` }
}

beforeAll(async () => {
  work = await mkdtemp('/tmp/factory-deploy-plan-')
  // the live release, and the one before it (the rollback target)
  const live = join(work, 'releases', LIVE_SHA)
  const prev = join(work, 'releases', PREV_SHA)
  for (const dir of [live, prev]) {
    for (const file of ['apps/server/src/main.ts', 'apps/cli/bin/factory.ts', 'apps/door/src/main.ts']) {
      await mkdir(join(dir, file, '..'), { recursive: true })
      await writeFile(join(dir, file), '')
    }
    await cp(join(ROOT, 'deploy'), join(dir, 'deploy'), { recursive: true })
    await mkdir(join(dir, 'scripts'), { recursive: true })
    await cp(join(ROOT, 'scripts', 'env-file.sh'), join(dir, 'scripts', 'env-file.sh'))
    // the door's launcher is the release's own and resolves its .env.door.tpl
    await writeFile(join(dir, 'scripts', 'launch-door.sh'), DOOR_LAUNCHER)
    await cp(join(ROOT, '.env.door.tpl'), join(dir, '.env.door.tpl'))
    await writeFile(join(dir, '.complete'), '')
  }
  await mkdir(join(work, 'data'), { recursive: true })
  await writeFile(join(work, 'data', 'deployed-sha'), `${LIVE_SHA}\n`)
  await writeFile(join(work, 'data', 'previous-sha'), `${PREV_SHA}\n`)
  fakeHome = join(work, 'home')
  await stubHome(fakeHome)
})

afterAll(async () => {
  await rm(work, { recursive: true, force: true })
})

async function dry(args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(['bash', DEPLOY, ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      ...(await stubHome(fakeHome)),
      DRY_RUN: '1',
      FACTORY_ROOT: work,
      FACTORY_ENV_FILE: join(work, 'no-such-env'),
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out: `${out}\n${err}` }
}

describe('the plans', () => {
  test('DRY_RUN=1 FACTORY_REF=rewrite make deploy: starts the server, its CLI and its door', async () => {
    const { code, out } = await dry([], { FACTORY_REF: 'rewrite' })
    expect(code).toBe(0)
    expect(out).toContain('apps/cli/bin/factory.ts')
    expect(out).toContain('compile the CLI there (bun build --compile --bytecode --format=esm --minify')
    expect(out).toContain('ln -sf')
    expect(out).toMatch(/ln -sf \S+\/bin\/factory \S+\/factory\b/)
    expect(out).toContain('scripts/launch.sh')
    expect(out).toContain('scripts/launch-door.sh')
    expect(out).not.toContain('claude-account-next')
    expect(out).toContain('packages/accounts/dist/claude-account')
    expect(out).toMatch(
      /door: apps\/door from (?:[0-9a-f]{12}|<origin\/rewr), launcher .*launch-door\.sh, credentials: FACTORY_DOOR_TOKEN from its \.env\.door\.tpl/,
    )
    expect(out).toContain('the settings file is accepted')
    expect(out).toContain('started-at (the start of this switch)')
    expect(out).toContain('one-minute load average')
    expect(out).not.toContain('packages/cli')
  })

  test('DRY_RUN=1 make rollback: returns to the previous release, its CLI and its door', async () => {
    const { code, out } = await dry(['rollback'])
    expect(code).toBe(0)
    expect(out).toContain(`would roll back ${LIVE_SHA} -> ${PREV_SHA.slice(0, 12)}`)
    expect(out).toContain('the door of the previous release')
    expect(out).toContain(
      `door: apps/door from ${PREV_SHA.slice(0, 12)}, launcher ${join(work, 'releases', PREV_SHA)}/scripts/launch-door.sh, credentials: FACTORY_DOOR_TOKEN from its .env.door.tpl, and the tokens file`,
    )
    expect(out).toContain(`${join(work, 'releases', PREV_SHA)}/scripts/launch-door.sh`)
    expect(out).toContain('the two shas trade places')
    expect(out).toContain('started-at (the start of this rollback)')
    expect(out).toContain('one-minute load average')
  })

  /** The previous release's migration check, as its launcher would run it: `body` is what it prints and how it exits. */
  async function withCheck(body: string, run = () => dry(['rollback'])): Promise<{ code: number; out: string }> {
    const prev = join(work, 'releases', PREV_SHA)
    const files = [join(prev, 'apps', 'server', 'src', 'migrate-check.ts'), join(prev, 'scripts', 'launch.sh')]
    await writeFile(files[0] as string, '')
    await writeFile(files[1] as string, `#!/bin/bash\n${body}\n`)
    await cp(join(ROOT, '.env.tpl'), join(prev, '.env.tpl'))
    try {
      return await run()
    } finally {
      await Promise.all([...files, join(prev, '.env.tpl')].map((file) => rm(file)))
    }
  }

  test('DRY_RUN=1 make rollback prints how far the schema is ahead of the previous release', async () => {
    const run = await withCheck('echo "the schema is ahead of this release by 9999_ahead.sql"')
    expect(run.code).toBe(0)
    expect(run.out).toContain('migrations: the schema is ahead of this release by 9999_ahead.sql')
  })

  test('a rollback to a release that would not boot on this schema is refused before anything is stopped', async () => {
    const run = await withCheck(
      'echo "migrate-check: migration 0001_a.sql was edited after it was applied" >&2; exit 1',
    )
    expect(run.code).not.toBe(0)
    expect(run.out).toContain('refuses this database; nothing was stopped')
    expect(run.out).not.toContain('launchctl bootout')
  })

  /** `rollback` for real, sourced, with the two steps that would reach launchd replaced: a stop only says it was asked. */
  async function rollbackForReal(): Promise<{ code: number; out: string }> {
    const home = await mkdtemp('/tmp/factory-rollback-')
    const stubs = 'launchctl() { return 1; }; stop_service() { echo "STOP ASKED"; return 1; }'
    const proc = Bun.spawn(['bash', '-c', `source ${DEPLOY} && ${stubs} && rollback`], {
      env: {
        ...process.env,
        ...(await stubHome(home)),
        DRY_RUN: '',
        FACTORY_ROOT: work,
        FACTORY_ENV_FILE: join(work, 'no-such-env'),
        LOAD_MAX: '0',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    await rm(home, { recursive: true, force: true })
    return { code, out: `${out}\n${err}` }
  }

  test('make rollback asks the previous release before it stops anything', async () => {
    const run = await withCheck('echo "migrate-check: refused" >&2; exit 1', rollbackForReal)
    expect(run.code).not.toBe(0)
    expect(run.out).toContain('refuses this database; nothing was stopped')
    expect(run.out).not.toContain('STOP ASKED')
  })

  test('a rollback refuses, before stopping anything, a settings file the launcher of the previous release would refuse', async () => {
    const env = join(work, 'env')
    await writeFile(env, 'FACTORY_NOT_A_SETTING=1\n', { mode: 0o600 })
    const refused = await dry(['rollback'], { FACTORY_ENV_FILE: env })
    expect(refused.code).not.toBe(0)
    expect(refused.out).toContain('FACTORY_NOT_A_SETTING')
    expect(refused.out).toContain('nothing was changed')
  })
})

/**
 * `deploy_door` itself, against a fake launchctl, curl and secrets-run: it renders the release's own plist, starts that door and
 * says which door it started.
 */
describe('starting the door of a release', () => {
  async function startDoor(sha: string): Promise<{ out: string; plist: string; calls: string[] }> {
    const home = await mkdtemp('/tmp/factory-door-plan-')
    await mkdir(join(home, 'Library', 'LaunchAgents'), { recursive: true })
    const calls = join(home, 'calls.log')
    // launchctl: `print` shows the launcher of the plist last bootstrapped (and is "not loaded" before any); the rest is logged
    const tools = await stubHome(home, {
      launchctl: `echo "$*" >> ${calls}
case "$1" in
  bootstrap) cp "$3" ${home}/loaded.plist ;;
  bootout) rm -f ${home}/loaded.plist ;;
  print) [[ -f ${home}/loaded.plist ]] || exit 113
    echo "	arguments = {"; echo "		/bin/bash"; echo "		$(grep -o '[^<>]*launch-door.sh' ${home}/loaded.plist)"; echo "	}" ;;
esac`,
      curl: 'echo 401',
    })
    const proc = Bun.spawn(
      ['bash', '-c', `source ${DEPLOY} && DOOR_WAIT_SECS=2 && deploy_door ${join(work, 'releases', sha)} ${sha}`],
      {
        cwd: ROOT,
        env: { ...process.env, ...tools, FACTORY_ROOT: work },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    const plist = await Bun.file(join(home, 'loaded.plist')).text()
    const log = await Bun.file(calls).text()
    await rm(home, { recursive: true, force: true })
    return { out: `${out}\n${err}`, plist, calls: log.split('\n').filter(Boolean) }
  }

  test('a deploy: the door of the release starts with its secret, and is confirmed', async () => {
    const run = await startDoor(LIVE_SHA)
    expect(run.plist).toContain(`${join(work, 'releases', LIVE_SHA)}/scripts/launch-door.sh`)
    expect(run.out).toContain('door: apps/door')
    expect(run.out).toContain(`door OK: the door (apps/door) of ${LIVE_SHA.slice(0, 12)}`)
    expect(run.out).not.toContain('WARNING')
  })
})

/** `check_refs` refuses a deploy for an unresolved ref, except the optional ones, which the server starts without. */
describe('the refs a deploy checks', () => {
  async function check(unresolved: string): Promise<{ code: number; out: string }> {
    const home = await mkdtemp('/tmp/factory-refs-')
    const release = join(home, 'release')
    await mkdir(join(release, 'scripts'), { recursive: true })
    await cp(join(ROOT, '.env.tpl'), join(release, '.env.tpl'))
    await cp(join(ROOT, '.env.server.tpl'), join(release, '.env.server.tpl'))
    const tools = await stubHome(home, {
      'secrets-run': `[[ "$1" == read && "$2" == */${unresolved} ]] && exit 1\nexit 0`,
    })
    const proc = Bun.spawn(['bash', '-c', `source ${DEPLOY} && check_refs ${release}`], {
      env: { ...process.env, ...tools },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    await rm(home, { recursive: true, force: true })
    return { code, out: `${out}\n${err}` }
  }

  test('an unresolved signal token is a warning, not a refused deploy', async () => {
    const run = await check('FACTORY_SIGNAL_TOKEN')
    expect(run.code).toBe(0)
    expect(run.out).toContain('optional FACTORY_SIGNAL_TOKEN')
  })

  test('any other unresolved ref still refuses the deploy before anything is stopped', async () => {
    const run = await check('FACTORY_AGENT_TOKEN')
    expect(run.code).toBe(1)
    expect(run.out).toContain('FACTORY_AGENT_TOKEN')
    expect(run.out).toContain('nothing was changed')
  })
})
