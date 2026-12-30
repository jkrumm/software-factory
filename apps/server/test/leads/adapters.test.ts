import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import {
  nextKey,
  parseSpool,
  type SpoolLine,
  spoolFileName,
  summarize,
  parseSummary,
} from '@software-factory/contract/spool'
import { allowOnly, rootedRepos } from '../../src/adapters/git/repos.ts'
import { gitWorktrees, installCommandOf } from '../../src/adapters/git/worktrees.ts'
import { EXIT_TIMEOUT, runProcess, withStderr } from '../../src/adapters/process.ts'
import { terminalName, tabId } from '../../src/adapters/hc/terminals.ts'
import { SpoolReplayer } from '../../src/adapters/leads/spool.ts'
import { loadLeadSettings } from '../../src/adapters/leads/settings.ts'

let base: string

beforeAll(() => {
  base = realpathSync(mkdtempSync('/tmp/factory-adapters-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('the trust boundary', () => {
  const root = () => join(base, 'root')
  beforeAll(() => {
    mkdirSync(join(root(), 'proj'), { recursive: true })
    mkdirSync(join(base, 'outside', 'secret'), { recursive: true })
    mkdirSync(join(base, 'root-evil', 'proj'), { recursive: true })
    writeFileSync(join(root(), 'a-file'), '')
    symlinkSync(join(base, 'outside', 'secret'), join(root(), 'link-out'))
    symlinkSync(join(root(), 'proj'), join(root(), 'link-in'))
  })
  const locate = (repo: string) => rootedRepos([root()]).locate(repo)

  test('a name under a root, or a path inside it, is a repo; the link inside resolves to its target', async () => {
    const real = (await locate('proj')).ok && (await locate('proj'))
    expect(real).toMatchObject({ ok: true })
    expect(await locate(join(root(), 'proj'))).toEqual(await locate('proj'))
    expect(await locate('link-in')).toEqual(await locate('proj'))
  })

  test.each([
    ['..', 'a parent of the root'],
    ['../outside/secret', 'a path through ..'],
    ['link-out', 'a link out of the roots'],
    ['a-file', 'a file'],
    ['missing', 'a missing directory'],
    ['', 'the root itself'],
    ['@evil', 'a sibling that shares the root name as a prefix'],
    ['/etc', 'an absolute path elsewhere'],
  ])('%p (%s) is refused', async (repo) => {
    const result = await locate(repo === '@evil' ? join(base, 'root-evil', 'proj') : repo)
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.error.kind).toBe('refused')
  })
})

describe('the repo allowlist', () => {
  const work = () => join(base, 'work')
  beforeAll(() => {
    mkdirSync(join(work(), 'workrepo', '.claude', 'worktrees', 'x'), { recursive: true })
    mkdirSync(join(work(), 'work-evil'), { recursive: true })
    mkdirSync(join(work(), 'product'), { recursive: true })
    symlinkSync(join(work(), 'product'), join(work(), 'work-link'))
  })
  const locate = (repo: string) => rootedRepos([join(base, 'root')], [join(work(), 'workrepo')]).locate(repo)

  test('the listed repo is in by path, by name and as a worktree; its siblings are not', async () => {
    const workrepo = await locate(join(work(), 'workrepo'))
    expect(workrepo).toEqual({ ok: true, value: join(work(), 'workrepo') })
    expect(await locate('workrepo')).toEqual(workrepo)
    expect(await locate(join(work(), 'workrepo', '.claude', 'worktrees', 'x'))).toMatchObject({ ok: true })
    for (const refused of [
      work(),
      join(work(), 'product'),
      join(work(), 'work-evil'),
      join(work(), 'work-link'),
      'product',
    ]) {
      expect((await locate(refused)).ok).toBe(false)
    }
  })

  test('allowOnly is true for the listed repo and its worktrees, false for a repo under a root', async () => {
    mkdirSync(join(base, 'root', 'rooted'), { recursive: true })
    const only = allowOnly([join(base, 'root')], [join(work(), 'workrepo')])
    expect(await only(join(work(), 'workrepo'))).toBe(true)
    expect(await only(join(work(), 'workrepo', '.claude', 'worktrees', 'x'))).toBe(true)
    expect(await only(join(base, 'root', 'rooted'))).toBe(false)
    expect(await only(join(work(), 'product'))).toBe(false)
  })

  test('a note is forced into a turn after 30 s; the screen rule waits five minutes', () => {
    const read = loadLeadSettings({ HOME: '/home/x' })
    expect([read.forceNoteAfterMs, read.idleScreenMs]).toEqual([30_000, 5 * 60_000])
  })

  test('the settings read it as absolute paths', () => {
    expect(loadLeadSettings({ HOME: '/home/x' }).repoAllow).toEqual([])
    // the open seat takes work always unless asked to wait for the Claude accounts to run short
    expect(loadLeadSettings({ HOME: '/home/x' }).openWhen).toBe('always')
    expect(loadLeadSettings({ HOME: '/home/x', FACTORY_OPEN_WHEN: 'claude-short' }).openWhen).toBe('claude-short')
    expect(() => loadLeadSettings({ HOME: '/home/x', FACTORY_OPEN_WHEN: 'never' })).toThrow(/FACTORY_OPEN_WHEN/)
    expect(loadLeadSettings({ HOME: '/home/x', FACTORY_REPO_ALLOW: '/a/one:/b/two' }).repoAllow).toEqual([
      '/a/one',
      '/b/two',
    ])
    expect(() => loadLeadSettings({ HOME: '/home/x', FACTORY_REPO_ALLOW: 'relative' })).toThrow(/FACTORY_REPO_ALLOW/)
  })
})

describe('FACTORY_LANDING_HANDOVER', () => {
  const read = (value?: string) => loadLeadSettings({ HOME: '/home/x', FACTORY_LANDING_HANDOVER: value })
  const end = new Date('2027-01-04T00:00:00Z')
  const before = new Date(end.getTime() - 1000)
  const after = new Date(end.getTime() + 1000)

  test('plain on, unset and plain off hold at every instant and carry no end', () => {
    for (const [value, on] of [
      [undefined, true],
      ['on', true],
      ['off', false],
    ] as const) {
      expect([read(value).landingHandover(before), read(value).landingHandover(after)]).toEqual([on, on])
      expect(read(value).timed).toEqual([])
    }
  })

  test('off until an instant: off one second before it, on from it', () => {
    const settings = read('off until 2027-01-04T00:00:00Z')
    expect([before, end, after].map((at) => settings.landingHandover(at))).toEqual([false, true, true])
    expect(settings.timed).toMatchObject([{ name: 'FACTORY_LANDING_HANDOVER', value: 'off', until: end }])
  })

  test('a form that does not read stops the start with the name of the setting', () => {
    for (const value of [
      'off until January',
      'off until 2027-02-30T00:00:00Z',
      'on until 2027-01-04T00:00:00Z',
      'no',
    ]) {
      expect(() => read(value)).toThrow(/FACTORY_LANDING_HANDOVER/)
    }
  })
})

describe('the spool replay', () => {
  const dirOf = () => mkdtempSync(join(base, 'spool-'))
  const append = (dir: string, session: string, kind: SpoolLine['kind'], at = '2026-11-07T10:00:00.000Z') => {
    const file = join(dir, spoolFileName(session))
    const lines = existsSync(file) ? parseSpool(readFileSync(file, 'utf8')) : []
    const summary = summarize(
      parseSummary(existsSync(`${file}.base`) ? readFileSync(`${file}.base`, 'utf8') : ''),
      lines,
    )
    const line: SpoolLine = { key: nextKey(summary, session, kind), session, kind, at }
    appendFileSync(file, `${JSON.stringify(line)}\n`)
    return line
  }

  test('lines past the offset go to the sink once; a line still being written waits for its newline', async () => {
    const dir = dirOf()
    const seen: string[] = []
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(),
      sink: async (lines) => void seen.push(...lines.map((l) => l.key)),
    })
    append(dir, 'lead-1-1', 'session_started')
    append(dir, 'lead-1-1', 'turn_started')
    expect((await replayer.replay()).lines).toBe(2)
    expect((await replayer.replay()).lines).toBe(0)
    appendFileSync(join(dir, spoolFileName('lead-1-1')), '{"key":"half')
    expect((await replayer.replay()).lines).toBe(0)
    expect(seen).toEqual(['lead-1-1:session_started:0', 'lead-1-1:turn_started:1'])
  })

  test('a sink that fails holds the offset: the lines come again', async () => {
    const dir = dirOf()
    let fail = true
    const seen: string[] = []
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(),
      sink: async (lines) => {
        if (fail) throw new Error('the database is down')
        seen.push(...lines.map((l) => l.key))
      },
    })
    append(dir, 'lead-1-1', 'session_started')
    await replayer.replay()
    expect(seen).toEqual([])
    fail = false
    expect((await replayer.replay()).lines).toBe(1)
    expect(seen).toEqual(['lead-1-1:session_started:0'])
  })

  test('a line of a kind a release removed is dropped without a fault; the lines around it are stored', async () => {
    const dir = dirOf()
    const seen: string[] = []
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(),
      sink: async (lines) => void seen.push(...lines.map((l) => l.key)),
    })
    const file = join(dir, spoolFileName('lead-1-1'))
    append(dir, 'lead-1-1', 'session_started')
    for (const kind of ['prompt_idle', 'prompt_blocked', 'quota_resume', 'wait_declared', 'wait_cleared']) {
      const at = new Date().toISOString()
      appendFileSync(file, `${JSON.stringify({ key: `lead-1-1:${kind}:0`, session: 'lead-1-1', kind, at })}\n`)
    }
    append(dir, 'lead-1-1', 'turn_started')
    expect(await replayer.replay()).toMatchObject({ lines: 2, rejected: 0 })
    expect(seen).toEqual(['lead-1-1:session_started:0', 'lead-1-1:turn_started:1'])
  })

  test('a poison line is skipped and counted; the lines around it are stored and the offset moves on', async () => {
    const dir = dirOf()
    const seen: string[] = []
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(),
      sink: async (lines) => {
        for (const l of lines) {
          if (l.kind === 'turn_ended') throw Object.assign(new Error('unicode'), { errno: '22P05' })
          seen.push(l.key)
        }
      },
    })
    const file = join(dir, spoolFileName('lead-1-1'))
    append(dir, 'lead-1-1', 'session_started')
    append(dir, 'lead-1-1', 'turn_ended')
    appendFileSync(file, '{"key":"x","session":"lead-1-1","kind":"turn_started","at":"nope"}\n')
    append(dir, 'lead-1-1', 'api_error')
    const first = await replayer.replay()
    expect(first.rejected).toBe(2)
    expect(seen).toEqual(['lead-1-1:session_started:0', 'lead-1-1:api_error:1'])
    expect(await replayer.replay()).toMatchObject({ lines: 0, rejected: 0 })
  })

  test('a first pass skips the lines the database holds: one read of their keys, only the rest reach the sink', async () => {
    const dir = dirOf()
    const file = join(dir, spoolFileName('lead-1-1'))
    const stored = new Set<string>()
    for (let i = 0; i < 2000; i++) {
      const key = `lead-1-1:turn_started:${i}`
      stored.add(key)
      appendFileSync(
        file,
        `${JSON.stringify({ key, session: 'lead-1-1', kind: 'turn_started', at: '2026-11-07T10:00:00.000Z' })}\n`,
      )
    }
    const reads: string[][] = []
    const seen: string[] = []
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(),
      sink: async (lines) => void seen.push(...lines.map((l) => l.key)),
      knownKeys: async (sessions) => {
        reads.push(sessions)
        return stored
      },
    })
    expect((await replayer.replay()).lines).toBe(2000)
    expect(seen).toEqual([])
    const fresh = [
      append(dir, 'lead-1-1', 'turn_ended'),
      append(dir, 'lead-1-1', 'turn_started'),
      append(dir, 'lead-1-1', 'api_error'),
    ].map((line) => line.key)
    expect(await replayer.replay()).toMatchObject({ lines: 3, rejected: 0 })
    expect(seen).toEqual(fresh)
    expect(reads).toEqual([['lead-1-1']])
  })

  test('a line the database refused as data is still counted as read, and a line written during the first pass is not lost', async () => {
    const dir = dirOf()
    const seen: string[] = []
    const file = join(dir, spoolFileName('lead-1-1'))
    append(dir, 'lead-1-1', 'session_started')
    append(dir, 'lead-1-1', 'turn_ended')
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(),
      sink: async (lines) => {
        for (const l of lines) {
          if (l.kind === 'turn_ended') throw Object.assign(new Error('unicode'), { errno: '22P05' })
          seen.push(l.key)
        }
      },
      knownKeys: async () => {
        // a hook writes while the first pass is reading the keys: the line is not in the set, so it is read and stored
        appendFileSync(
          file,
          `${JSON.stringify({ key: 'lead-1-1:api_error:2', session: 'lead-1-1', kind: 'api_error', at: '2026-11-07T10:00:00.000Z' })}\n`,
        )
        return new Set(['lead-1-1:session_started:0'])
      },
    })
    expect(await replayer.replay()).toMatchObject({ lines: 3, rejected: 1 })
    expect(seen).toEqual(['lead-1-1:api_error:2'])
  })

  test('a failed key read leaves the first pass for the next one', async () => {
    const dir = dirOf()
    const seen: string[] = []
    let down = true
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(),
      sink: async (lines) => void seen.push(...lines.map((l) => l.key)),
      knownKeys: async () => {
        if (down) throw new Error('the database is down')
        return new Set(['lead-1-1:session_started:0'])
      },
    })
    append(dir, 'lead-1-1', 'session_started')
    await expect(replayer.replay()).rejects.toThrow('the database is down')
    expect(seen).toEqual([])
    down = false
    expect((await replayer.replay()).lines).toBe(1)
    expect(seen).toEqual([])
  })

  test('a quiet, read, large file is rotated and the numbering carries on from its sums', async () => {
    const dir = dirOf()
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(Date.now() + 3_600_000),
      sink: async () => {},
      rotateBytes: 100,
      quietMs: 1,
    })
    for (let i = 0; i < 4; i++) append(dir, 'lead-1-1', i % 2 === 0 ? 'turn_started' : 'turn_ended')
    const result = await replayer.replay()
    expect(result.rotated).toEqual([spoolFileName('lead-1-1')])
    expect(existsSync(join(dir, spoolFileName('lead-1-1')))).toBe(false)
    const next = append(dir, 'lead-1-1', 'turn_started')
    expect(next.key).toBe('lead-1-1:turn_started:3')
    expect(existsSync(join(dir, `${spoolFileName('lead-1-1')}.retired`))).toBe(false)
  })

  test("a spool of no lead quiet for 30 days keeps its sums; a lead's go; unread lines stay", async () => {
    const dir = dirOf()
    let days = 0
    let refuse = false
    const seen: string[] = []
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(Date.now() + days * 24 * 3_600_000),
      sink: async (lines) => {
        if (refuse && lines.some((l) => l.session === 'lead-3-1')) throw new Error('refused by the database')
        seen.push(...lines.map((l) => l.session))
      },
    })
    const file = (session: string) => join(dir, spoolFileName(session))
    append(dir, 'lead-1-1', 'session_started')
    writeFileSync(`${file('lead-2-1')}.base`, JSON.stringify({ turns: 2, lastAt: null, current: {} }))
    append(dir, 'team-queue-manager', 'turn_started')
    days = 29
    expect((await replayer.replay()).expired).toEqual([])
    refuse = true
    append(dir, 'lead-3-1', 'session_started')
    append(dir, 'team-queue-manager', 'turn_ended')
    days = 31
    const gone = ['lead-1-1', 'lead-2-1'].map((s) => spoolFileName(s))
    expect((await replayer.replay()).expired.toSorted()).toEqual(gone)
    // the file after the refused one is stored all the same
    expect(seen.at(-1)).toBe('team-queue-manager')
    expect(existsSync(file('team-queue-manager'))).toBe(false)
    expect(append(dir, 'team-queue-manager', 'turn_started').key).toBe('team-queue-manager:turn_started:2')
    expect(existsSync(`${file('lead-1-1')}.base`)).toBe(false)
    expect(existsSync(`${file('lead-2-1')}.base`)).toBe(false)
    expect(existsSync(file('lead-3-1'))).toBe(true)
  })

  test('two replays at once read each file once', async () => {
    const dir = dirOf()
    const seen: string[] = []
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(),
      sink: async (lines) => {
        await Bun.sleep(5)
        seen.push(...lines.map((l) => l.key))
      },
    })
    append(dir, 'lead-1-1', 'session_started')
    append(dir, 'lead-2-1', 'session_started')
    const [first, second] = await Promise.all([replayer.replay(), replayer.replay()])
    expect(second).toBe(first)
    expect(seen).toEqual(['lead-1-1:session_started:0', 'lead-2-1:session_started:0'])
    expect((await replayer.replay()).lines).toBe(0)
  })

  test('a read file quiet for hours leaves the walk however small, and a resumed lead keeps its numbering', async () => {
    const dir = dirOf()
    let hours = 1
    const replayer = new SpoolReplayer({
      dir,
      now: () => new Date(Date.now() + hours * 3_600_000),
      sink: async () => {},
    })
    append(dir, 'lead-1-1', 'turn_started')
    expect((await replayer.replay()).rotated).toEqual([])
    hours = 7
    expect((await replayer.replay()).rotated).toEqual([spoolFileName('lead-1-1')])
    expect(await replayer.replay()).toMatchObject({ files: 0 })
    expect(append(dir, 'lead-1-1', 'turn_started').key).toBe('lead-1-1:turn_started:2')
    expect(await replayer.replay()).toMatchObject({ files: 1, lines: 1 })
  })

  test.each(['timeout', 'gone'])(
    'a sink whose database is %s ends the replay at the first file, and the next pass reads the keys again',
    async (kind) => {
      const dir = dirOf()
      let down = true
      let reads = 0
      const tried: string[] = []
      const replayer = new SpoolReplayer({
        dir,
        now: () => new Date(),
        sink: async (lines) => {
          tried.push(...lines.map((l) => l.session))
          if (down) throw Object.assign(new Error('the database is down'), { kind })
        },
        knownKeys: async () => {
          reads++
          return new Set<string>()
        },
      })
      append(dir, 'lead-1-1', 'session_started')
      append(dir, 'lead-2-1', 'session_started')
      await expect(replayer.replay()).rejects.toThrow('the database is down')
      expect(tried).toEqual(['lead-1-1'])
      down = false
      expect((await replayer.replay()).lines).toBe(2)
      expect(reads).toBe(2)
    },
  )
})

