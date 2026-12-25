import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gitBranches } from '../../src/adapters/git/branches.ts'
import { EXIT_TIMEOUT, type Run, runProcess } from '../../src/adapters/process.ts'
import type { BranchClosure } from '../../src/domains/leads/ports.ts'

let base: string
beforeAll(() => {
  base = realpathSync(mkdtempSync('/tmp/factory-branches-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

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
  return { work, origin }
}

/** A pushed branch with one commit of its own (a file named after it), and the checkout back on master. */
async function branch(work: string, name: string, push = true) {
  await git(work, 'checkout', '-q', '-b', name, 'master')
  writeFileSync(join(work, `${name.replaceAll('/', '-')}.txt`), 'work\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-q', '-m', `work on ${name}`)
  if (push) await git(work, 'push', '-q', 'origin', name)
  await git(work, 'checkout', '-q', 'master')
}

/**
 * Squash-merges two commits of the branch into master (no one commit's patch is there) and pushes; the file is changed
 * afterwards, so the branch no longer merges clean.
 */
async function squash(work: string, name: string): Promise<string> {
  await git(work, 'checkout', '-q', name)
  writeFileSync(join(work, `${name.replaceAll('/', '-')}.txt`), 'more work\n')
  await git(work, 'commit', '-qam', `more on ${name}`)
  await git(work, 'push', '-q', 'origin', name)
  await git(work, 'checkout', '-q', 'master')
  await git(work, 'merge', '--squash', name)
  await git(work, 'commit', '-q', '-m', `squash ${name}`)
  const sha = await git(work, 'rev-parse', 'HEAD')
  writeFileSync(join(work, `${name.replaceAll('/', '-')}.txt`), 'changed later\n')
  await git(work, 'commit', '-qam', 'change it')
  await git(work, 'push', '-q', 'origin', 'master')
  return sha
}

const exists = async (dir: string, ref: string) => {
  try {
    await git(dir, 'rev-parse', '-q', '--verify', ref)
    return true
  } catch {
    return false
  }
}

const run: Run = (cmd, timeoutMs, options) =>
  cmd.includes('remote.origin.url')
    ? Promise.resolve({ exitCode: 0, stdout: 'https://github.com/o/r.git\n' })
    : runProcess(cmd, timeoutMs, options)

/** GitHub answering with one merged pull request whose head is `sha`. */
const merged = (sha: string) => ({
  token: 't',
  run,
  fetch: (async () =>
    new Response(JSON.stringify([{ merged_at: '2026-11-08T10:00:00Z', head: { sha } }]))) as unknown as typeof fetch,
})

const NO_PR = { token: null, apiUrl: 'https://api.example.test' }
const clean = (
  work: string,
  issue: number,
  closed: BranchClosure,
  shipped: string[] = [],
  options: Partial<Parameters<typeof gitBranches>[0]> = {},
) => {
  const result = gitBranches({ ...NO_PR, ...options }).clean({ repo: work, issue, closed, shipped })
  return result.then((r) => {
    if (!r.ok) throw new Error(r.error.detail)
    return r.value
  })
}

describe('lead branches', () => {
  test('a squash-merged branch is not merged by git; a shipped sha on origin/master settles it, local and remote', async () => {
    const { work, origin } = await repo()
    await branch(work, 'factory/10-1')
    const sha = await squash(work, 'factory/10-1')
    expect(await git(work, 'branch', '--merged', 'master')).not.toContain('factory/10-1')

    const unknown = await clean(work, 10, 'other')
    expect(unknown).toEqual({
      deleted: [],
      kept: [
        { branch: 'factory/10-1', why: 'its commits are not on origin/master and no merged PR or shipped commit' },
      ],
    })

    expect((await clean(work, 10, 'other', [sha])).deleted).toEqual([])
    const own = (await git(work, 'rev-list', 'factory/10-1', '^master')).split('\n')
    expect(await clean(work, 10, 'other', [sha, ...own])).toEqual({ deleted: ['factory/10-1'], kept: [] })
    expect(await exists(work, 'refs/heads/factory/10-1')).toBe(false)
    expect(await exists(work, 'refs/remotes/origin/factory/10-1')).toBe(false)
    expect(await exists(origin, 'refs/heads/factory/10-1')).toBe(false)
    expect(await clean(work, 10, 'other', [sha])).toEqual({ deleted: [], kept: [] })
  })

  test('a commit pushed after the ship and the merged pull request keeps the branch, local and remote', async () => {
    const { work, origin } = await repo()
    await branch(work, 'factory/16-1')
    const sha = await squash(work, 'factory/16-1')
    const head = await git(work, 'rev-parse', 'factory/16-1')
    const own = (await git(work, 'rev-list', 'factory/16-1', '^master')).split('\n')
    await git(work, 'checkout', '-q', 'factory/16-1')
    writeFileSync(join(work, 'after.txt'), 'after\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'after the merge')
    await git(work, 'push', '-q', 'origin', 'factory/16-1')
    await git(work, 'checkout', '-q', 'master')

    const result = await clean(work, 16, 'other', [sha, ...own], merged(head))
    expect(result.deleted).toEqual([])
    expect(await exists(work, 'refs/heads/factory/16-1')).toBe(true)
    expect(await exists(origin, 'refs/heads/factory/16-1')).toBe(true)
  })

  test('a shipped sha that is not on origin/master settles nothing', async () => {
    const { work } = await repo()
    await branch(work, 'factory/14-1')
    const result = await clean(work, 14, 'other', ['0'.repeat(40)])
    expect(result.deleted).toEqual([])
    expect(result.kept.map((k) => k.branch)).toEqual(['factory/14-1'])
  })

  test('a merged pull request settles the branch; no token, an open one, or an error keeps it', async () => {
    const { work, origin } = await repo()
    await branch(work, 'factory/11-1')
    await squash(work, 'factory/11-1')
    const sha = await git(work, 'rev-parse', 'factory/11-1')
    const mergedAt = { merged_at: '2026-11-08T10:00:00Z', head: { sha } }
    const asked: string[] = []
    const answer = (body: unknown, status = 200) =>
      (async (url: string | URL | Request) => {
        asked.push(String(url))
        return new Response(JSON.stringify(body), { status })
      }) as unknown as typeof fetch
    const options = (body: unknown, status?: number, token: string | null = 't') => ({
      token,
      run,
      fetch: answer(body, status),
    })

    expect((await clean(work, 11, 'other', [], options([{ merged_at: null, head: { sha } }]))).deleted).toEqual([])
    expect((await clean(work, 11, 'other', [], options([], 500))).deleted).toEqual([])
    expect((await clean(work, 11, 'other', [], options([mergedAt], 200, null))).deleted).toEqual([])
    expect(asked).toHaveLength(2)

    // a head git does not have says nothing about the tips
    const unseen = [{ ...mergedAt, head: { sha: '1'.repeat(40) } }]
    expect((await clean(work, 11, 'other', [], options(unseen))).deleted).toEqual([])

    const merged = await clean(work, 11, 'other', [], options([mergedAt]))
    expect(merged.deleted).toEqual(['factory/11-1'])
    expect(asked.at(-1)).toBe('https://api.example.test/repos/o/r/pulls?head=o%3Afactory%2F11-1&state=all')
    expect(await exists(origin, 'refs/heads/factory/11-1')).toBe(false)
  })

  test('a dropped or cancelled Issue loses its unmerged branch; a closed one that is done keeps it and says so', async () => {
    const { work, origin } = await repo()
    await branch(work, 'factory/12-1')
    await branch(work, 'factory/12-2', false)
    const kept = await clean(work, 12, 'other')
    expect(kept.deleted).toEqual([])
    expect(kept.kept.map((k) => k.branch)).toEqual(['factory/12-1', 'factory/12-2'])

    expect(await clean(work, 12, 'dropped')).toEqual({ deleted: ['factory/12-1', 'factory/12-2'], kept: [] })
    expect(await exists(work, 'refs/heads/factory/12-2')).toBe(false)
    expect(await exists(origin, 'refs/heads/factory/12-1')).toBe(false)
  })

  test('a branch whose commits are on origin/master, or whose merge changes nothing, goes', async () => {
    const { work } = await repo()
    await branch(work, 'factory/13-1')
    await git(work, 'merge', '--ff-only', 'factory/13-1')
    await git(work, 'push', '-q', 'origin', 'master')
    await branch(work, 'factory/13-2')
    await git(work, 'cherry-pick', '-x', 'factory/13-2')
    await git(work, 'push', '-q', 'origin', 'master')
    expect(await clean(work, 13, 'other')).toEqual({ deleted: ['factory/13-1', 'factory/13-2'], kept: [] })
  })

  test('only the Issue number asked for: factory/5-1 never matches factory/55-1', async () => {
    const { work, origin } = await repo()
    await branch(work, 'factory/5-1')
    await branch(work, 'factory/55-1')
    await branch(work, 'factory/6-1')
    expect(await clean(work, 5, 'dropped')).toEqual({ deleted: ['factory/5-1'], kept: [] })
    expect(await exists(work, 'refs/heads/factory/55-1')).toBe(true)
    expect(await exists(origin, 'refs/heads/factory/55-1')).toBe(true)
    expect(await exists(origin, 'refs/heads/factory/6-1')).toBe(true)
    expect(await clean(work, 55, 'cancelled')).toEqual({ deleted: ['factory/55-1'], kept: [] })
    expect(await exists(work, 'refs/heads/factory/6-1')).toBe(true)
  })

  test('a branch a worktree has checked out is kept, even when the Issue was dropped', async () => {
    const { work, origin } = await repo()
    await branch(work, 'factory/15-1')
    const tree = join(base, 'tree-15')
    await git(work, 'worktree', 'add', '-q', tree, 'factory/15-1')
    const result = await clean(work, 15, 'dropped')
    expect(result.deleted).toEqual([])
    expect(result.kept).toEqual([{ branch: 'factory/15-1', why: `checked out in the worktree ${tree}` }])
    expect(await exists(origin, 'refs/heads/factory/15-1')).toBe(true)
  })

  test('a failed "git worktree list" leaves both copies of a branch a worktree uses, even when dropped', async () => {
    const { work, origin } = await repo()
    await branch(work, 'factory/19-1')
    await git(work, 'worktree', 'add', '-q', join(base, 'tree-19'), 'factory/19-1')
    const unlisted: Run = (cmd, timeoutMs, options) =>
      cmd.includes('worktree') && cmd.includes('list')
        ? Promise.resolve({ exitCode: EXIT_TIMEOUT, stdout: '' })
        : runProcess(cmd, timeoutMs, options)

    expect(await clean(work, 19, 'dropped', [], { run: unlisted })).toEqual({
      deleted: [],
      kept: [{ branch: 'factory/19-1', why: 'git branch -D failed' }],
    })
    expect(await exists(origin, 'refs/heads/factory/19-1')).toBe(true)
    expect(await exists(work, 'refs/heads/factory/19-1')).toBe(true)
  })

  test('a worktree stopped in a rebase keeps both copies of its branch, even when dropped', async () => {
    const { work, origin } = await repo()
    await branch(work, 'factory/20-1')
    const tree = join(base, 'tree-20')
    await git(work, 'worktree', 'add', '-q', tree, 'factory/20-1')
    await expect(git(tree, 'rebase', '-q', '--force-rebase', '--exec', 'false', 'HEAD~1')).rejects.toThrow()
    expect(await git(tree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD')

    expect(await clean(work, 20, 'dropped')).toEqual({
      deleted: [],
      kept: [{ branch: 'factory/20-1', why: 'git branch -D failed' }],
    })
    expect(await exists(origin, 'refs/heads/factory/20-1')).toBe(true)
    expect(await exists(work, 'refs/heads/factory/20-1')).toBe(true)
  })

  test('a probe for the ref that times out keeps the branch', async () => {
    const { work } = await repo()
    await branch(work, 'factory/17-1', false)
    const cut: Run = (cmd, timeoutMs, options) =>
      (cmd.includes('for-each-ref') || cmd.includes('--verify')) && cmd.at(-1) === 'refs/heads/factory/17-1'
        ? Promise.resolve({ exitCode: EXIT_TIMEOUT, stdout: '' })
        : runProcess(cmd, timeoutMs, options)

    expect((await clean(work, 17, 'other', [], { run: cut })).deleted).toEqual([])
    expect(await exists(work, 'refs/heads/factory/17-1')).toBe(true)
  })

  test("a commit another clone pushed, unseen because the fetch failed, keeps origin's branch", async () => {
    const { work, origin } = await repo()
    await branch(work, 'factory/18-1')
    await git(work, 'merge', '-q', '--ff-only', 'factory/18-1')
    await git(work, 'push', '-q', 'origin', 'master')
    const other = join(work, '..', 'other')
    await git(base, 'clone', '-q', '-b', 'factory/18-1', origin, other)
    writeFileSync(join(other, 'theirs.txt'), 'theirs\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '-q', '-m', 'theirs')
    await git(other, 'push', '-q', 'origin', 'factory/18-1')
    const theirs = await git(other, 'rev-parse', 'HEAD')
    const ours = await git(work, 'rev-parse', 'refs/heads/factory/18-1')
    const offline: Run = (cmd, timeoutMs, options) =>
      cmd.includes('fetch') ? Promise.resolve({ exitCode: 128, stdout: '' }) : runProcess(cmd, timeoutMs, options)

    const result = await clean(work, 18, 'other', [], { run: offline })
    expect(result.deleted).toEqual([])
    expect(result.kept.map((k) => k.branch)).toEqual(['factory/18-1'])
    expect(await git(origin, 'rev-parse', 'refs/heads/factory/18-1')).toBe(theirs)
    expect(await git(work, 'rev-parse', 'refs/heads/factory/18-1')).toBe(ours)
  })

  test('a repo that is no repo is an error, not a throw', async () => {
    const result = await gitBranches(NO_PR).clean({
      repo: join(base, 'nowhere'),
      issue: 1,
      closed: 'dropped',
      shipped: [],
    })
    expect(result.ok).toBe(false)
  })
})
