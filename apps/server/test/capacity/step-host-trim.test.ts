import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { STEP_IMAGE_REVISION } from '@software-factory/contract'
import { parseScratch, scratchScript, sweepScript, trimScript } from '../../src/adapters/remote/trim.ts'

/** The retention script (issue 2035) run for real against a temporary home: what it removes, what it leaves. */
const DAY = 86_400
let home: string

const ago = (days: number): number => Date.now() / 1000 - days * DAY
const touch = (path: string, days: number): void => utimesSync(path, ago(days), ago(days))

/** A slot copy: the worktree and its `.run` directory, the latter last written `days` ago. */
function slot(project: string, n: number, days: number): void {
  const dir = join(home, 'factory-steps', project, String(n))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{}')
  mkdirSync(`${dir}.run`, { recursive: true })
  touch(`${dir}.run`, days)
}

/** A scratch directory of the home with one file last written `days` ago. */
function exp(name: string, days: number): string {
  const dir = join(home, name)
  mkdirSync(join(dir, 'repo'), { recursive: true })
  const file = join(dir, 'repo', 'bench.log')
  writeFileSync(file, 'x')
  utimesSync(file, ago(days), ago(days))
  touch(join(dir, 'repo'), days)
  touch(dir, days)
  return dir
}

/** A bun cache entry (`<name>@<version>@@@1`, under `@scope/` for a scoped name) whose files were read `days` ago. */
function entry(name: string, days: number, kib = 1): string {
  const dir = join(home, 'factory-steps', '.cache', 'bun', name)
  mkdirSync(join(dir, 'dist'), { recursive: true })
  for (const file of ['package.json', 'dist/index.js']) {
    const path = join(dir, file)
    writeFileSync(path, 'x'.repeat(kib * 1024))
    utimesSync(path, ago(days), ago(days))
  }
  return dir
}

/** The script with the disk rule off: the real disk under the temporary home may be past its line. */
const trim = (input: Partial<Parameters<typeof trimScript>[0]> = {}): string =>
  trimScript({ stepLabel: 'factory.step', diskPct: 100, ...input })