describe('git worktrees', () => {
  async function git(cwd: string, ...args: string[]) {
    const proc = Bun.spawn(['git', ...args], {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@x',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@x',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited])
    if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`)
    return out.trim()
  }
  async function repo() {
    const dir = mkdtempSync(join(base, 'git-'))
    const origin = join(dir, 'origin.git')
    const work = join(dir, 'work')
    mkdirSync(origin)
    mkdirSync(work)
    await git(origin, 'init', '-q', '--bare', '-b', 'master')
    await git(work, 'init', '-q', '-b', 'master')
    writeFileSync(join(work, 'a.txt'), 'a\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'init')
    await git(work, 'remote', 'add', 'origin', origin)
    await git(work, 'push', '-q', 'origin', 'master')
    return work
  }
  const trees = gitWorktrees()
  const value = async <T>(
    promise: Promise<{ ok: true; value: T } | { ok: false; error: { detail: string } }>,
  ): Promise<T> => {
    const result = await promise
    if (!result.ok) throw new Error(result.error.detail)
    return result.value
  }

  test('create cuts the branch from the remote default and is idempotent per branch', async () => {
    const work = await repo()
    const first = await value(trees.create({ repo: work, branch: 'factory/1-1' }))
    expect(first.base).toBe('origin/master')
    expect(first.sha).toBe(await git(work, 'rev-parse', 'origin/master'))
    expect(existsSync(join(first.path, 'a.txt'))).toBe(true)
    const again = await value(trees.create({ repo: work, branch: 'factory/1-1' }))
    expect(again).toEqual(first)
  })

  /** What a `git worktree add` killed part way leaves: the tree, git's own lock on it, no marker. */
  async function halfMade(work: string, branch: string): Promise<string> {
    const path = join(work, '.claude', 'worktrees', branch.replaceAll('/', '-'))
    await git(work, 'worktree', 'add', '-q', '-b', branch, path, 'origin/master')
    await git(work, 'worktree', 'lock', '--reason', 'initializing', path)
    return path
  }

  test('create clears a locked tree with no marker that a killed add left, and makes a fresh one', async () => {
    const work = await repo()
    const path = await halfMade(work, 'factory/50-1')
    writeFileSync(join(path, 'left.txt'), 'of the killed add\n')

    const tree = await value(trees.create({ repo: work, branch: 'factory/50-1' }))

    expect(existsSync(join(tree.path, 'a.txt'))).toBe(true)
    expect(existsSync(join(tree.path, 'left.txt'))).toBe(false)
    expect(await git(work, 'worktree', 'list', '--porcelain')).not.toContain('locked')
    expect(await value(trees.create({ repo: work, branch: 'factory/50-1' }))).toEqual(tree)
  })

  test('a half-made tree that cannot be cleared is named in the failure', async () => {
    const work = await repo()
    await halfMade(work, 'factory/51-1')
    const stuck = gitWorktrees({
      run: (cmd, timeoutMs, options) =>
        cmd.includes('remove')
          ? Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: cannot remove' })
          : runProcess(cmd, timeoutMs, options),
    })

    const result = await stuck.create({ repo: work, branch: 'factory/51-1' })

    if (result.ok) throw new Error('the create did not fail')
    expect(result.error.detail).toBe(
      'the half-made worktree of factory/51-1 could not be cleared (git worktree failed (exit 128): fatal: cannot remove)',
    )
  })

  test('the add gets minutes, not the 30 s of other git calls, and a kill reaches its children', async () => {
    const work = await repo()
    const adds: { timeoutMs: number; group: boolean | undefined }[] = []
    const watched = gitWorktrees({
      run: (cmd, timeoutMs, options) => {
        if (cmd.includes('add')) adds.push({ timeoutMs, group: options?.group })
        return runProcess(cmd, timeoutMs, options)
      },
    })

    await value(watched.create({ repo: work, branch: 'factory/52-1' }))

    expect(adds).toEqual([{ timeoutMs: 300_000, group: true }])
  })

  test('create leaves a tree with commits and no marker alone', async () => {
    const work = await repo()
    const path = await halfMade(work, 'factory/53-1')
    await git(path, 'commit', '-q', '--allow-empty', '-m', 'somebody worked here')

    const result = await trees.create({ repo: work, branch: 'factory/53-1' })

    if (result.ok) throw new Error('the create did not refuse')
    expect(result.error.detail).toContain('has commits and no finished setup')
    expect(existsSync(join(path, 'a.txt'))).toBe(true)
  })

  test('create hides the worktrees in info/exclude, once, keeping what is there', async () => {
    const work = await repo()
    const exclude = join(work, '.git', 'info', 'exclude')
    writeFileSync(exclude, '*.tmp')
    await value(trees.create({ repo: work, branch: 'factory/10-1' }))
    await value(trees.create({ repo: work, branch: 'factory/11-1' }))
    expect(readFileSync(exclude, 'utf8')).toBe('*.tmp\n.claude/worktrees/\n')

    // Claude Code writes its own spelling: it counts
    writeFileSync(exclude, '**/.claude/worktrees/\n')
    await value(trees.create({ repo: work, branch: 'factory/12-1' }))
    expect(readFileSync(exclude, 'utf8')).toBe('**/.claude/worktrees/\n')
  })

  test('after a create, the maintenance a commit starts leaves a half-made worktree record alone', async () => {
    const work = await repo()
    // in the foreground, so it has run when the commit returns
    await git(work, 'config', 'maintenance.auto', 'true')
    await git(work, 'config', 'maintenance.autoDetach', 'false')
    await value(trees.create({ repo: work, branch: 'factory/13-1' }))
    // what `git worktree add` has on disk before its lock and gitdir are written
    const half = join(work, '.git', 'worktrees', 'half')
    mkdirSync(half)

    await git(work, 'commit', '-q', '--allow-empty', '-m', 'an ordinary commit')

    expect(existsSync(half)).toBe(true)
  })

  test('the install is chosen by the lockfile, and never rewrites it', () => {
    expect(installCommandOf(['a.txt'])).toBeUndefined()
    expect(installCommandOf(['package.json'])).toEqual(['bun', 'install', '--no-save'])
    expect(installCommandOf(['package.json', 'bun.lock'])).toEqual(['bun', 'install', '--frozen-lockfile'])
    expect(installCommandOf(['package.json', 'bun.lockb'])).toEqual(['bun', 'install', '--frozen-lockfile'])
    expect(installCommandOf(['package.json', 'pnpm-lock.yaml'])).toEqual(['pnpm', 'install', '--frozen-lockfile'])
    expect(installCommandOf(['package.json', 'package-lock.json'])).toEqual(['npm', 'ci'])
    expect(installCommandOf(['package.json', 'yarn.lock'])).toEqual(['yarn', 'install', '--frozen-lockfile'])
  })

  test("a checkout never installed is installed, so the worktree's tsconfig resolves through it", async () => {
    const work = await repo()
    mkdirSync(join(work, 'shared'))
    writeFileSync(
      join(work, 'package.json'),
      JSON.stringify({ name: 'x', private: true, dependencies: { shared: 'file:./shared' } }),
    )
    writeFileSync(join(work, 'shared', 'package.json'), JSON.stringify({ name: 'shared', version: '1.0.0' }))
    writeFileSync(join(work, 'shared', 'base.json'), '{"compilerOptions":{"strict":true}}')
    writeFileSync(join(work, 'tsconfig.json'), '{"extends":"shared/base.json"}')
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'a tsconfig that extends a package')
    await git(work, 'push', '-q', 'origin', 'master')
    expect(existsSync(join(work, 'node_modules'))).toBe(false)

    const tree = await value(trees.create({ repo: work, branch: 'factory/40-1' }))

    // the worktree installs nothing of its own: the resolution walks up into the checkout the setup installed
    expect(existsSync(join(tree.path, 'node_modules'))).toBe(false)
    expect(existsSync(join(work, 'node_modules', 'shared', 'base.json'))).toBe(true)
    const resolve = createRequire(join(tree.path, 'tsconfig.json'))
    expect(resolve.resolve('shared/base.json')).toBe(join(work, 'node_modules', 'shared', 'base.json'))
    // an install with no lockfile writes none into the checkout somebody else deploys
    expect(existsSync(join(work, 'bun.lock'))).toBe(false)
  })

  test('a checkout already installed is not installed again', async () => {
    const work = await repo()
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'x', private: true }))
    // a lockfile bun refuses: read, it would fail the create
    writeFileSync(join(work, 'bun.lock'), 'not a lockfile\n')
    mkdirSync(join(work, 'node_modules'))
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'installed')
    await git(work, 'push', '-q', 'origin', 'master')

    await value(trees.create({ repo: work, branch: 'factory/41-1' }))
  })

  test('an install that fails stops the create with the command named, and leaves no worktree', async () => {
    const work = await repo()
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'x', private: true }))
    writeFileSync(join(work, 'bun.lock'), 'not a lockfile\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'a lockfile bun refuses')
    await git(work, 'push', '-q', 'origin', 'master')

    const result = await trees.create({ repo: work, branch: 'factory/42-1' })
    if (result.ok) throw new Error('the install did not fail')
    expect(result.error.detail).toStartWith('bun install --frozen-lockfile failed (exit 1)')
    expect(await git(work, 'worktree', 'list', '--porcelain')).not.toContain('factory-42-1')
  })

  test('restore leaves a worktree that is there, and makes one that was removed again on its branch, commits kept', async () => {
    const work = await repo()
    const made = await value(trees.create({ repo: work, branch: 'factory/6-1' }))
    expect(await value(trees.restore({ repo: work, branch: 'factory/6-1', path: made.path }))).toEqual({
      restored: false,
    })

    writeFileSync(join(made.path, 'kept.txt'), 'k')
    await git(made.path, 'add', '.')
    await git(made.path, 'commit', '-q', '-m', 'work')
    rmSync(made.path, { recursive: true, force: true })
    expect(await value(trees.restore({ repo: work, branch: 'factory/6-1', path: made.path }))).toEqual({
      restored: true,
    })
    expect(existsSync(join(made.path, 'kept.txt'))).toBe(true)

    // the branch gone too: cut afresh from the base at the same path
    await git(work, 'worktree', 'remove', '--force', made.path)
    await git(work, 'branch', '-D', 'factory/6-1')
    expect(await value(trees.restore({ repo: work, branch: 'factory/6-1', path: made.path }))).toEqual({
      restored: true,
    })
    expect(existsSync(join(made.path, 'a.txt'))).toBe(true)
    expect(existsSync(join(made.path, 'kept.txt'))).toBe(false)
  })

  test('restore keeps the tracking of a pushed branch and needs no network for one that is here', async () => {
    const work = await repo()
    const made = await value(trees.create({ repo: work, branch: 'factory/8-1' }))
    await git(made.path, 'push', '-q', '-u', 'origin', 'factory/8-1')
    await git(work, 'worktree', 'remove', '--force', made.path)
    await git(work, 'remote', 'set-url', 'origin', join(work, 'no-such-remote'))
    expect(await value(trees.restore({ repo: work, branch: 'factory/8-1', path: made.path }))).toEqual({
      restored: true,
    })
    expect(await git(made.path, 'rev-parse', '--abbrev-ref', 'factory/8-1@{upstream}')).toBe('origin/factory/8-1')
  })

  test('restore of a branch gone here checks out the remote copy with its tracking, and refuses when the remote cannot be read', async () => {
    const work = await repo()
    const made = await value(trees.create({ repo: work, branch: 'factory/9-1' }))
    writeFileSync(join(made.path, 'pushed.txt'), 'p')
    await git(made.path, 'add', '.')
    await git(made.path, 'commit', '-q', '-m', 'pushed work')
    await git(made.path, 'push', '-q', '-u', 'origin', 'factory/9-1')
    await git(work, 'worktree', 'remove', '--force', made.path)
    await git(work, 'branch', '-D', 'factory/9-1')
    const origin = await git(work, 'remote', 'get-url', 'origin')
    await git(work, 'remote', 'set-url', 'origin', join(work, 'no-such-remote'))
    expect((await trees.restore({ repo: work, branch: 'factory/9-1', path: made.path })).ok).toBe(false)
    expect(existsSync(made.path)).toBe(false)
    await git(work, 'remote', 'set-url', 'origin', origin)
    expect(await value(trees.restore({ repo: work, branch: 'factory/9-1', path: made.path }))).toEqual({
      restored: true,
    })
    expect(existsSync(join(made.path, 'pushed.txt'))).toBe(true)
    expect(await git(made.path, 'rev-parse', '--abbrev-ref', 'factory/9-1@{upstream}')).toBe('origin/factory/9-1')
  })

  /** A lead's tree with a pushed-nowhere commit, then half made again: git's lock, files missing from the checkout. */
  async function killedInRestore(work: string, branch: string): Promise<{ path: string; tip: string }> {
    const made = await value(trees.create({ repo: work, branch }))
    writeFileSync(join(made.path, 'c.txt'), 'c\n')
    await git(made.path, 'add', '.')
    await git(made.path, 'commit', '-q', '-m', 'of the lead')
    const tip = await git(made.path, 'rev-parse', 'HEAD')
    await git(work, 'worktree', 'lock', '--reason', 'initializing', made.path)
    rmSync(join(made.path, 'a.txt'))
    return { path: made.path, tip }
  }

  test('restore makes a locked, partly checked out tree again, whole and with the commits of the branch', async () => {
    const work = await repo()
    for (const [branch, lost] of [
      ['factory/60-1', []],
      ['factory/61-1', ['.git']],
    ] as const) {
      const { path, tip } = await killedInRestore(work, branch)
      for (const name of lost) rmSync(join(path, name))

      expect(await value(trees.restore({ repo: work, branch, path }))).toEqual({ restored: true })

      expect(await git(path, 'status', '--porcelain')).toBe('')
      expect(await git(path, 'rev-parse', 'HEAD')).toBe(tip)
      expect(existsSync(join(path, 'a.txt'))).toBe(true)
      expect(await git(work, 'worktree', 'list', '--porcelain')).not.toContain('locked')
    }
  })

  test('two restores of one path at once make the tree once', async () => {
    const work = await repo()
    const { path } = await killedInRestore(work, 'factory/62-1')
    let adds = 0
    const watched = gitWorktrees({
      run: (cmd, timeoutMs, options) => {
        if (cmd.includes('add')) adds++
        return runProcess(cmd, timeoutMs, options)
      },
    })
    const input = { repo: work, branch: 'factory/62-1', path }

    await Promise.all([value(watched.restore(input)), value(watched.restore(input))])

    expect(adds).toBe(1)
  })

  test('a restore whose add fails leaves no tree, and the next one makes it whole', async () => {
    const work = await repo()
    const made = await value(trees.create({ repo: work, branch: 'factory/63-1' }))
    await git(work, 'worktree', 'remove', made.path)
    // cut off after the tree is there, as a time limit does it
    const cut = gitWorktrees({
      run: async (cmd, timeoutMs, options) => {
        const done = await runProcess(cmd, timeoutMs, options)
        return cmd.includes('add') ? { exitCode: EXIT_TIMEOUT, stdout: '' } : done
      },
    })
    const input = { repo: work, branch: 'factory/63-1', path: made.path }

    expect((await cut.restore(input)).ok).toBe(false)
    expect(existsSync(made.path)).toBe(false)
    expect(await value(trees.restore(input))).toEqual({ restored: true })
  })

  test('restore never replaces a directory that is no worktree', async () => {
    const work = await repo()
    const path = join(work, '.claude', 'worktrees', 'factory-7-1')
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'mine.txt'), 'm')
    const result = await trees.restore({ repo: work, branch: 'factory/7-1', path })
    expect(result.ok).toBe(false)
    expect(existsSync(join(path, 'mine.txt'))).toBe(true)
  })

  test('remove takes a clean worktree whose branch is on the base; one with changes or commits is kept, and says why', async () => {
    const work = await repo()
    const clean = await value(trees.create({ repo: work, branch: 'factory/2-1' }))
    expect(
      await value(trees.remove({ repo: work, branch: 'factory/2-1', path: null, shipped: [], issue: 1, attempt: 1 })),
    ).toEqual({
      removed: true,
    })
    expect(existsSync(clean.path)).toBe(false)

    const dirty = await value(trees.create({ repo: work, branch: 'factory/3-1' }))
    writeFileSync(join(dirty.path, 'new.txt'), 'x')
    expect(
      await value(trees.remove({ repo: work, branch: 'factory/3-1', path: null, shipped: [], issue: 1, attempt: 1 })),
    ).toEqual({
      kept: 'it has uncommitted changes',
      path: dirty.path,
    })

    const ahead = await value(trees.create({ repo: work, branch: 'factory/4-1' }))
    writeFileSync(join(ahead.path, 'b.txt'), 'b')
    await git(ahead.path, 'add', '.')
    await git(ahead.path, 'commit', '-q', '-m', 'work')
    expect(
      await value(trees.remove({ repo: work, branch: 'factory/4-1', path: null, shipped: [], issue: 1, attempt: 1 })),
    ).toEqual({
      kept: 'its commits are not on origin/master',
      path: ahead.path,
      unlanded: true,
    })
    // pushed and merged on the remote: now it is on the base
    await git(ahead.path, 'push', '-q', 'origin', 'factory/4-1:master')
    expect(
      await value(trees.remove({ repo: work, branch: 'factory/4-1', path: null, shipped: [], issue: 1, attempt: 1 })),
    ).toEqual({
      removed: true,
    })
  })

  const input = (work: string, branch: string, path: string | null, shipped: string[] = []) => ({
    repo: work,
    branch,
    path,
    shipped,
    issue: 1,
    attempt: 1,
  })

  test('remove archives the untracked files of a worktree and takes it; a tracked change keeps it, and says which', async () => {
    const work = await repo()
    const archiveDir = mkdtempSync(join(base, 'archive-'))
    const archiving = gitWorktrees({ archiveDir })
    const scratch = await value(trees.create({ repo: work, branch: 'factory/20-2' }))
    writeFileSync(join(scratch.path, '.review-reply.json'), '{"a":1}')
    mkdirSync(join(scratch.path, 'notes'))
    writeFileSync(join(scratch.path, 'notes', 'x.md'), 'x')
    writeFileSync(join(scratch.path, '.gitignore'), '')
    expect(await value(archiving.remove({ ...input(work, 'factory/20-2', null), issue: 20, attempt: 2 }))).toEqual({
      removed: true,
    })
    expect(existsSync(scratch.path)).toBe(false)
    const dest = join(archiveDir, '20', '2', 'worktree')
    expect(readFileSync(join(dest, '.review-reply.json'), 'utf8')).toBe('{"a":1}')
    expect(readFileSync(join(dest, 'notes', 'x.md'), 'utf8')).toBe('x')
    expect(await git(work, 'branch', '--list', 'factory/20-2')).toBe('')

    const modified = await value(trees.create({ repo: work, branch: 'factory/21-1' }))
    writeFileSync(join(modified.path, 'a.txt'), 'changed\n')
    writeFileSync(join(modified.path, 'scratch.txt'), 's')
    expect(await value(archiving.remove({ ...input(work, 'factory/21-1', null), issue: 21 }))).toEqual({
      kept: 'it has uncommitted changes to tracked files (a.txt)',
      path: modified.path,
    })
    expect(existsSync(modified.path)).toBe(true)
    expect(existsSync(join(archiveDir, '21'))).toBe(false)
  })

  test('remove deletes build output beside a tracked Cargo.toml or package.json, kept or not, and leaves ignored files out of the archive', async () => {
    const work = await repo()
    const archiveDir = mkdtempSync(join(base, 'archive-'))
    writeFileSync(join(work, 'Cargo.toml'), '[package]\n')
    writeFileSync(join(work, '.gitignore'), 'target/\nnode_modules/\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'rust')
    await git(work, 'push', '-q', 'origin', 'master')
    const archiving = gitWorktrees({ archiveDir })
    const tree = await value(trees.create({ repo: work, branch: 'factory/22-1' }))
    mkdirSync(join(tree.path, 'target', 'debug'), { recursive: true })
    writeFileSync(join(tree.path, 'target', 'debug', 'big'), 'x')
    mkdirSync(join(tree.path, 'node_modules', 'p'), { recursive: true })
    writeFileSync(join(tree.path, 'a.txt'), 'changed\n')
    expect(await value(archiving.remove({ ...input(work, 'factory/22-1', null), issue: 22 }))).toMatchObject({
      kept: expect.stringContaining('tracked files'),
    })
    expect(existsSync(join(tree.path, 'target'))).toBe(false)
    expect(existsSync(join(tree.path, 'node_modules'))).toBe(false)

    await git(tree.path, 'checkout', '-q', '--', 'a.txt')
    mkdirSync(join(tree.path, 'target'))
    writeFileSync(join(tree.path, 'scratch.txt'), 's')
    expect(await value(archiving.remove({ ...input(work, 'factory/22-1', null), issue: 22 }))).toEqual({
      removed: true,
    })
    expect(existsSync(join(archiveDir, '22', '1', 'worktree', 'scratch.txt'))).toBe(true)
    expect(existsSync(join(archiveDir, '22', '1', 'worktree', 'target'))).toBe(false)
  })

  test('remove keeps a directory git no longer lists, and says so', async () => {
    const work = await repo()
    const tree = await value(trees.create({ repo: work, branch: 'factory/23-1' }))
    await git(work, 'worktree', 'remove', '--force', tree.path)
    mkdirSync(tree.path, { recursive: true })
    writeFileSync(join(tree.path, 'left.txt'), 'x')
    expect(await value(trees.remove(input(work, 'factory/23-1', tree.path)))).toEqual({
      kept: 'git no longer lists this worktree, and its directory is still there',
      path: tree.path,
    })
  })

  test('remove finds a worktree whose lead detached HEAD or renamed the branch, by the path it was made at', async () => {
    const work = await repo()
    const detached = await value(trees.create({ repo: work, branch: 'factory/6-1' }))
    await git(detached.path, 'checkout', '-q', '--detach')
    expect(await value(trees.remove(input(work, 'factory/6-1', detached.path)))).toEqual({ removed: true })
    expect(existsSync(detached.path)).toBe(false)

    const renamed = await value(trees.create({ repo: work, branch: 'factory/7-1' }))
    await git(renamed.path, 'branch', '-m', 'factory/7-1-once')
    expect(await value(trees.remove(input(work, 'factory/7-1', renamed.path)))).toEqual({ removed: true })
    expect(existsSync(renamed.path)).toBe(false)
  })

  test('remove keeps a detached worktree holding commits that are on no base', async () => {
    const work = await repo()
    const tree = await value(trees.create({ repo: work, branch: 'factory/8-1' }))
    await git(tree.path, 'checkout', '-q', '--detach')
    writeFileSync(join(tree.path, 'd.txt'), 'd')
    await git(tree.path, 'add', '.')
    await git(tree.path, 'commit', '-q', '-m', 'loose')
    expect(await value(trees.remove(input(work, 'factory/8-1', tree.path)))).toEqual({
      kept: 'its commits are not on origin/master',
      path: tree.path,
      unlanded: true,
    })
    expect(existsSync(tree.path)).toBe(true)
  })

  test('remove takes a squash-merged worktree once a shipped commit is on the base, though master moved on', async () => {
    const work = await repo()
    const tree = await value(trees.create({ repo: work, branch: 'factory/9-1' }))
    writeFileSync(join(tree.path, 'a.txt'), 'branch\n')
    await git(tree.path, 'commit', '-q', '-am', 'work')
    // squash: master gets the change as a new commit, then changes the same file again
    await git(work, 'checkout', '-q', 'master')
    writeFileSync(join(work, 'a.txt'), 'squashed\n')
    await git(work, 'commit', '-q', '-am', 'squash (#9)')
    const squash = await git(work, 'rev-parse', 'HEAD')
    writeFileSync(join(work, 'a.txt'), 'later\n')
    await git(work, 'commit', '-q', '-am', 'later')
    await git(work, 'push', '-q', 'origin', 'master')

    expect(await value(trees.remove(input(work, 'factory/9-1', tree.path)))).toEqual({
      kept: 'its commits are not on origin/master',
      path: tree.path,
      unlanded: true,
    })
    // the shipped commit alone does not vouch for the branch: its own commits have to be recorded too
    expect(await value(trees.remove(input(work, 'factory/9-1', tree.path, [squash])))).toMatchObject({ unlanded: true })
    const own = await git(tree.path, 'rev-parse', 'HEAD')
    // a merge of the base on top needs no record
    await git(tree.path, 'merge', '-q', '--no-edit', '-X', 'ours', 'origin/master')
    expect(await value(trees.remove(input(work, 'factory/9-1', tree.path, [squash, own])))).toEqual({ removed: true })
    expect(existsSync(tree.path)).toBe(false)
  })

  test('remove takes a worktree whose commits reached the base as patches, though a merge of the branch now conflicts', async () => {
    const work = await repo()
    const tree = await value(trees.create({ repo: work, branch: 'factory/24-1' }))
    writeFileSync(join(tree.path, 'a.txt'), 'one\n')
    await git(tree.path, 'commit', '-q', '-am', 'one')
    writeFileSync(join(tree.path, 'a.txt'), 'two\n')
    await git(tree.path, 'commit', '-q', '-am', 'two')
    // rebased onto a base that had moved, and the base moves again on the same line
    writeFileSync(join(work, 'other.txt'), 'o')
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'other')
    await git(work, 'cherry-pick', 'factory/24-1~1', 'factory/24-1')
    writeFileSync(join(work, 'a.txt'), 'later\n')
    await git(work, 'commit', '-q', '-am', 'later')
    await git(work, 'push', '-q', 'origin', 'master')
    expect(await value(trees.remove(input(work, 'factory/24-1', tree.path)))).toEqual({ removed: true })
    expect(existsSync(tree.path)).toBe(false)
  })

  test('remove keeps a branch whose patches are on the base but for one, and one that holds a merge commit', async () => {
    const work = await repo()
    const part = await value(trees.create({ repo: work, branch: 'factory/25-1' }))
    writeFileSync(join(part.path, 'a.txt'), 'one\n')
    await git(part.path, 'commit', '-q', '-am', 'one')
    const merging = await value(trees.create({ repo: work, branch: 'factory/26-1' }))
    writeFileSync(join(merging.path, 'm.txt'), 'm')
    await git(merging.path, 'add', '.')
    await git(merging.path, 'commit', '-q', '-m', 'm')

    await git(work, 'cherry-pick', 'factory/25-1', 'factory/26-1')
    writeFileSync(join(work, 'a.txt'), 'later\n')
    writeFileSync(join(work, 'm.txt'), 'later')
    await git(work, 'commit', '-q', '-am', 'later')
    await git(work, 'push', '-q', 'origin', 'master')
    writeFileSync(join(part.path, 'own.txt'), 'own')
    await git(part.path, 'add', '.')
    await git(part.path, 'commit', '-q', '-m', 'only here')
    // a merge whose resolution is in no patch
    await git(merging.path, 'fetch', '-q', 'origin')
    await git(merging.path, 'merge', '-q', '--no-ff', '-X', 'ours', '-m', 'merge', 'origin/master')

    for (const [branch, path] of [
      ['factory/25-1', part.path],
      ['factory/26-1', merging.path],
    ] as const) {
      expect(await value(trees.remove(input(work, branch, path)))).toEqual({
        kept: 'its commits are not on origin/master',
        path,
        unlanded: true,
      })
    }
  })

  test('remove takes a tree a removal left half done: tracked files gone, .gitignore among them, ignored output left', async () => {
    const work = await repo()
    writeFileSync(join(work, '.gitignore'), 'dist/\n')
    mkdirSync(join(work, 'sub'))
    writeFileSync(join(work, 'sub', 'b.txt'), 'b')
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'more')
    await git(work, 'push', '-q', 'origin', 'master')
    const archiveDir = mkdtempSync(join(base, 'archive-'))
    const archiving = gitWorktrees({ archiveDir })
    const tree = await value(trees.create({ repo: work, branch: 'factory/27-1' }))
    mkdirSync(join(tree.path, 'dist'))
    writeFileSync(join(tree.path, 'dist', 'out.js'), 'x')
    for (const gone of ['.gitignore', 'a.txt', 'sub']) rmSync(join(tree.path, gone), { recursive: true })
    expect(await value(archiving.remove({ ...input(work, 'factory/27-1', tree.path), issue: 27 }))).toEqual({
      removed: true,
    })
    expect(existsSync(tree.path)).toBe(false)
    expect(existsSync(join(archiveDir, '27'))).toBe(false)
  })

  test('remove never writes to the checkout around a locked tree that lost its .git file', async () => {
    const work = await repo()
    const tree = await value(trees.create({ repo: work, branch: 'factory/30-1' }))
    await git(work, 'worktree', 'lock', tree.path)
    rmSync(join(tree.path, '.git'))
    rmSync(join(work, 'a.txt'))
    await value(trees.remove(input(work, 'factory/30-1', tree.path)))
    expect(existsSync(join(work, 'a.txt'))).toBe(false)
  })

  test('remove keeps a tree with a staged deletion, or a deletion beside an edit', async () => {
    const work = await repo()
    writeFileSync(join(work, 'b.txt'), 'b\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'b')
    await git(work, 'push', '-q', 'origin', 'master')
    const staged = await value(trees.create({ repo: work, branch: 'factory/28-1' }))
    await git(staged.path, 'rm', '-q', 'a.txt')
    const mixed = await value(trees.create({ repo: work, branch: 'factory/29-1' }))
    rmSync(join(mixed.path, 'a.txt'))
    writeFileSync(join(mixed.path, 'b.txt'), 'edited\n')
    for (const [branch, path] of [
      ['factory/28-1', staged.path],
      ['factory/29-1', mixed.path],
    ] as const) {
      expect(await value(trees.remove(input(work, branch, path)))).toMatchObject({
        kept: expect.stringContaining('tracked files'),
      })
      expect(existsSync(join(path, 'a.txt'))).toBe(false)
    }
  })

  test('remove clears the build output with one listing, and nothing when that listing fails', async () => {
    const work = await repo()
    writeFileSync(join(work, 'package.json'), '{}')
    mkdirSync(join(work, 'kept', 'node_modules'), { recursive: true })
    writeFileSync(join(work, 'kept', 'package.json'), '{}')
    writeFileSync(join(work, 'kept', 'node_modules', 'tracked.js'), 'x')
    await git(work, 'add', '-f', '.')
    await git(work, 'commit', '-q', '-m', 'packages')
    await git(work, 'push', '-q', 'origin', 'master')
    const tree = await value(trees.create({ repo: work, branch: 'factory/40-1' }))
    mkdirSync(join(tree.path, 'node_modules'))
    writeFileSync(join(tree.path, 'node_modules', 'built.js'), 'x')
    writeFileSync(join(tree.path, 'a.txt'), 'edited\n')

    const deaf = join(base, 'git-that-lists-nothing')
    writeFileSync(deaf, `#!/bin/sh\ncase "$*" in *--literal-pathspecs*) exit 1;; esac\nexec git "$@"\n`, {
      mode: 0o755,
    })
    await value(gitWorktrees({ git: deaf }).remove(input(work, 'factory/40-1', tree.path)))
    expect(existsSync(join(tree.path, 'node_modules', 'built.js'))).toBe(true)

    await value(trees.remove(input(work, 'factory/40-1', tree.path)))
    expect(existsSync(join(tree.path, 'node_modules'))).toBe(false)
    expect(existsSync(join(tree.path, 'kept', 'node_modules', 'tracked.js'))).toBe(true)
  })

  test("a failed command's detail ends in its last stderr line, scrubbed and at most 300 characters", async () => {
    const fake = join(base, 'git-that-fails')
    writeFileSync(
      fake,
      `#!/bin/sh\necho "hint: first" >&2\necho "fatal: token=abcd1234efgh ${'no such host. '.repeat(40)}" >&2\necho >&2\nexit 128\n`,
      { mode: 0o755 },
    )
    const result = await gitWorktrees({ git: fake }).create({ repo: base, branch: 'factory/6-1' })
    if (result.ok) throw new Error('the fake git did not fail')
    const prefix = 'git fetch origin failed (exit 128): '
    expect(result.error.detail).toStartWith(`${prefix}fatal: token=[redacted] no such host.`)
    expect(result.error.detail).toHaveLength(prefix.length + 300)
  })

  test('remove keeps a branch whose probe times out', async () => {
    const work = await repo()
    const tree = await value(trees.create({ repo: work, branch: 'factory/41-1' }))
    writeFileSync(join(tree.path, 'c.txt'), 'c\n')
    await git(tree.path, 'add', '.')
    await git(tree.path, 'commit', '-q', '-m', 'unmerged')
    await git(work, 'worktree', 'remove', tree.path)
    const cut = gitWorktrees({
      run: (cmd, timeoutMs, options) =>
        (cmd.includes('for-each-ref') || cmd.includes('--verify')) && cmd.at(-1) === 'refs/heads/factory/41-1'
          ? Promise.resolve({ exitCode: EXIT_TIMEOUT, stdout: '' })
          : runProcess(cmd, timeoutMs, options),
    })

    expect(await value(cut.remove(input(work, 'factory/41-1', tree.path)))).toHaveProperty('kept')
    expect(await git(work, 'branch', '--list', 'factory/41-1')).toContain('factory/41-1')
  })

  test('remove keeps the commits of a detached HEAD whose rev-parse fails', async () => {
    const work = await repo()
    const tree = await value(trees.create({ repo: work, branch: 'factory/42-1' }))
    await git(tree.path, 'checkout', '-q', '--detach')
    writeFileSync(join(tree.path, 'c.txt'), 'c\n')
    await git(tree.path, 'add', '.')
    await git(tree.path, 'commit', '-q', '-m', 'on no branch')
    const deaf = gitWorktrees({
      run: (cmd, timeoutMs, options) =>
        cmd.includes('rev-parse') && cmd.at(-1) === 'HEAD'
          ? Promise.resolve({ exitCode: 128, stdout: '' })
          : runProcess(cmd, timeoutMs, options),
    })

    expect(await value(deaf.remove(input(work, 'factory/42-1', tree.path)))).toHaveProperty('kept')
    expect(existsSync(join(tree.path, 'c.txt'))).toBe(true)
  })

  test('remove settles a branch that is really gone', async () => {
    const work = await repo()
    expect(await value(trees.remove(input(work, 'factory/43-1', null)))).toEqual({ removed: true })
  })

  test('a branch somebody else made, with commits and no finished setup, is left as it is', async () => {
    const work = await repo()
    await git(work, 'checkout', '-q', '-b', 'factory/5-1')
    writeFileSync(join(work, 'c.txt'), 'c')
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'theirs')
    await git(work, 'checkout', '-q', 'master')
    const result = await trees.create({ repo: work, branch: 'factory/5-1' })
    expect(result.ok).toBe(false)
  })
})

