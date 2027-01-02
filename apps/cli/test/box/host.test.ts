import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RemoteGrant } from '@software-factory/contract'
import { startAgent } from '../../src/box/agent.ts'
import type { BoxClient } from '../../src/box/client.ts'
import type { BytePipe } from '../../src/box/frames.ts'
import { BoxBusy, type BoxHost, boxName, lockfileOf, openBox, sshHost } from '../../src/box/host.ts'
import { collector, sh } from './support.ts'

/**
 * A step host in a temp directory: the scripts run with a fake docker that writes down what it was asked, git is the real
 * one, and the box's agent runs in this process on the checkout the start script made.
 */
const DOCKER = `#!/bin/sh
echo "$*" >> "$HOME/asked"
case "$1" in
  info) echo 10 ;;
  inspect) [ -f "$HOME/up" ] && echo true || exit 1 ;;
  run) [ ! -f "$HOME/no-bun" ] || case "$*" in *"--entrypoint bun"*) echo 'exec: "bun": not found' >&2; exit 127 ;; esac
    case "$*" in *"run -d"*) touch "$HOME/up" ;; *"--entrypoint cat"*) echo 'root:x:0:0::/root:/bin/sh' ;; esac ;;
esac
exit 0
`

const grant: RemoteGrant = {
  target: 'host',
  repo: 'factory-steps/p.git',
  dir: 'factory-steps/p/1',
  bun: '1.5.0',
  dockerfile: null,
  carry: [],
  memoryMib: 2048,
  cores: 2,
  network: false,
}

let home: string
let worktree: string
let sha: string
let agents: { close(): Promise<void> }[]
let pushes: number

const git = (cwd: string, ...args: string[]): string => {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...env } = process.env
  const done = Bun.spawnSync(['git', '-C', cwd, ...args], { env })
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'bh-')))
  agents = []
  pushes = 0
  mkdirSync(join(home, 'bin'))
  writeFileSync(join(home, 'bin/docker'), DOCKER)
  chmodSync(join(home, 'bin/docker'), 0o755)
  worktree = join(home, 'w')
  mkdirSync(worktree)
  writeFileSync(join(worktree, 'bun.lock'), 'one')
  git(worktree, 'init', '-q')
  git(worktree, 'add', '-A')
  git(worktree, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'one')
  git(home, 'clone', '-q', '--bare', worktree, 'factory-steps/p.git')
  sha = git(worktree, 'rev-parse', 'HEAD')
})
afterEach(async () => {
  for (const agent of agents) await agent.close()
  rmSync(home, { recursive: true, force: true })
})

function fakeHost(): BoxHost {
  let socket = ''
  return {
    run: async (script, stdin) => {
      const proc = Bun.spawn(['sh', '-c', script], {
        env: { HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}` },
        stdin: stdin === undefined ? 'ignore' : new Blob([stdin]),
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ])
      // the start script ran a container: its agent is this process's, on the checkout it made
      const checkout = /git -C .* worktree add -f -f -q --detach "\$HOME"\/'([^']+)'/.exec(script)?.[1]
      if (code === 0 && checkout !== undefined) {
        socket = join(home, `s${agents.length}`)
        agents.push(
          await startAgent({ root: join(home, checkout), state: `${join(home, checkout)}.run/state`, socket }),
        )
      }
      return { code, stdout, stderr }
    },
    leave: (script) => {
      Bun.spawnSync(['sh', '-c', script], { env: { HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}` } })
    },
    pipe: () => {
      // like a docker exec into no container: a pipe that just ends
      if (socket === '') return { chunks: (async function* () {})(), write: () => {}, close: () => {} }
      const made = connect(socket)
      return {
        chunks: made as AsyncIterable<Uint8Array>,
        write: (bytes) => void made.write(bytes),
        close: () => made.destroy(),
      } satisfies BytePipe
    },
  }
}

const open = async (host: BoxHost) => {
  const box = await openBox({
    host,
    grant,
    image: 'factory-step:bun-1.5.0-r1',
    root: worktree,
    lockfile: lockfileOf(worktree),
    push: async () => {
      pushes++
      return sha
    },
    send,
  })
  // as a caller whose run is over: the next look finds the lock gone
  box.release()
  return box
}

/** Brings the box to the worktree's lockfile, as the caller of `openBox` does. */
async function send(client: BoxClient): Promise<void> {
  const base = (await client.status()).tree
  if (base === null) throw new Error('the box has no tree')
  git(worktree, 'add', '-A')
  const content = readFileSync(join(worktree, 'bun.lock'))
  await client.apply({
    base,
    tree: git(worktree, 'write-tree'),
    files: [{ path: 'bun.lock', mode: '100644', content }],
    deleted: [],
  })
}

const asked = (): string[] => readFileSync(join(home, 'asked'), 'utf8').split('\n')
const installs = (): number => asked().filter((line) => line.startsWith('run ') && line.includes('-install')).length