function run(docker: string, script = trim()): { code: number; out: string } {
  const bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'docker'), `#!/bin/sh\n${docker}\n`, { mode: 0o755 })
  const proc = Bun.spawnSync(['sh', '-c', script], {
    env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}` },
  })
  return { code: proc.exitCode ?? -1, out: proc.stdout.toString() + proc.stderr.toString() }
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'step-host-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe('the step host trim', () => {
  // issue 6921: the ssh session's cgroup ends with the script; what it removed and read must be written by then
  test('flushes before its session ends, on the early exit too', () => {
    const log = join(home, 'synced')
    mkdirSync(join(home, 'bin'), { recursive: true })
    writeFileSync(join(home, 'bin/sync'), `#!/bin/sh\necho >> '${log}'\n`, { mode: 0o755 })
    slot('basalt-ui', 1, 30)
    expect(run('echo busy').out).toContain('a step is running')
    expect(run('exit 0').code).toBe(0)
    expect(run('exit 0', sweepScript([5])).code).toBe(0)
    expect(readFileSync(log, 'utf8')).toBe('\n\n\n')
  })

  test('removes the copies of a slot idle past the age and keeps the rest', () => {
    slot('basalt-ui', 1, 1)
    slot('basalt-ui', 2, 9)
    slot('old-project', 1, 30)
    const result = run('exit 0')
    expect(result.code).toBe(0)
    expect(existsSync(join(home, 'factory-steps/basalt-ui/1/package.json'))).toBe(true)
    expect(existsSync(join(home, 'factory-steps/basalt-ui/1.run'))).toBe(true)
    expect(existsSync(join(home, 'factory-steps/basalt-ui/2'))).toBe(false)
    expect(existsSync(join(home, 'factory-steps/basalt-ui/2.run'))).toBe(false)
    expect(existsSync(join(home, 'factory-steps/old-project'))).toBe(false)
    expect(result.out).toContain('removed 2 idle slot copies')
  })

  test('over the disk line a copy idle a day goes, one used today stays', () => {
    slot('basalt-ui', 1, 0.5)
    slot('basalt-ui', 2, 2)
    run('exit 0', trim({ diskPct: -1 }))
    expect(existsSync(join(home, 'factory-steps/basalt-ui/1'))).toBe(true)
    expect(existsSync(join(home, 'factory-steps/basalt-ui/2'))).toBe(false)
  })

  test('over the size ceiling copies go least recently used first until it fits, never one being set up', () => {
    const copy = (n: number, days: number): string => {
      slot('basalt-ui', n, days)
      const dir = join(home, 'factory-steps/basalt-ui', String(n))
      writeFileSync(join(dir, 'blob'), 'x'.repeat(1024 * 1024))
      return dir
    }
    const newest = copy(1, 0.1)
    const oldest = copy(2, 3)
    const older = copy(3, 2)
    // three copies of 1 MiB each: the ceiling of 2.5 MiB is met by removing one
    const result = run('exit 0', trim({ rootCapGib: 2.5 / 1024 }))
    expect(result.out).toContain('removed 1 idle slot copies')
    expect([existsSync(newest), existsSync(oldest), existsSync(older)]).toEqual([true, false, true])
    const setup = copy(4, 0)
    run('exit 0', trim({ rootCapGib: 0 }))
    expect([existsSync(newest), existsSync(older), existsSync(setup)]).toEqual([false, false, true])
  })

  test('a copy whose run directory is gone stays and still counts', () => {
    const dir = join(home, 'factory-steps/basalt-ui/1')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'blob'), 'x'.repeat(1024 * 1024))
    const result = run('exit 0')
    expect(existsSync(dir)).toBe(true)
    expect(Number(/holds (\d+) KiB/.exec(result.out)?.[1])).toBeGreaterThanOrEqual(1024)
  })

  test('a copy that links the cache counts only what its removal frees', () => {
    const cached = entry('big@1.0.0@@@1', 0, 1024)
    const copy = (n: number, days: number): string => {
      slot('basalt-ui', n, days)
      const dir = join(home, 'factory-steps/basalt-ui', String(n))
      linkSync(join(cached, 'package.json'), join(dir, 'linked'))
      writeFileSync(join(dir, 'own'), 'x'.repeat(256 * 1024))
      return dir
    }
    const copies = [copy(1, 3), copy(2, 2), copy(3, 1)]
    // about 2.8 MiB held: the cache's 2 and each copy's own quarter. Counting the linked MiB as freed would stop after one.
    const result = run('exit 0', trim({ rootCapGib: 2.4 / 1024 }))
    expect(result.out).toContain('removed 2 idle slot copies')
    expect(copies.map((dir) => existsSync(dir))).toEqual([false, false, true])
  })

  // issue 6927: what an install never renamed into the cache had grown to 44 GiB
  test('removes an unpack directory left in the cache by age, keeps one an install may still write', () => {
    const stale = entry('.tmp/.1-1.package', 1)
    const writing = entry('.tmp/.2-1.package', 0)
    touch(stale, 1)
    expect(run('exit 0').code).toBe(0)
    expect(existsSync(stale)).toBe(false)
    expect(existsSync(writing)).toBe(true)
  })

  test('a copy that cannot be removed keeps its run directory for a later pass', () => {
    slot('basalt-ui', 1, 30)
    const dir = join(home, 'factory-steps/basalt-ui/1')
    chmodSync(dir, 0o555)
    const result = run('exit 0')
    chmodSync(dir, 0o755)
    expect(result.out).toContain('was not removed')
    expect(result.out).toContain('removed 0 idle slot copies')
    expect(existsSync(`${dir}.run`)).toBe(true)
  })

  test('with volumes the cache is trimmed in a container, a gone copy loses its volume and the old files go', () => {
    slot('basalt-ui', 1, 1)
    const stale = entry('left-pad@1.3.0@@@1', 1)
    const modules = join(home, 'factory-steps/basalt-ui/1/node_modules')
    mkdirSync(join(modules, 'left-pad'), { recursive: true })
    const docker = [
      `echo "$@" >> "$HOME/docker.log"`,
      'case "$1 $2" in',
      '  "images -q") echo img1 ;;',
      '  "run --rm") echo 3 ;;',
      '  "volume ls") echo kept; echo gone ;;',
      '  "volume inspect") case "$5" in kept) echo basalt-ui/1 ;; *) echo basalt-ui/2 ;; esac ;;',
      'esac',
    ].join('\n')
    const result = run(docker, trim({ volumes: true }))
    expect(result.code).toBe(0)
    expect(result.out).toContain('3 bun cache entries')
    expect(existsSync(stale)).toBe(false)
    expect(existsSync(modules)).toBe(false)
    expect(existsSync(join(home, 'factory-steps/basalt-ui/1/package.json'))).toBe(true)
    const calls = readFileSync(join(home, 'docker.log'), 'utf8')
    expect(calls).toContain('-v factory-steps-bun:/cache')
    expect(calls).toContain('volume rm gone')
    expect(calls).not.toContain('volume rm kept')
  })

  test('removes a cache entry no install read for the age, whole, and keeps a read one', () => {
    const fresh = entry('internmap@1.0.1@@@1', 2)
    const stale = entry('left-pad@1.3.0@@@1', 20)
    entry('@types/node@22.0.0@@@1', 20)
    const scopedFresh = join(home, 'factory-steps/.cache/bun/@scope/pkg@1.0.0@@@1')
    mkdirSync(scopedFresh, { recursive: true })
    writeFileSync(join(scopedFresh, 'index.js'), 'x')
    const result = run('exit 0')
    expect(existsSync(join(fresh, 'dist/index.js'))).toBe(true)
    expect(existsSync(stale)).toBe(false)
    expect(existsSync(join(home, 'factory-steps/.cache/bun/@types'))).toBe(false)
    expect(existsSync(join(scopedFresh, 'index.js'))).toBe(true)
    expect(result.out).toContain('2 bun cache entries')
  })

  test('over the ceiling the age tightens until the cache fits', () => {
    const recent = entry('recent@1.0.0@@@1', 1, 400)
    const week = entry('week@1.0.0@@@1', 5, 400)
    const month = entry('month@1.0.0@@@1', 12, 400)
    // the ceiling is smaller than the three entries together (about 2.4 MiB with their directories) and holds one of them
    run('exit 0', trim({ cacheCapGib: 0.0015 }))
    expect(existsSync(recent)).toBe(true)
    expect(existsSync(week)).toBe(false)
    expect(existsSync(month)).toBe(false)
  })

  test('removes nothing while a step container runs or when docker does not answer', () => {
    slot('basalt-ui', 1, 30)
    const stale = entry('left-pad@1.3.0@@@1', 20)
    expect(run('echo abc123').out).toContain('a step is running')
    expect(run('exit 1').out).toContain('docker did not answer')
    expect(existsSync(join(home, 'factory-steps/basalt-ui/1'))).toBe(true)
    expect(existsSync(stale)).toBe(true)
  })

  test('removes an exp<issue> directory idle past the age, keeps a busy one and anything not named so', () => {
    const idle = exp('exp2251', 5)
    const busy = exp('exp2614', 5)
    // one file written an hour ago keeps the whole directory, however old the rest is
    writeFileSync(join(busy, 'repo', 'fresh.log'), 'x')
    const other = exp('expert', 30)
    const named = exp('exp12-notes', 30)
    const link = join(home, 'exp9')
    const target = exp('target', 30)
    symlinkSync(target, link)
    const result = run('exit 0')
    expect(existsSync(idle)).toBe(false)
    expect(existsSync(busy)).toBe(true)
    expect(existsSync(other)).toBe(true)
    expect(existsSync(named)).toBe(true)
    expect(existsSync(target)).toBe(true)
    expect(result.out).toContain('trim: removed 1 idle exp dirs')
  })

  test('the exp part runs without a step directory, while a step runs and when docker does not answer', () => {
    rmSync(join(home, 'factory-steps'), { recursive: true, force: true })
    const none = exp('exp1', 9)
    expect(existsSync(none)).toBe(true)
    run('exit 0')
    expect(existsSync(none)).toBe(false)

    mkdirSync(join(home, 'factory-steps'), { recursive: true })
    const running = exp('exp2', 9)
    expect(run('echo abc123').out).toContain('a step is running')
    expect(existsSync(running)).toBe(false)

    const silent = exp('exp3', 9)
    expect(run('exit 1').out).toContain('docker did not answer')
    expect(existsSync(silent)).toBe(false)
  })

  test('what rm cannot remove (root-owned files from a container) is removed by a container', () => {
    const dir = exp('exp7', 9)
    const locked = join(dir, 'repo', 'target')
    mkdirSync(locked, { recursive: true })
    writeFileSync(join(locked, 'lib.rlib'), 'x')
    for (const path of [join(locked, 'lib.rlib'), locked, join(dir, 'repo'), dir]) touch(path, 9)
    chmodSync(locked, 0o555)
    // the stub is the container: it unlocks the directory and removes what is in the mounted one
    const docker = [
      'case "$1" in',
      '  images) echo img1 ;;',
      `  run) chmod -R u+w "${home}/exp7" && rm -rf "${home}/exp7"/* ;;`,
      'esac',
    ].join('\n')
    const result = run(docker)
    expect(existsSync(dir)).toBe(false)
    expect(result.out).toContain('trim: removed 1 idle exp dirs')
  })

  test('a host with no step directory is left alone', () => {
    rmSync(join(home, 'factory-steps'), { recursive: true, force: true })
    expect(run('exit 0').code).toBe(0)
  })
})

