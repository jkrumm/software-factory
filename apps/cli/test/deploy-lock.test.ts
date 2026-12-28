import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gone } from './gone.ts'
import { startTimeOf } from '../src/pid-lock.ts'

const BIN = join(import.meta.dir, '..', 'bin', 'factory.ts')

let dir = ''
let locks = ''
let marks = ''
const sleepers: ReturnType<typeof Bun.spawn>[] = []

beforeEach(async () => {
  dir = await mkdtemp('/tmp/factory-deploy-lock-')
  locks = join(dir, 'locks')
  marks = join(dir, 'marks')
})

afterEach(async () => {
  for (const proc of sleepers.splice(0)) proc.kill()
  await chmod(dir, 0o755)
  await rm(dir, { recursive: true, force: true })
})

/** Starts `factory deploy-lock --project <project> -- <cmd>` as its own process. */
function start(project: string, cmd: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn(['bun', BIN, 'deploy-lock', '--project', project, '--', ...cmd], {
    env: {
      ...process.env,
      FACTORY_DEPLOY_LOCK_DIR: locks,
      FACTORY_DEPLOY_LOCK_POLL_MS: '20',
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return {
    proc,
    done: (async () => ({
      code: await proc.exited,
      out: await new Response(proc.stdout).text(),
      err: await new Response(proc.stderr).text(),
    }))(),
  }
}

/**
 * A command that appends `<tag> start`, sleeps, appends `<tag> end`. A test that needs the sleeper to hold while a second
 * `bun` process starts gives `until`: the mark it waits for instead (at most 20 s), because that start takes seconds on a
 * starved step host and a fixed sleep ends before it.
 */
const marker = (tag: string, seconds = '0.2', until?: string) => [
  'sh',
  '-c',
  `echo "${tag} start" >> "${marks}"; ${
    until === undefined
      ? `sleep ${seconds}`
      : `i=0; while ! grep -q "${until}" "${marks}" && [ $i -lt 400 ]; do sleep 0.05; i=$((i+1)); done`
  }; echo "${tag} end" >> "${marks}"`,
]

const marksOf = async (): Promise<string[]> => {
  try {
    return (await readFile(marks, 'utf8')).trim().split('\n').filter(Boolean)
  } catch {
    return []
  }
}

async function deadPid(): Promise<number> {
  const proc = Bun.spawn(['true'])
  await proc.exited
  return proc.pid
}

describe('factory deploy-lock with a held lock', () => {
  const git = async (cwd: string, ...args: string[]) => {
    const proc = Bun.spawn(['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(await proc.exited).toBe(0)
    return (await new Response(proc.stdout).text()).trim()
  }

  /** A checkout with an origin, and a Makefile whose deploy declares `DECLARE`, then holds until `<dir>/go` exists. */
  async function repo() {
    const origin = join(dir, 'origin.git')
    const work = join(dir, 'work')
    await git(dir, 'init', '--quiet', '--bare', '-b', 'master', origin)
    await git(dir, 'clone', '--quiet', origin, work)
    const commit = async (name: string, text = name) => {
      await writeFile(join(work, name), text)
      await git(work, 'add', name)
      await git(work, 'commit', '--quiet', '-m', name)
      return git(work, 'rev-parse', 'HEAD')
    }
    const old = await commit('one')
    const makefile = [
      'deploy:',
      '\t@echo ran >> $(MARKS)',
      '\t@if [ -n "$$DECLARE" ]; then echo "$$DECLARE" > "$$FACTORY_DEPLOY_COMMIT_FILE"; fi',
      '\t@echo ready >> $(MARKS)',
      `\t@i=0; while [ ! -e ${dir}/go ] && [ $$i -lt 400 ]; do sleep 0.05; i=$$((i+1)); done`,
      '',
    ].join('\n')
    const tip = await commit('Makefile', makefile)
    await git(work, 'push', '--quiet', 'origin', 'master')
    await git(work, 'remote', 'set-head', 'origin', 'master')
    return { work, old, tip }
  }

  const deploy = (work: string, env: Record<string, string>) =>
    start('app', ['make', '-C', work, 'deploy'], { MARKS: marks, ...env })

  const held = async (holder: ReturnType<typeof start>) => {
    while (!(await marksOf()).includes('ready')) {
      if (holder.proc.exitCode !== null) throw new Error((await holder.done).err)
      await Bun.sleep(20)
    }
  }

  test('a covered commit returns at once, and the answer names the holder', async () => {
    const { work, tip } = await repo()
    const holder = deploy(work, { DECLARE: tip })
    await held(holder)
    const waiter = await deploy(work, {}).done
    expect(waiter.code).toBe(0)
    expect(waiter.err).toContain(`waiting for pid ${holder.proc.pid}: "make -C ${work} deploy"`)
    expect(waiter.err).toContain(`is deploying ${tip.slice(0, 12)}, which holds ${tip.slice(0, 12)}; not running`)
    expect((await marksOf()).filter((mark) => mark === 'ran')).toHaveLength(1)
    await writeFile(join(dir, 'go'), '')
    expect((await holder.done).code).toBe(0)
    expect((await readdir(locks)).filter((name) => name.startsWith('app'))).toEqual([])
  })

  test.each(['older', 'undeclared'])('a holder whose commit is %s is named and waited for', async (kind) => {
    const { work, old } = await repo()
    const holder = deploy(work, kind === 'older' ? { DECLARE: old } : {})
    await held(holder)
    const waiter = await deploy(work, { FACTORY_DEPLOY_LOCK_WAIT_MS: '1500' }).done
    expect(waiter.code).toBe(75)
    expect(waiter.err).toContain(`waiting for pid ${holder.proc.pid}`)
    expect((await marksOf()).filter((mark) => mark === 'ran')).toHaveLength(1)
    await writeFile(join(dir, 'go'), '')
    await holder.done
  })
})

describe('factory deploy-lock', () => {
  test('runs the command and passes its exit code and output through', async () => {
    const ok = await start('app', ['sh', '-c', 'echo hello']).done
    expect(ok).toMatchObject({ code: 0, out: 'hello\n' })
    const failed = await start('app', ['sh', '-c', 'exit 7']).done
    expect(failed.code).toBe(7)
  })

  test('a name that is not a plain name is a usage error and the command does not run', async () => {
    const result = await start('../x', marker('a', '0')).done
    expect(result.code).toBe(2)
    expect(await marksOf()).toEqual([])
  })

  test('releases the lock when the command ends', async () => {
    await start('app', ['true']).done
    expect(await gone(join(locks, 'app.lock'))).toBe(true)
    expect((await start('app', ['true']).done).code).toBe(0)
  })

  test('a second call waits for the first, then runs', async () => {
    const first = start('app', marker('a', '0.5'))
    while ((await marksOf()).length === 0) await Bun.sleep(10)
    const second = start('app', marker('b', '0'))
    expect((await first.done).code).toBe(0)
    expect((await second.done).code).toBe(0)
    expect(await marksOf()).toEqual(['a start', 'a end', 'b start', 'b end'])
  })

  test('a live holder and a tiny wait: exit 75 and the command did not run', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.lock'))
    const result = await start('app', marker('b', '0'), { FACTORY_DEPLOY_LOCK_WAIT_MS: '100' }).done
    expect(result.code).toBe(75)
    expect(result.err).toContain(`pid ${holder.pid}`)
    expect(await marksOf()).toEqual([])
    expect(await readlink(join(locks, 'app.lock'))).toBe(String(holder.pid))
  })

  test('a stale lock of a dead pid is reclaimed', async () => {
    await mkdir(locks, { recursive: true })
    await symlink(String(await deadPid()), join(locks, 'app.lock'))
    const result = await start('app', marker('a', '0')).done
    expect(result.code).toBe(0)
    expect(await marksOf()).toEqual(['a start', 'a end'])
    expect(await gone(join(locks, 'app.lock.reclaim'))).toBe(true)
  })

  test('a lock names its holder by pid and start time while the command runs, and is gone after', async () => {
    const run = start('app', marker('a', '0.6'))
    while ((await marksOf()).length === 0) await Bun.sleep(10)
    const target = await readlink(join(locks, 'app.lock'))
    expect(target).toBe(`${run.proc.pid}@${startTimeOf(run.proc.pid)}`)
    await run.done
    expect(await gone(join(locks, 'app.lock'))).toBe(true)
  })

  test('a live pid under another start time is a dead holder and is reclaimed', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(`${holder.pid}@Mon Jan 1 00:00:00 2001`, join(locks, 'app.lock'))
    const result = await start('app', marker('a', '0'), { FACTORY_DEPLOY_LOCK_WAIT_MS: '100' }).done
    expect(result.code).toBe(0)
    expect(await marksOf()).toEqual(['a start', 'a end'])
  })

  test('a live pid under its own start time holds the lock', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    const target = `${holder.pid}@${startTimeOf(holder.pid)}`
    await symlink(target, join(locks, 'app.lock'))
    const result = await start('app', marker('a', '0'), { FACTORY_DEPLOY_LOCK_WAIT_MS: '100' }).done
    expect(result.code).toBe(75)
    expect(result.err).toContain(`pid ${holder.pid}`)
    expect(await readlink(join(locks, 'app.lock'))).toBe(target)
  })

  test("a caller in another time zone reads the holder's start time alike and does not reclaim it", async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    const target = `${holder.pid}@${startTimeOf(holder.pid)}`
    await symlink(target, join(locks, 'app.lock'))
    for (const TZ of ['Asia/Tokyo', 'America/Los_Angeles']) {
      const result = await start('app', marker('a', '0'), { TZ, FACTORY_DEPLOY_LOCK_WAIT_MS: '100' }).done
      expect(result.code).toBe(75)
    }
    expect(await marksOf()).toEqual([])
    expect(await readlink(join(locks, 'app.lock'))).toBe(target)
  })

  test('a lock of a dead pid under a start time is reclaimed', async () => {
    await mkdir(locks, { recursive: true })
    await symlink(`${await deadPid()}@Mon Jan 1 00:00:00 2001`, join(locks, 'app.lock'))
    expect((await start('app', marker('a', '0')).done).code).toBe(0)
  })

  test('the deploy lock has no line: no queue directory is made', async () => {
    await start('app', ['true']).done
    expect(await readdir(locks)).toEqual([])
  })

  test('a lock whose target is not a pid: exit 75, the command did not run, the lock is kept', async () => {
    await mkdir(locks, { recursive: true })
    await symlink('garbage', join(locks, 'app.lock'))
    const result = await start('app', marker('a', '0')).done
    expect(result.code).toBe(75)
    expect(result.err).toContain('app.lock')
    expect(await marksOf()).toEqual([])
    expect(await readlink(join(locks, 'app.lock'))).toBe('garbage')
  })

  test('a lock path that stays a regular file (readlink EINVAL): exit 75 after a short re-read, the file is kept (#895)', async () => {
    await mkdir(locks, { recursive: true })
    await writeFile(join(locks, 'app.lock'), '')
    const result = await start('app', marker('a', '0')).done
    expect(result.code).toBe(75)
    expect(result.err).toContain('cannot read')
    expect(await marksOf()).toEqual([])
    expect(await Bun.file(join(locks, 'app.lock')).exists()).toBe(true)
  })

  test('a held reclaim lock: exit 75, the command did not run', async () => {
    await mkdir(join(locks, 'app.lock.reclaim'), { recursive: true })
    await symlink(String(await deadPid()), join(locks, 'app.lock'))
    const result = await start('app', marker('a', '0')).done
    expect(result.code).toBe(75)
    expect(result.err).toContain('app.lock.reclaim')
    expect(await marksOf()).toEqual([])
  })

  test('a state dir that cannot be created: exit 75, the command did not run', async () => {
    await writeFile(join(dir, 'file'), '')
    const result = await start('app', marker('a', '0'), { FACTORY_DEPLOY_LOCK_DIR: join(dir, 'file', 'locks') }).done
    expect(result.code).toBe(75)
    expect(await marksOf()).toEqual([])
  })

  test('an unwritable state dir: exit 75, the command did not run', async () => {
    await mkdir(locks, { recursive: true })
    await chmod(locks, 0o500)
    const result = await start('app', marker('a', '0')).done
    await chmod(locks, 0o755)
    // root ignores the mode; elsewhere the lock cannot be created
    if (process.getuid?.() === 0) return
    expect(result.code).toBe(75)
    expect(await marksOf()).toEqual([])
  })

  test('different projects do not wait for each other', async () => {
    const first = start('one', marker('a', '0', 'b end'))
    while ((await marksOf()).length === 0) await Bun.sleep(10)
    const second = await start('two', marker('b', '0')).done
    expect(second.code).toBe(0)
    expect((await marksOf()).slice(0, 3)).toEqual(['a start', 'b start', 'b end'])
    await first.done
  })

  test('parallel calls never overlap', async () => {
    const runs = ['a', 'b', 'c', 'd'].map((tag) => start('app', marker(tag, '0.1')))
    for (const run of runs) expect((await run.done).code).toBe(0)
    const lines = await marksOf()
    expect(lines).toHaveLength(8)
    for (let i = 0; i < lines.length; i += 2) {
      const tag = lines[i]?.split(' ')[0]
      expect(lines[i]).toBe(`${tag} start`)
      expect(lines[i + 1]).toBe(`${tag} end`)
    }
  })

  test('a lock released while a waiter looks at it is taken again, never exit 75 (#833)', async () => {
    for (let round = 0; round < 4; round++) {
      const runs = Array.from({ length: 12 }, () => start('app', ['true'], { FACTORY_DEPLOY_LOCK_POLL_MS: '5' }))
      for (const run of runs) {
        const result = await run.done
        expect(result.code).toBe(0)
        expect(result.err).not.toContain('not running')
      }
    }
  })
})

describe('factory merge-lock', () => {
  const startMerge = (project: string, cmd: string[], env: Record<string, string> = {}) =>
    Bun.spawn(['bun', BIN, 'merge-lock', '--project', project, '--', ...cmd], {
      // a server nobody listens on: the report of the call is best effort, and never reaches the live factory from a test
      env: {
        ...process.env,
        FACTORY_DEPLOY_LOCK_DIR: locks,
        FACTORY_DEPLOY_LOCK_POLL_MS: '20',
        FACTORY_URL: 'http://127.0.0.1:1',
        FACTORY_TOKEN: 'test-token',
        ...env,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
  const finish = async (proc: ReturnType<typeof startMerge>) => ({
    code: await proc.exited,
    err: await new Response(proc.stderr).text(),
  })

  test('serialises two merge windows of one project, and a deploy lock does not block it', async () => {
    const deploy = start('app', marker('d', undefined, 'a start'))
    while ((await marksOf()).length === 0) await Bun.sleep(10)
    const first = startMerge('app', marker('a', '0.4'))
    while ((await marksOf()).length < 2) await Bun.sleep(10)
    const second = startMerge('app', marker('b', '0'))
    expect((await finish(first)).code).toBe(0)
    expect((await finish(second)).code).toBe(0)
    await deploy.done
    const lines = await marksOf()
    expect(lines.indexOf('a end')).toBeLessThan(lines.indexOf('b start'))
    expect(lines.indexOf('a start')).toBeLessThan(lines.indexOf('d end'))
    expect(await gone(join(locks, 'app.merge.lock'))).toBe(true)
  })

  test('a live holder and a tiny wait: exit 75 naming the merge lock', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const result = await finish(startMerge('app', marker('b', '0'), { FACTORY_MERGE_LOCK_WAIT_MS: '100' }))
    expect(result.code).toBe(75)
    expect(result.err).toContain('merge lock for app')
    expect(await marksOf()).toEqual([])
  })

  test("reports the wait and the hold of a finished call to the server, and the exit code is the command's", async () => {
    const bodies: unknown[] = []
    const auth: (string | null)[] = []
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (request) => {
        bodies.push(await request.json())
        auth.push(request.headers.get('authorization'))
        return Response.json({ released: true })
      },
    })
    try {
      // 3 s, not a fraction: the waiter's own start must be over before the holder lets go, or it never waits
      const holder = startMerge('app', marker('a', '3'))
      while ((await marksOf()).length < 1) await Bun.sleep(10)
      const waiter = startMerge('app', ['sh', '-c', 'exit 3'], { FACTORY_URL: `http://127.0.0.1:${server.port}` })
      expect((await finish(holder)).code).toBe(0)
      expect((await finish(waiter)).code).toBe(3)
    } finally {
      await server.stop(true)
    }
    expect(auth).toEqual(['Bearer test-token'])
    const [body] = bodies as Record<string, unknown>[]
    expect(body).toMatchObject({ project: 'app', exitCode: 3 })
    const at = (key: string) => Date.parse(String(body?.[key]))
    // it waited for the holder, then held the window only as long as its own command
    expect(at('acquiredAt') - at('requestedAt')).toBeGreaterThan(100)
    expect(at('releasedAt')).toBeGreaterThanOrEqual(at('acquiredAt'))
    expect(typeof body?.cwd).toBe('string')
  })

  test('a call that never got the window is reported with no acquiredAt', async () => {
    const bodies: unknown[] = []
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (request) => {
        bodies.push(await request.json())
        return Response.json({ released: true })
      },
    })
    try {
      const holder = Bun.spawn(['sleep', '60'])
      sleepers.push(holder)
      await mkdir(locks, { recursive: true })
      await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
      const result = await finish(
        startMerge('app', marker('b', '0'), {
          FACTORY_MERGE_LOCK_WAIT_MS: '100',
          FACTORY_URL: `http://127.0.0.1:${server.port}`,
        }),
      )
      expect(result.code).toBe(75)
    } finally {
      await server.stop(true)
    }
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ project: 'app', acquiredAt: null, exitCode: 75 })
  })

  const line = () => join(locks, 'app.merge.queue')

  /** Waits until the line holds this many entries. */
  const waitForEntries = async (count: number) => {
    for (let i = 0; i < 2000; i++) {
      const names = await readdir(line()).catch(() => [])
      if (names.filter((name) => !name.startsWith('.')).length >= count) return
      await Bun.sleep(10)
    }
    throw new Error(`the line never held ${count} entries`)
  }

  /** An entry the way a waiter of pid `pid` asked at `at` ms leaves it. */
  const writeEntry = async (at: number, pid: number, text: string) => {
    await mkdir(line(), { recursive: true })
    const name = `${String(at).padStart(15, '0')}-${pid}-${Math.random().toString(16).slice(2, 10)}`
    await writeFile(join(line(), name), text)
    return name
  }

  test('five waiters get the window in the order they asked', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(`${holder.pid}@${startTimeOf(holder.pid)}`, join(locks, 'app.merge.lock'))
    const waiters = []
    for (const tag of ['a', 'b', 'c', 'd', 'e']) {
      waiters.push(startMerge('app', marker(tag, '0.05')))
      // the next one asks only after this one's entry is in the line
      await waitForEntries(waiters.length)
    }
    holder.kill()
    for (const proc of waiters) expect((await finish(proc)).code).toBe(0)
    expect(await marksOf()).toEqual(['a', 'b', 'c', 'd', 'e'].flatMap((tag) => [`${tag} start`, `${tag} end`]))
    expect(await readdir(line())).toEqual([])
  }, 60_000)

  test('a waiter prints its place in line', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const result = await finish(startMerge('app', marker('a', '0'), { FACTORY_MERGE_LOCK_WAIT_MS: '150' }))
    expect(result.code).toBe(75)
    expect(result.err).toContain(`place 1 in line, the window is held by pid ${holder.pid}`)
  })

  test('a waiter runs its command after the holder, says when it got the window, and reads what changed meanwhile', async () => {
    const head = join(dir, 'head')
    const seen = join(dir, 'seen')
    await writeFile(head, 'old')
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const waiter = startMerge('app', ['cp', head, seen])
    await waitForEntries(1)
    await Bun.sleep(200)
    expect(await Bun.file(seen).exists()).toBe(false)
    // a merge by the holder
    await writeFile(head, 'new')
    holder.kill()
    const result = await finish(waiter)
    expect(result.code).toBe(0)
    expect(await readFile(seen, 'utf8')).toBe('new')
    expect(result.err).toMatch(
      /merge lock for app: got the window at \w{3} \d{1,2} \w{3,4}(?: \d{4})?, \d\d:\d\d after \d+s in line/,
    )
  })

  test("a dead waiter's entry is skipped and removed", async () => {
    const dead = await deadPid()
    await writeEntry(1, dead, String(dead))
    await writeEntry(2, dead, `${dead}@Mon Jan 1 00:00:00 2001`)
    const result = await finish(startMerge('app', marker('a', '0')))
    expect(result.code).toBe(0)
    expect(await marksOf()).toEqual(['a start', 'a end'])
    expect(await readdir(line())).toEqual([])
  })

  test('a live waiter that asked earlier goes first, a later one waits', async () => {
    const early = Bun.spawn(['sleep', '60'])
    sleepers.push(early)
    const entry = await writeEntry(Date.now() - 60_000, early.pid, `${early.pid}@${startTimeOf(early.pid)}`)
    const proc = startMerge('app', marker('b', '0'), { FACTORY_MERGE_LOCK_WAIT_MS: '400' })
    const result = await finish(proc)
    expect(result.code).toBe(75)
    expect(result.err).toContain('place 2 in line')
    expect(result.err).toContain('1 in line ahead')
    expect(await marksOf()).toEqual([])
    expect(await readdir(line())).toEqual([entry])
  })

  test('a waiter behind a moving line outlives the wait limit', async () => {
    const aheads: { name: string; proc: ReturnType<typeof Bun.spawn> }[] = []
    for (let i = 0; i < 4; i++) {
      const proc = Bun.spawn(['sleep', '60'])
      sleepers.push(proc)
      aheads.push({ name: await writeEntry(i + 1, proc.pid, `${proc.pid}@${startTimeOf(proc.pid)}`), proc })
    }
    const waiter = startMerge('app', marker('w', '0'), { FACTORY_MERGE_LOCK_WAIT_MS: '1500' })
    await waitForEntries(5)
    const started = Date.now()
    // the line ahead moves every 600 ms: 2.4 s in all, longer than the 1.5 s limit, which counts from the last move
    for (const ahead of aheads) {
      await Bun.sleep(600)
      await rm(join(line(), ahead.name))
    }
    const result = await finish(waiter)
    expect(Date.now() - started).toBeGreaterThan(1500)
    expect(result.code).toBe(0)
    expect(await marksOf()).toEqual(['w start', 'w end'])
  })

  test('a waiter behind a line that does not move gives up after the limit', async () => {
    const early = Bun.spawn(['sleep', '60'])
    sleepers.push(early)
    await writeEntry(1, early.pid, `${early.pid}@${startTimeOf(early.pid)}`)
    const result = await finish(startMerge('app', marker('w', '0'), { FACTORY_MERGE_LOCK_WAIT_MS: '300' }))
    expect(result.code).toBe(75)
    expect(result.err).toContain('without moving')
  })

  test('a line directory that cannot be read: exit 75, the command did not run', async () => {
    await mkdir(locks, { recursive: true })
    await writeFile(line(), '')
    const result = await finish(startMerge('app', marker('a', '0')))
    expect(result.code).toBe(75)
    expect(result.err).toContain('app.merge.queue')
    expect(await marksOf()).toEqual([])
  })

  test('an entry that is not a pid: exit 75, the entry is kept', async () => {
    const name = await writeEntry(1, 1, 'garbage')
    const result = await finish(startMerge('app', marker('a', '0')))
    expect(result.code).toBe(75)
    expect(result.err).toContain('is not a pid')
    expect(await marksOf()).toEqual([])
    expect(await readFile(join(line(), name), 'utf8')).toBe('garbage')
  })

  test('a lock written before start times (a bare pid) is read, and a waiter still queues behind it', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const result = await finish(startMerge('app', marker('a', '0'), { FACTORY_MERGE_LOCK_WAIT_MS: '150' }))
    expect(result.code).toBe(75)
    expect(result.err).toContain(`held by pid ${holder.pid}`)
  })

  test('a missing --project is a usage error naming merge-lock', async () => {
    const result = await finish(startMerge('../x', ['true']))
    expect(result.code).toBe(2)
    expect(result.err).toContain('merge-lock')
  })
})
