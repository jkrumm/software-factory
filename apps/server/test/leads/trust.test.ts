import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  lstatSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCode } from '../../src/adapters/programs/claude-code.ts'
import type { ReadConfig } from '../../src/adapters/programs/claude-code-trust.ts'

// The folder-trust step, on a home of its own: every path below is a temporary one.

const root = realpathSync(mkdtempSync(join(tmpdir(), 'trust-')))
let home: string
let cwd: string
let repo: string
let accountsFile: string
let n = 0

const mine = () => join(home, '.claude.json')
const other = () => join(home, 'two', '.claude.json')
const parsed = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const trusted = { hasTrustDialogAccepted: true }

// A write a session makes after ours. Some hosts stamp ctime on a coarse tick, so a write in the same tick as the last one
// leaves ctime as it was, which the trust step reads as "unchanged". Write until the tick has moved on, so the change shows on every host.
const changeAfter = async (path: string, text: string): Promise<void> => {
  const before = statSync(path, { bigint: true }).ctimeNs
  while (statSync(path, { bigint: true }).ctimeNs === before) {
    writeFileSync(path, text)
    await new Promise((done) => setTimeout(done, 1))
  }
}

const prepare = (options: { account?: string; timeoutMs?: number; readConfig?: ReadConfig; folder?: string } = {}) =>
  claudeCode({ accountsFile, home, ...(options.readConfig ? { readConfig: options.readConfig } : {}) }).prepare({
    cwd: options.folder ?? cwd,
    account: options.account ?? 'default',
    timeoutMs: options.timeoutMs ?? 5_000,
  })