describe("the step host's bare repositories", () => {
  const git = (cwd: string, ...args: string[]): string => {
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false']
    const proc = Bun.spawnSync(['git', '-C', cwd, ...identity, ...args], {
      env: { HOME: home, PATH: process.env.PATH ?? '/usr/bin:/bin' },
    })
    if (proc.exitCode !== 0) throw new Error(proc.stderr.toString())
    return proc.stdout.toString().trim()
  }
  const packDir = (bare: string): string => join(bare, 'objects/pack')
  const packs = (bare: string): number => readdirSync(packDir(bare)).filter((name) => name.endsWith('.pack')).length
  const bytes = (bare: string): number =>
    readdirSync(packDir(bare)).reduce((sum, name) => sum + statSync(join(packDir(bare), name)).size, 0)
  const age = (bare: string): void => {
    for (const name of readdirSync(packDir(bare))) touch(join(packDir(bare), name), 3)
  }

  /** A bare repository that took `count` snapshot pushes, each a pack of its own that nothing references afterwards. */
  function stepRepo(name: string, count: number): { bare: string; push: () => string } {
    const bare = join(home, 'factory-steps', `${name}.git`)
    const work = join(home, 'work', name)
    mkdirSync(bare, { recursive: true })
    mkdirSync(work, { recursive: true })
    git(bare, 'init', '-q', '--bare')
    git(bare, 'config', 'receive.unpackLimit', '1')
    git(bare, 'config', 'receive.autogc', 'false')
    git(work, 'init', '-q')
    writeFileSync(join(work, 'base'), 'x')
    git(work, 'add', '-A')
    git(work, 'commit', '-qm', 'base')
    git(work, 'push', '-q', bare, 'HEAD:refs/heads/main')
    let n = 0
    const push = (): string => {
      writeFileSync(join(work, 'base'), randomBytes(4096))
      const tree = git(work, 'stash', 'create')
      n += 1
      git(work, 'push', '-q', bare, `${tree}:refs/steps/${n}`)
      git(bare, 'update-ref', '-d', `refs/steps/${n}`)
      return tree
    }
    while (packs(bare) < count) push()
    return { bare, push }
  }

  test('packs one over the pack line into one pack and drops what is older than a day', () => {
    const { bare } = stepRepo('big', 25)
    age(bare)
    const before = bytes(bare)
    const result = run('exit 0')
    expect(result.code).toBe(0)
    expect(packs(bare)).toBe(1)
    expect(bytes(bare)).toBeLessThan(before)
    expect(result.out).toContain('trim: removed garbage from big.git: 25 to 1 packs')
  })

  test('keeps a snapshot pushed within the day', () => {
    const { bare, push } = stepRepo('big', 25)
    age(bare)
    const fresh = push()
    run('exit 0')
    expect(git(bare, 'cat-file', '-t', fresh)).toBe('commit')
    expect(packs(bare)).toBeLessThan(5)
  })

  test('leaves one under both lines alone, and packs one repository a run', () => {
    const small = stepRepo('small', 3)
    const first = stepRepo('a-big', 22)
    const second = stepRepo('b-big', 22)
    run('exit 0')
    expect([packs(small.bare), packs(second.bare)]).toEqual([3, 22])
    expect(packs(first.bare)).toBeLessThan(22)
    run('exit 0')
    expect(packs(second.bare)).toBeLessThan(22)
    expect(packs(small.bare)).toBe(3)
  })

  test('a gc that fails is a line and the trim still ends well', () => {
    const { bare } = stepRepo('broken', 22)
    writeFileSync(join(bare, 'refs/heads/main'), `${'1'.repeat(40)}\n`)
    const result = run('exit 0')
    expect(result.code).toBe(0)
    expect(result.out).toContain('trim: git gc of broken.git failed')
  })
})