describe('openBox', () => {
  test("starts a box once, then reuses it without a push or an install, with the run's own limits", async () => {
    const host = fakeHost()
    const first = await open(host)
    expect(first.how).toBe('started')
    expect(
      (await first.client.run({ id: 'a', command: sh('cat bun.lock'), env: {}, limitMs: 10_000 }, () => {})).end,
    ).toBe('passed')
    first.client.close()
    const second = await open(host)
    second.client.close()
    expect(second.how).toBe('reused')
    expect(second.name).toBe(first.name)
    expect([pushes, installs()]).toEqual([1, 1])
    const starts = asked().filter((line) => line.startsWith('run -d'))
    expect(starts).toHaveLength(1)
    expect(starts[0]).toContain('--network none')
    expect(starts[0]).toContain(`--label factory.box=${first.name}`)
    expect(
      asked()
        .filter((line) => line.startsWith('update '))
        .at(-1),
    ).toContain('update --cpus 10 --memory 2048m') // all the daemon's cores, not the grant's 2
    expect(existsSync(join(home, `${grant.dir.replace('/1', `/${first.name.slice('factory-'.length)}`)}.lock`))).toBe(
      false,
    )
  })

  test('an image with no bun gets no box, says why, and nothing is started in it', async () => {
    writeFileSync(join(home, 'no-bun'), '')
    await expect(open(fakeHost())).rejects.toThrow("the step's image has no bun")
    expect(asked().filter((line) => line.startsWith('run -d') || line.includes('-install'))).toEqual([])
  })

  test('a changed lockfile alone installs again in the box that is up', async () => {
    const host = fakeHost()
    ;(await open(host)).client.close()
    writeFileSync(join(worktree, 'bun.lock'), 'two')
    const again = await open(host)
    const seen = collector()
    expect(
      (await again.client.run({ id: 'b', command: sh('cat bun.lock'), env: {}, limitMs: 10_000 }, seen.onOutput)).end,
    ).toBe('passed')
    again.client.close()
    expect(seen.text()).toBe('two')
    expect(again.how).toBe('reinstalled')
    expect([pushes, installs()]).toEqual([1, 2])
    expect(asked().filter((line) => line.startsWith('run -d'))).toHaveLength(1)
    const third = await open(host)
    third.client.close()
    expect([third.how, installs()]).toEqual(['reused', 2])
  })

  test('a lockfile in a folder of its own counts as the root one does', () => {
    mkdirSync(join(worktree, 'web'), { recursive: true })
    writeFileSync(join(worktree, 'web/bun.lock'), 'one')
    const first = lockfileOf(worktree, ['web'])
    expect(first).not.toBe(lockfileOf(worktree))
    writeFileSync(join(worktree, 'web/bun.lock'), 'two')
    expect(lockfileOf(worktree, ['web'])).not.toBe(first)
  })

  test('a run going on keeps its box: no new ceilings, no replacement', async () => {
    const host = fakeHost()
    const first = await open(host)
    const running = first.client.run({ id: 'long', command: sh('sleep 30'), env: {}, limitMs: 60_000 }, () => {})
    while ((await first.client.status()).run === null) await Bun.sleep(10)
    const before = asked().length
    const beside = await open(host)
    beside.client.close()
    expect(beside.name).not.toBe(first.name)
    expect(
      asked()
        .slice(before)
        .filter((line) => /^(update|rm|run) /.test(line) && new RegExp(`${first.name}( |-install |$)`).test(line)),
    ).toEqual([])
    await first.client.cancel('long')
    await running
    first.client.close()
    // its end takes the marker away, so the box is free again
    const free = await open(host)
    free.client.close()
    expect(free.how).toBe('reused')
  })

  test('a container whose agent does not answer is replaced', async () => {
    const host = fakeHost()
    ;(await open(host)).client.close()
    await agents[0]?.close()
    const again = await open(host)
    again.client.close()
    expect([again.how, pushes]).toEqual(['started', 2])
  })

  const seatOf = (seat: number): string =>
    boxName({ root: worktree, image: 'factory-step:bun-1.5.0-r1', platform: '', network: false, seat })
  const hold = (seat: number): void => {
    mkdirSync(join(home, `factory-steps/p/${seatOf(seat).slice('factory-'.length)}.lock`), { recursive: true })
  }

  test('a box another caller is setting up sends the next one to the following seat', async () => {
    hold(1)
    const box = await open(fakeHost())
    box.client.close()
    expect([box.name, box.how]).toEqual([seatOf(2), 'started'])
  })

  test('with every seat of the worktree taken the caller is busy', async () => {
    for (let seat = 1; seat <= 8; seat++) hold(seat)
    await expect(open(fakeHost())).rejects.toBeInstanceOf(BoxBusy)
    expect(new Set([1, 2, 3, 4, 5, 6, 7, 8].map(seatOf)).size).toBe(8)
  }, 20_000)

  test('over ssh a script reaches the host, with its input, and a pipe carries bytes both ways', async () => {
    const ssh = join(home, 'bin/ssh')
    // the target, then the one `sh -c` word ssh would hand to the login shell
    writeFileSync(ssh, '#!/bin/sh\nshift\nexec sh -c "$1"\n')
    chmodSync(ssh, 0o755)
    const host = sshHost([ssh], 'host')
    expect((await host.run('cat; echo " to $((1 + 1))"', 'in')).stdout).toBe('in to 2\n')
    const pipe = host.pipe('cat')
    await pipe.write(Buffer.from('echoed'))
    for await (const chunk of pipe.chunks) {
      expect(Buffer.from(chunk).toString()).toBe('echoed')
      break
    }
    pipe.close()
  })

  test('the name is one box per worktree, image, platform and network rule', () => {
    const base = { root: '/w', image: 'i', platform: '', network: false }
    const names = [
      base,
      { ...base, root: '/x' },
      { ...base, image: 'j' },
      { ...base, platform: 'linux/amd64' },
      { ...base, network: true },
    ]
    expect(new Set(names.map(boxName)).size).toBe(names.length)
  })
})