beforeEach(() => {
  home = join(root, String(++n))
  repo = join(home, 'repo')
  cwd = join(repo, '.claude', 'worktrees', 'new')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(join(home, 'two'))
  accountsFile = join(home, 'accounts.json')
  writeFileSync(
    accountsFile,
    JSON.stringify({ accounts: { default: { dir: null }, two: { dir: '~/two' }, never: { dir: '~/never' } } }),
  )
  writeFileSync(mine(), '{}')
  writeFileSync(other(), '{}')
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('the folder-trust entry', () => {
  test('a new folder is trusted in every account that has a file, which keeps its mode', async () => {
    chmodSync(mine(), 0o600)
    expect((await prepare()).ok).toBe(true)
    expect(parsed(mine()).projects[cwd]).toEqual(trusted)
    expect(parsed(other()).projects[cwd]).toEqual(trusted)
    expect(statSync(mine()).mode & 0o777).toBe(0o600)
    expect(existsSync(join(home, 'never'))).toBe(false)
    expect(readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  test('a linked config file stays a link, and its target gets the entry', async () => {
    const target = join(home, 'elsewhere.json')
    writeFileSync(target, '{}')
    rmSync(mine())
    symlinkSync(target, mine())
    expect((await prepare()).ok).toBe(true)
    expect(lstatSync(mine()).isSymbolicLink()).toBe(true)
    expect(parsed(target).projects[cwd]).toEqual(trusted)
  })

  test('a trusted folder writes nothing, dead entries or not', async () => {
    const text = JSON.stringify({ projects: { [cwd]: trusted, [join(repo, '.claude', 'worktrees', 'gone')]: {} } })
    writeFileSync(mine(), text)
    const before = statSync(mine()).ino
    expect((await prepare()).ok).toBe(true)
    expect(readFileSync(mine(), 'utf8')).toBe(text)
    expect(statSync(mine()).ino).toBe(before)
  })

  test('dead worktree entries go; every other entry and key stays as it was', async () => {
    const live = join(repo, '.claude', 'worktrees', 'live')
    mkdirSync(join(live, 'sub'), { recursive: true })
    const keep = {
      [live]: { allowedTools: ['a'] },
      [join(live, 'sub')]: {},
      [join(home, 'no-such-folder')]: { history: [1] },
      // not a clear "no such file": the worktrees folder cannot be listed
      [join(home, 'file', '.claude', 'worktrees', 'x')]: {},
    }
    mkdirSync(join(home, 'file', '.claude'), { recursive: true })
    writeFileSync(join(home, 'file', '.claude', 'worktrees'), '')
    const dead = {
      [join(repo, '.claude', 'worktrees', 'gone')]: {},
      [join(live, 'no-sub')]: {},
      [join(home, 'removed-repo', '.claude', 'worktrees', 'x')]: {},
    }
    const rest = { numStartups: 7, oauthAccount: { id: 'x' } }
    writeFileSync(mine(), JSON.stringify({ ...rest, projects: { ...keep, ...dead } }))
    expect((await prepare()).ok).toBe(true)
    expect(parsed(mine())).toEqual({ ...rest, projects: { ...keep, [cwd]: trusted } })
  })

  test('a file that changed in between is read again, and the change stays', async () => {
    let reads = 0
    const readConfig: ReadConfig = async (path) => {
      const text = readFileSync(path, 'utf8')
      if (path === mine() && reads++ === 0) await changeAfter(path, JSON.stringify({ added: 'by a session' }))
      return text
    }
    expect((await prepare({ readConfig })).ok).toBe(true)
    // the read before the rename is one more than before: it is the read that sees a change ctime does not show
    expect(reads).toBe(3)
    expect(parsed(mine())).toEqual({ added: 'by a session', projects: { [cwd]: trusted } })
  })

  test('a change that leaves ctime as it was is seen in the content and the step reads again', async () => {
    // on a coarse-tick host the session's write lands in the same tick as the step's stat: the file's ctime does not move,
    // so only the content read before the rename shows it. The disk is left alone here, so the stub reports the write.
    const session = JSON.stringify({ added: 'by a session' })
    let reads = 0
    const readConfig: ReadConfig = async (path) => {
      const text = readFileSync(path, 'utf8')
      if (path !== mine()) return text
      reads += 1
      return reads === 1 ? text : session
    }
    expect((await prepare({ readConfig })).ok).toBe(true)
    expect(reads).toBe(4)
    expect(parsed(mine())).toEqual({ added: 'by a session', projects: { [cwd]: trusted } })
  })

  test('a file that changes under every read fails the start after three more', async () => {
    let reads = 0
    const readConfig: ReadConfig = async (path) => {
      const text = readFileSync(path, 'utf8')
      if (path === mine()) await changeAfter(path, JSON.stringify({ reads: ++reads }))
      return text
    }
    const prepared = await prepare({ readConfig })
    expect(!prepared.ok && prepared.error.kind).toBe('gone')
    expect(!prepared.ok && prepared.error.detail).toStartWith('trust entry for account default failed at rename:')
    expect(reads).toBe(4)
    expect(parsed(mine())).toEqual({ reads: 4 })
  })

  test("another account's failure does not fail the start; the lead's own does, and may be retried", async () => {
    writeFileSync(other(), 'not json')
    expect((await prepare()).ok).toBe(true)
    expect(parsed(mine()).projects[cwd]).toEqual(trusted)
    const prepared = await prepare({ account: 'two' })
    expect(!prepared.ok && prepared.error.kind).toBe('gone')
    expect(!prepared.ok && prepared.error.detail).toStartWith('trust entry for account two failed at read:')
  })

  test('a read that never ends fails at the limit with its step named', async () => {
    const readConfig: ReadConfig = (path) =>
      path === mine() ? new Promise(() => {}) : Promise.resolve(readFileSync(path, 'utf8'))
    const prepared = await prepare({ readConfig, timeoutMs: 1_000 })
    expect(!prepared.ok && prepared.error.detail).toBe(
      'trust entry for account default failed at read: did not finish in 1 s',
    )
    // the next start is not held up by the one that was given up on
    expect((await prepare()).ok).toBe(true)
  })

  test('two starts at once keep both entries', async () => {
    const second = join(repo, '.claude', 'worktrees', 'second')
    mkdirSync(second)
    const both = await Promise.all([prepare(), prepare({ folder: second })])
    expect(both.every((r) => r.ok)).toBe(true)
    expect(Object.keys(parsed(mine()).projects).sort()).toEqual([cwd, second])
  })
})