describe("the step host's docker disk", () => {
  const REV = STEP_IMAGE_REVISION
  /** A docker that lists these step images and volumes, and logs every call. */
  const host = (images: readonly string[], volumes: readonly string[] = []): string =>
    [
      `echo "$@" >> "$HOME/docker.log"`,
      'case "$1 $2" in',
      `  "images --filter") ${images.map((image, i) => `echo 'id${i}|${image.replace(':', '|')}'`).join('; ') || ':'} ;;`,
      `  "volume ls") ${volumes.map((volume) => `echo ${volume}`).join('; ') || ':'} ;;`,
      '  "volume inspect") echo basalt-ui/1 ;;',
      `  "builder prune") printf 'Total:\\t1.2GB\\n' ;;`,
      'esac',
    ].join('\n')
  const calls = (): string => readFileSync(join(home, 'docker.log'), 'utf8')
  const used = (tag: string, days: number): void => {
    mkdirSync(join(home, 'factory-steps/.images'), { recursive: true })
    const marker = join(home, 'factory-steps/.images', tag)
    writeFileSync(marker, '')
    touch(marker, days)
  }
  const removed = (): string[] =>
    calls()
      .split('\n')
      .filter((line) => line.startsWith('rmi '))
      .map((line) => line.slice(4))

  test('removes old revisions and idle images, keeps what was used lately and what is new to it', () => {
    slot('basalt-ui', 1, 1)
    const tags = {
      older: `bun-1.5.0-r${REV - 1}`,
      current: `bun-1.5.0-r${REV}`,
      platform: `bun-1.5.0-r${REV}-linux-amd64`,
      repo: 'repo-aaaa',
      staleRepo: 'repo-bbbb',
      unseen: 'repo-cccc',
    }
    used(tags.older, 0)
    used(tags.current, 1)
    used(tags.platform, 4)
    used(tags.repo, 4)
    used(tags.staleRepo, 8)
    const images = [...Object.values(tags).map((tag) => `factory-step:${tag}`), 'ghcr.io/other/app:latest']
    const result = run(host(images))
    expect(removed().sort()).toEqual(
      [`factory-step:${tags.older}`, `factory-step:${tags.platform}`, `factory-step:${tags.staleRepo}`].sort(),
    )
    expect(result.out).toContain('trim: removed 3 step images')
    expect(calls()).toContain('images --filter label=factory.image=step')
    expect(calls()).toContain('builder prune -f --max-used-space 10gb')
    expect(result.out).toContain('trim: removed 1.2GB of build cache')
    expect(existsSync(join(home, 'factory-steps/.images', tags.unseen))).toBe(true)
  })

  test('over the disk line an image idle a day goes and the build cache gets the lower ceiling', () => {
    slot('basalt-ui', 1, 0.1)
    used('repo-aaaa', 2)
    used('repo-bbbb', 0.5)
    run(host(['factory-step:repo-aaaa', 'factory-step:repo-bbbb']), trim({ diskPct: -1 }))
    expect(removed()).toEqual(['factory-step:repo-aaaa'])
    expect(calls()).toContain('--max-used-space 5gb')
  })

  test('removes nothing of it while a step runs', () => {
    used('repo-aaaa', 30)
    expect(run('echo abc123').out).toContain('a step is running')
    expect(existsSync(join(home, 'factory-steps/.images/repo-aaaa'))).toBe(true)
  })

  test("removes the volume of a platform the slot's copy no longer has, keeps the one it has", () => {
    slot('basalt-ui', 1, 0.1)
    mkdirSync(join(home, 'factory-steps/basalt-ui.git'), { recursive: true })
    writeFileSync(join(home, 'factory-steps/basalt-ui.git/factory-platform-1'), 'linux/arm64')
    const bin = join(home, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'colima'), '#!/bin/sh\necho h; echo "/dev/vdb1 100 50 50 50% /var/lib/docker"\n', {
      mode: 0o755,
    })
    const volumes = ['factory-modules.basalt-ui.1.linux-arm64', 'factory-modules.basalt-ui.1.linux-amd64']
    run(host([], volumes), trim({ volumes: true }))
    expect(calls()).toContain('volume rm factory-modules.basalt-ui.1.linux-amd64')
    expect(calls()).not.toContain('volume rm factory-modules.basalt-ui.1.linux-arm64')
    expect(calls()).toContain('volume ls -q --filter label=factory.copy')
  })
})