describe('a helper that fails', () => {
  test('its stderr comes back with its stdout, and a program that cannot run answers 126 or 127', async () => {
    const failing = await runProcess(withStderr(['sh', '-c', 'echo "✗ could not trust /x" >&2; exit 1']), 5_000)
    expect(failing).toMatchObject({ exitCode: 1, stdout: '✗ could not trust /x\n' })
    const missing = await runProcess(withStderr([join(base, 'no-such-helper')]), 5_000)
    expect([126, 127]).toContain(missing.exitCode)
  })
})

describe('names and settings', () => {
  test('a terminal name is hc-valid and never an address; a tab id is stable', () => {
    expect(terminalName('lead-286-2')).toBe('lead-286-2')
    expect(terminalName('t7')).toMatch(/^f-[0-9a-f]{6}-t7$/)
    expect(terminalName('Lead 286/2 with a very long key that goes past thirty-two characters')).toMatch(
      /^[a-z][a-z0-9-]{0,31}$/,
    )
    expect(tabId('lead-286-2')).toBe(tabId('lead-286-2'))
    expect(tabId('lead-286-2')).not.toBe(tabId('lead-286-3'))
  })

  test('the defaults come from HOME; relative roots refuse the start', () => {
    const settings = loadLeadSettings({ HOME: '/home/x' })
    expect(settings).toMatchObject({
      repoRoots: ['/home/x/SourceRoot'],
      repoAllow: [],
      socket: '/home/x/.local/share/factory/hook.sock',
      spoolDir: '/home/x/.local/share/factory/spool',
    })
    expect(() => loadLeadSettings({ HOME: '/home/x', FACTORY_REPO_ROOTS: 'relative' })).toThrow(/absolute/)
    // the token and the port are the server's settings, handed in: the environment's own PORT and FACTORY_AGENT_TOKEN are not read
    expect(loadLeadSettings({ HOME: '/home/x', PORT: '1', FACTORY_AGENT_TOKEN: 'x'.repeat(16) })).toMatchObject({
      agentToken: undefined,
      apiUrl: undefined,
    })
    expect(loadLeadSettings({ HOME: '/home/x' }, { agentToken: 'agent-token-0123456789', port: 7793 })).toMatchObject({
      agentToken: 'agent-token-0123456789',
      apiUrl: 'http://127.0.0.1:7793',
    })
    expect(() => loadLeadSettings({ HOME: '/home/x', FACTORY_QUIESCE_AFTER_MS: 'soon' })).toThrow(
      /FACTORY_QUIESCE_AFTER_MS/,
    )
  })
})
