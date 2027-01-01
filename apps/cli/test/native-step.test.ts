import { afterAll, describe, expect, test } from 'bun:test'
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
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RemoteGrant } from '@software-factory/contract'
import { nativeScript, nativeWord, runNativeStep, sandboxProfile, signalledBy } from '../src/native-step.ts'

const made: string[] = []
const dirOf = (name: string): string => {
  // the script says where it is by its real path, and macOS's temp folder lies behind a link
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `native-${name}-`)))
  made.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

const script = (path: string, body: string): string => {
  writeFileSync(path, `#!/bin/bash\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

const git = (cwd: string, ...args: string[]): void => {
  const run = Bun.spawnSync(['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args])
  if (run.exitCode !== 0) throw new Error(run.stderr.toString())
}

/** A worktree, and a step host that is a folder here: its ssh runs the line in it, its sandbox-exec only runs the command. */
function world() {
  const root = dirOf('tree')
  const home = dirOf('home')
  const bin = dirOf('bin')
  git(root, 'init', '-q', '-b', 'main')
  // the snapshot commits as the worktree's own git does, and a step image has no identity of its own
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@example.com')
  writeFileSync(join(root, '.gitignore'), 'out/\n')
  writeFileSync(join(root, 'input.txt'), 'from the worktree\n')
  mkdirSync(join(root, 'sub'))
  writeFileSync(join(root, 'sub', 'keep'), '')
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'one')
  const ssh = script(
    join(bin, 'ssh'),
    `while [ "$1" = -o ]; do shift 2; done; shift; export HOME=${home}; cd "$HOME" && exec /bin/bash -c "$*"`,
  )
  const sandbox = script(join(bin, 'sandbox-exec'), 'while [ "$1" = -p ] || [ "$1" = -D ]; do shift 2; done; exec "$@"')
  return { root, home, ssh, sandbox }
}

const grant = (over: Partial<RemoteGrant> = {}): RemoteGrant => ({
  target: 'step-host',
  repo: 'factory-steps/native/p.git',
  dir: 'factory-steps/native/p/1',
  root: 'factory-steps/native',
  bun: null,
  dockerfile: null,
  carry: [],
  memoryMib: 2048,
  cores: 4,
  network: false,
  native: true,
  ...over,
})

async function run(at: ReturnType<typeof world>, command: string[], over: Partial<RemoteGrant> = {}, cwd?: string) {
  const said: string[] = []
  const result = await runNativeStep({
    id: '123-abc',
    grant: grant(over),
    root: at.root,
    cwd: cwd ?? at.root,
    command,
    env: { ...process.env, TERM: 'xterm' },
    junitDir: undefined,
    err: (line) => said.push(line),
    spawned: () => undefined,
    finished: () => true,
    ssh: [at.ssh],
    sandbox: at.sandbox,
  })
  return { result, said: said.join('') }
}

/** Whether a process is gone, or a zombie that waits for its reaper: a short wait for the signal to land. */
async function gone(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 30; tries++) {
    const state = Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(pid)])
      .stdout.toString()
      .trim()
    if (state === '' || state.startsWith('Z')) return true
    await Bun.sleep(100)
  }
  return false
}

describe('a native step', () => {
  test('runs in a copy of the tree, its own HOME, and the caller paths point into the copy', async () => {
    const at = world()
    const { result } = await run(
      at,
      ['sh', '-c', 'cat "$1"; echo "home $HOME cwd $(pwd)"; exit 3', 'sh', `${at.root}/input.txt`],
      {},
      join(at.root, 'sub'),
    )
    expect(result.exitCode).toBe(3)
    expect(result.hostFailed).toBe(false)
    const out = result.output.join('\n')
    expect(out).toContain('from the worktree')
    expect(out).toContain(`home ${at.home}/factory-steps/native/p/1.run/home`)
    expect(out).toContain(`cwd ${at.home}/factory-steps/native/p/1/sub`)
    // nothing of the run stays but the repository and the cache
    expect(existsSync(join(at.home, 'factory-steps/native/p/1'))).toBe(false)
    expect(existsSync(join(at.home, 'factory-steps/native/p/1.run'))).toBe(false)
    expect(existsSync(join(at.home, 'factory-steps/native/p/1.done'))).toBe(false)
    expect(existsSync(join(at.home, 'factory-steps/native/p.cache'))).toBe(true)
  }, 60_000)

  test('two slots of one project see different XDG_CACHE_HOME values, and one bun cache', async () => {
    const at = world()
    const probe = ['sh', '-c', 'echo "xdg=$XDG_CACHE_HOME"; echo "bun=$BUN_INSTALL_CACHE_DIR"']
    // the first use of a project creates its bare repository: two prepares racing on that is not what this tests
    await run(at, ['true'], { dir: 'factory-steps/native/p/3' })
    const [first, second] = await Promise.all([
      run(at, probe, { dir: 'factory-steps/native/p/1' }),
      run(at, probe, { dir: 'factory-steps/native/p/2' }),
    ])
    const read = (out: string[], key: string) => out.join('\n').match(new RegExp(`^${key}=(.+)$`, 'm'))?.[1] ?? ''
    const xdgOne = read(first.result.output, 'xdg')
    const xdgTwo = read(second.result.output, 'xdg')
    expect(xdgOne).toMatch(/\/p\.cache\/xdg\/1$/)
    expect(xdgTwo).toMatch(/\/p\.cache\/xdg\/2$/)
    expect(xdgOne).not.toBe(xdgTwo)
    expect(read(first.result.output, 'bun')).toBe(read(second.result.output, 'bun'))
    expect(read(first.result.output, 'bun')).toMatch(/\/p\.cache\/bun$/)
  }, 60_000)

  test('two first-use steps of one project at once both reach their command', async () => {
    const at = world()
    const probe = ['sh', '-c', 'echo reached']
    // no warm-up run: both prepares find no bare repository and create it
    const [first, second] = await Promise.all([
      run(at, probe, { dir: 'factory-steps/native/p/1' }),
      run(at, probe, { dir: 'factory-steps/native/p/2' }),
    ])
    for (const { result } of [first, second]) {
      expect(result.hostFailed).toBe(false)
      expect(result.output.join('\n')).toContain('reached')
    }
  }, 60_000)

  test('has a short folder for unix sockets and Darwin dirs of its own, both gone after it', async () => {
    const at = world()
    const { result } = await run(at, [
      'sh',
      '-c',
      'echo "socket=$FACTORY_SOCKET_DIR"; echo "suffix=$DIRHELPER_USER_DIR_SUFFIX"; [ -d "$FACTORY_SOCKET_DIR" ] && echo there',
    ])
    const out = result.output.join('\n')
    const socket = out.match(/^socket=(.+)$/m)?.[1] ?? ''
    expect(socket).toMatch(/\/tmp\/fx\.\w{6}$/)
    // room for a name under the 103 bytes of a socket path
    expect(socket.length).toBeLessThan(40)
    expect(out).toContain('suffix=factory-step.p.1')
    expect(out).toContain('there')
    expect(existsSync(socket)).toBe(false)
  }, 60_000)

  test('takes a mktemp with no template under TMPDIR', async () => {
    const at = world()
    // the shim is written for a Mac's PATH alone: here it is read from where the script puts it
    const { result } = await run(at, [
      'sh',
      '-c',
      'f=$(sh "$HOME/.factory-bin/mktemp" -d) && g=$(sh "$HOME/.factory-bin/mktemp" -t pre) && echo "$f $g $TMPDIR"',
    ])
    const [dir = '', file = '', tmp = ''] = (result.output.at(-1) ?? '').trim().split(' ')
    expect(dir.startsWith(`${tmp}/tmp.`)).toBe(true)
    expect(file.startsWith(`${tmp}/pre.`)).toBe(true)
  }, 60_000)

  test('copies back what the step returns and names what else it wrote', async () => {
    const at = world()
    const { result } = await run(at, ['sh', '-c', 'mkdir out && echo built > out/report.txt && echo x > stray.txt'], {
      returns: ['out'],
    })
    expect(result.exitCode).toBe(0)
    expect(readFileSync(join(at.root, 'out/report.txt'), 'utf8')).toBe('built\n')
    expect(result.wrote).toEqual(['stray.txt'])
  }, 60_000)

  test('never reads a returned path through a link the step made', async () => {
    const at = world()
    const secret = dirOf('secret')
    writeFileSync(join(secret, 'key'), 'secret\n')
    const { result } = await run(at, ['ln', '-s', secret, 'out'], { returns: ['out'] })
    expect(result.exitCode).toBe(0)
    expect(existsSync(join(at.root, 'out'))).toBe(false)
  }, 60_000)

  test('a step over its memory is killed and says so', async () => {
    const at = world()
    const { result } = await run(at, ['sleep', '30'], { memoryMib: 0 })
    expect(result.exitCode).toBe(137)
    expect(result.oomKilled).toBe(true)
  }, 60_000)

  test("a step a signal ended is the host's failure and names it", async () => {
    const at = world()
    const line = 'make[1]: *** [test] Terminated: 15'
    const { result } = await run(at, ['sh', '-c', `echo '${line}' >&2; exit 2`])
    expect(result.hostFailed).toBe(true)
    expect(result.why).toContain('SIGTERM')
    expect(result.exitCode).toBe(2)
    expect(result.output.join('\n')).toMatch(/the step's command ended 2 at \d\d:\d\d:\d\d of this host/)
  }, 60_000)

  test('ends when its caller is gone', async () => {
    const at = world()
    await run(at, ['true'])
    const commit = Bun.spawnSync(['git', '-C', join(at.home, 'factory-steps/native/p.git'), 'for-each-ref'])
    const sha = commit.stdout.toString().split(' ')[0] ?? ''
    const line = nativeScript({
      id: '123-abc',
      grant: grant(),
      sha,
      bun: null,
      root: at.root,
      cwd: at.root,
      command: ['sleep', '45'],
      env: {},
      sandbox: at.sandbox,
    })
    const started = Date.now()
    // stdin closed, as when ssh ends
    const proc = Bun.spawnSync(['/bin/bash', '-c', line], { env: { ...process.env, HOME: at.home }, stdin: 'ignore' })
    expect(proc.exitCode).not.toBe(0)
    expect(Date.now() - started).toBeLessThan(30_000)
  }, 60_000)

  test('ends a process of its own group that names its copy, and no other copy', async () => {
    const at = world()
    // another copy of the same project's step: its processes are not this step's
    const sibling = join(at.home, 'factory-steps/native/p/10/hold')
    mkdirSync(join(at.home, 'factory-steps/native/p/10'), { recursive: true })
    writeFileSync(sibling, '')
    const other = Bun.spawn(['tail', '-f', sibling], { stdout: 'ignore', stderr: 'ignore' })
    const pidFile = join(at.home, 'child.pid')
    let child = 0
    try {
      // `set -m` gives the child a group of its own, as SwiftPM's test helper has; its command line names the copy
      const { result } = await run(at, [
        '/bin/bash',
        '-c',
        `set -m; : > "$PWD/hold"; tail -f "$PWD/hold" > /dev/null 2>&1 & echo $! > '${pidFile}'`,
      ])
      expect(result.exitCode).toBe(0)
      child = Number(readFileSync(pidFile, 'utf8').trim())
      expect(child).toBeGreaterThan(0)
      expect(await gone(child)).toBe(true)
      expect(() => process.kill(other.pid, 0)).not.toThrow()
    } finally {
      if (child > 0) {
        try {
          process.kill(child, 'SIGKILL')
        } catch {
          // already gone
        }
      }
      other.kill()
    }
  }, 60_000)

  test('a host with no sandbox takes no step', async () => {
    const at = world()
    const { result } = await run({ ...at, sandbox: join(at.home, 'none') }, ['true'])
    expect(result.hostFailed).toBe(true)
  }, 60_000)
})

describe('the macOS SDK of a native step', () => {
  /** A step host that says it is a Mac: its tools are scripts here, and its xcrun answers as given. */
  async function onMac(xcrun: string) {
    const at = world()
    const bin = dirOf('mac')
    const tools = dirOf('CommandLineTools')
    const sdk = dirOf('sdk')
    script(join(bin, 'uname'), 'echo Darwin')
    script(join(bin, 'xcode-select'), `echo ${tools}`)
    script(join(bin, 'getconf'), 'mkdir -p "$HOME/darwin" && echo "$HOME/darwin"')
    script(join(bin, 'xcrun'), xcrun.replace('SDK', sdk))
    const ssh = script(join(bin, 'ssh'), `export PATH="${bin}:$PATH"; exec ${at.ssh} "$@"`)
    return { sdk, ...(await run({ ...at, ssh }, ['sh', '-c', 'echo "sdk=$SDKROOT"'])) }
  }

  test('is named to the step, which sets none itself', async () => {
    const { sdk, result } = await onMac('echo SDK')
    expect(result.output.join('\n')).toContain(`sdk=${sdk}`)
  }, 60_000)

  test('a failed lookup fails the step and says so', async () => {
    const { result } = await onMac('exit 1')
    expect(result.hostFailed).toBe(true)
    expect(result.output.join('\n')).toContain('xcrun names no macOS SDK')
  }, 60_000)
})

describe('the signal that ended a native step', () => {
  test('is read from the exit code and from make', () => {
    expect(signalledBy(143, [])).toBe('SIGTERM')
    expect(signalledBy(2, ['make: *** [check-run] Terminated: 15'])).toBe('SIGTERM')
    expect(signalledBy(2, ['make[2]: *** [build] Error 143', 'make: *** [check] Error 2'])).toBe('SIGTERM')
    expect(signalledBy(2, ['make: *** [x] Hangup: 1'])).toBe('SIGHUP')
  })

  test('is none for a green run or a red of the step', () => {
    expect(signalledBy(0, ['make: *** [x] Terminated: 15'])).toBeNull()
    expect(signalledBy(2, ['make: *** [test] Error 1', 'Terminated: 15'])).toBeNull()
    expect(signalledBy(137, [])).toBeNull()
  })
})

describe('the sandbox of a native step', () => {
  test('reads nothing of the home and reaches no network without needs: [network]', () => {
    expect(sandboxProfile(false)).toContain('(deny file-read* (subpath "/Users") (subpath "/Volumes")')
    expect(sandboxProfile(false)).toContain('(deny network*)')
    expect(sandboxProfile(true)).not.toContain('(deny network*)')
    expect(sandboxProfile(true)).toContain('(deny network-outbound (remote unix-socket))')
  })

  test('opens no other temp than its own, bar the Swift driver folders of a name it cannot list', () => {
    const profile = sandboxProfile(false)
    expect(profile).toContain('(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp")')
    expect(profile).toContain('(subpath (param "DTMP")) (subpath (param "DCACHE")) (subpath (param "SOCK"))')
    expect(profile.match(/param "USERTMP"/g)).toHaveLength(1)
    expect(profile).toContain('(string-append "^" (param "USERTMP") "/TemporaryDirectory[.][A-Za-z0-9]+(/|$)")')
  })

  test('keeps its own folders in place, hides preferences and resolves its own path', () => {
    const profile = sandboxProfile(false)
    // a step that could swap its copy for a link would have the copy back read wherever it points
    expect(profile).toContain('(deny file-write-unlink (literal (param "COPY")) (literal (param "JUNIT"))')
    expect(profile).toContain('(deny user-preference-read user-preference-write)')
    expect(profile).toContain('com.apple.cfprefsd')
    expect(profile).toContain('(path-ancestors (param "BASE"))')
  })

  test('a word of the caller keeps its quoting around the copy path', () => {
    expect(nativeWord("--out=/w/t/a b's", '/w/t')).toBe(`'--out='"$C"'/a b'\\''s'`)
    expect(nativeWord('/w/t-other/x', '/w/t')).toBe("'/w/t-other/x'")
    expect(nativeWord('', '/w/t')).toBe("''")
  })
})