describe('the trim of a host with volumes', () => {
  /**
   * A docker whose volumes are files (`<copy with dots>` holding the copy it belongs to), so a removal is seen by the
   * `df` of a stub `colima`: `base` percent plus ten for each volume left. A name in `$HOME/mounted` is held by a container.
   */
  const DOCKER = [
    'echo "$@" >> "$HOME/docker.log"',
    'case "$1 $2" in',
    '  "ps -q") cat "$HOME/running" 2>/dev/null ;;',
    `  "ps -aq") grep -qx "\${4#volume=}" "$HOME/mounted" 2>/dev/null && echo held ;;`,
    `  "volume ls") want="\${5#label=factory.copy}"; want="\${want#=}"`,
    `    for v in "$HOME"/volumes/*; do [ -f "$v" ] || continue; [ -z "$want" ] || [ "$(cat "$v")" = "$want" ] || continue; echo "\${v##*/}"; done ;;`,
    '  "volume inspect") cat "$HOME/volumes/$5" ;;',
    '  "volume rm") ! grep -qx "$3" "$HOME/mounted" 2>/dev/null && rm "$HOME/volumes/$3" ;;',
    '  "system df") for v in "$HOME"/volumes/*; do [ -f "$v" ] && echo "$(cat "$v") 1.5GB"; done ;;',
    'esac',
    'exit 0',
  ].join('\n')

  function host(base: number): void {
    mkdirSync(join(home, 'bin'), { recursive: true })
    mkdirSync(join(home, 'volumes'), { recursive: true })
    const df = `used=$((${base} + 10 * $(ls "$HOME/volumes" | wc -l)))`
    writeFileSync(join(home, 'bin/colima'), `#!/bin/sh\n${df}\necho h; echo "/dev/vdb1 100 50 50 $used% /var"\n`, {
      mode: 0o755,
    })
  }
  function copy(project: string, n: number, days: number): string {
    slot(project, n, days)
    writeFileSync(join(home, 'volumes', `factory-modules.${project}.${n}.linux-arm64`), `${project}/${n}\n`)
    return join(home, 'factory-steps', project, String(n))
  }
  const volume = (project: string, n: number): boolean =>
    existsSync(join(home, 'volumes', `factory-modules.${project}.${n}.linux-arm64`))
  const trimmed = (input: Partial<Parameters<typeof trimScript>[0]> = {}) =>
    run(DOCKER, trim({ volumes: true, diskPct: 75, ...input }))

  test('beside a running step an unused copy goes with its volume, and nothing of the running step is touched', () => {
    host(60)
    const running = copy('basalt-ui', 1, 0.5)
    const unused = copy('basalt-ui', 2, 3)
    writeFileSync(join(home, 'running'), 'abc123\n')
    writeFileSync(join(home, 'mounted'), 'factory-modules.basalt-ui.1.linux-arm64\n')
    const cached = entry('left-pad@1.3.0@@@1', 20)
    const result = trimmed()
    expect(result.code).toBe(0)
    expect(result.out).toContain('a step is running, the bun cache and the bare repositories are left')
    expect([existsSync(unused), existsSync(`${unused}.run`), volume('basalt-ui', 2)]).toEqual([false, false, false])
    expect([existsSync(join(running, 'package.json')), volume('basalt-ui', 1)]).toEqual([true, true])
    expect(existsSync(cached)).toBe(true)
  })

  test('a copy whose volume a container holds stays, however long its slot is idle', () => {
    host(70)
    const held = copy('basalt-ui', 1, 3)
    copy('basalt-ui', 2, 2)
    writeFileSync(join(home, 'mounted'), 'factory-modules.basalt-ui.1.linux-arm64\n')
    trimmed()
    expect([existsSync(held), volume('basalt-ui', 1)]).toEqual([true, true])
  })

  test('over the line the least recently used copies go first, one per project stays, and it stops under the line', () => {
    host(40)
    // five volumes read 90 percent: two removals bring it to 70
    const newest = copy('basalt-ui', 1, 0.1)
    const oldest = copy('basalt-ui', 2, 0.9)
    const older = copy('basalt-ui', 3, 0.8)
    const younger = copy('basalt-ui', 4, 0.3)
    const only = copy('argo', 1, 0.95)
    const result = trimmed()
    expect([newest, oldest, older, younger, only].map((dir) => existsSync(dir))).toEqual([
      true,
      false,
      false,
      true,
      true,
    ])
    expect(result.out).toContain('trim: removed 2 copies for the disk line, the disk is at 70 percent')
    // what the summary holds is what is left: three volumes of 1.5 GB
    const [, held, share] = /holds (\d+) KiB of \d+ KiB, (\d+) KiB of it in copy volumes/.exec(result.out) ?? []
    expect(Number(share)).toBe(3 * 1_464_843)
    expect(Number(held)).toBeGreaterThanOrEqual(Number(share))
  })

  test('once the other rules bring the disk under the line, no copy goes for it', () => {
    host(50)
    // three volumes read 80 percent: the idle copy's removal brings it to 70
    const newest = copy('basalt-ui', 1, 0.1)
    const recent = copy('basalt-ui', 2, 0.5)
    const idle = copy('basalt-ui', 3, 3)
    trimmed()
    expect([newest, recent, idle].map((dir) => existsSync(dir))).toEqual([true, true, false])
  })

  test('under the line a running step stops the trim, and a copy used within the week stays', () => {
    host(10)
    const idle = copy('basalt-ui', 1, 3)
    copy('basalt-ui', 2, 0.5)
    writeFileSync(join(home, 'running'), 'abc123\n')
    expect(trimmed().out).toContain('no slot copy or cache entry removed')
    rmSync(join(home, 'running'))
    expect(trimmed().out).toContain('removed 0 idle slot copies')
    expect(existsSync(idle)).toBe(true)
  })

  test("a copy's volume counts into the total, and the summary names the volumes' share", () => {
    host(10)
    const older = copy('basalt-ui', 1, 3)
    const newer = copy('basalt-ui', 2, 2)
    // 1.5 GB a volume: two are 2.8 GiB, over a ceiling the folder alone is far under
    const result = trimmed({ rootCapGib: 2 })
    expect([existsSync(older), existsSync(newer), volume('basalt-ui', 1)]).toEqual([false, true, false])
    expect(result.out).toMatch(/holds \d+ KiB of 2097152 KiB, 1464843 KiB of it in copy volumes/)
  })
})

describe('the closed-Issue sweep of the step host', () => {
  /** A stub sweep script that records its arguments, and a `sudo` that runs what it is given (the real one needs a password-less root). */
  function sweepHost(): string {
    mkdirSync(join(home, 'vps/scripts'), { recursive: true })
    writeFileSync(
      join(home, 'vps/scripts/exp-sweep.sh'),
      '#!/bin/sh\necho "$@" > "$HOME/sweep.args"\necho "exp-sweep: 2 removed, 0 kept, 0 failed, freed 5 MB"\n',
      {
        mode: 0o755,
      },
    )
    const bin = join(home, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'sudo'), '#!/bin/sh\n[ "$1" = -n ] || exit 3\nshift\nexec "$@"\n', { mode: 0o755 })
    return bin
  }
  const sh = (script: string, bin = join(home, 'bin')): { code: number; out: string } => {
    const proc = Bun.spawnSync(['sh', '-c', script], {
      env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}` },
    })
    return { code: proc.exitCode ?? -1, out: proc.stdout.toString() + proc.stderr.toString() }
  }

  test('lists the exp and agw directories by Issue number, and skips the rest', () => {
    for (const name of ['exp12', 'agw12', 'agw30', 'expfoo', 'exp', 'exp9x', 'other4']) mkdirSync(join(home, name))
    writeFileSync(join(home, 'exp77'), 'a file')
    symlinkSync(join(home, 'exp12'), join(home, 'exp88'))
    const listed = sh(scratchScript())
    expect(listed.code).toBe(0)
    expect(parseScratch(listed.out).sort((a, b) => a - b)).toEqual([12, 30])
  })

  test('a directory numbered 0 is no Issue', () => {
    expect(parseScratch('scratch 0\nscratch 00\nscratch 4')).toEqual([4])
  })

  test('a home with none lists nothing', () => {
    const listed = sh(scratchScript())
    expect(listed.code).toBe(0)
    expect(parseScratch(listed.out)).toEqual([])
  })

  test('calls the sweep script as root with the closed ids', () => {
    const bin = sweepHost()
    const result = sh(sweepScript([2719, 2720]), bin)
    expect(result.code).toBe(0)
    expect(result.out).toContain('exp-sweep: 2 removed')
    expect(readFileSync(join(home, 'sweep.args'), 'utf8').trim()).toBe('--closed 2719 2720')
  })

  test('puts only whole numbers on the command line', () => {
    const bin = sweepHost()
    sh(sweepScript([5, Number.NaN, -3, 1.5, 6]), bin)
    expect(readFileSync(join(home, 'sweep.args'), 'utf8').trim()).toBe('--closed 5 6')
  })

  test('a host without the script says so and exits 0', () => {
    const result = sh(sweepScript([5]))
    expect(result.code).toBe(0)
    expect(result.out).toContain('trim: no vps/scripts/exp-sweep.sh')
  })

  test('a failing sweep reports in a trim line and exits 0', () => {
    const bin = sweepHost()
    writeFileSync(join(bin, 'sudo'), '#!/bin/sh\necho "sudo: a password is required"; exit 1\n', { mode: 0o755 })
    const result = sh(sweepScript([5]), bin)
    expect(result.code).toBe(0)
    expect(result.out).toContain('trim: exp-sweep.sh did not finish cleanly')
  })
})
