import { chmod, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, test } from 'bun:test'
import { type GitRepo, startGitRepo } from '@software-factory/tests/git-repo'
import { deployedHolds, GitCommits, readMainCheckout, syncCheckout } from '../../src/adapters/quality/git.ts'
import { AgwReview } from '../../src/adapters/quality/review.ts'
import type { CommitRead } from '../../src/domains/quality/evidence.ts'
import type { Result } from '../../src/kernel/result.ts'

const repos: GitRepo[] = []
afterEach(async () => {
  for (const repo of repos.splice(0)) await repo.stop()
})
const fresh = async () => {
  const repo = await startGitRepo()
  repos.push(repo)
  return repo
}

const read = (
  repo: GitRepo,
  reported: string[],
  extra: { branch?: string; cut?: string; since?: string; base?: string } = {},
) =>
  new GitCommits().read({
    ...(extra.base ? { base: extra.base } : {}),
    repo: repo.path,
    branch: extra.branch ?? null,
    cut: extra.cut ?? null,
    since: extra.since ?? null,
    reported,
  })

const landed = (repo: GitRepo, branches: { branch: string; cut: string }[], base?: string) =>
  new GitCommits().landed({ repo: repo.path, branches, ...(base ? { base } : {}) })

/** A branch cut from master's tip with one commit of `file`; master stays checked out. Returns the cut and the commit. */
async function branchWith(repo: GitRepo, branch: string, file: string): Promise<{ cut: string; sha: string }> {
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', branch)
  await Bun.write(`${repo.path}/${file}`, `${file}\n`)
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', `wip ${file}`)
  const sha = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', 'master')
  return { cut, sha }
}

/** Squash-merges `branch` into master and pushes it, as a pull request merged with `--squash` does; returns the squash. */
async function squash(repo: GitRepo, branch: string): Promise<string> {
  await repo.git('merge', '-q', '--squash', branch)
  await repo.git('commit', '-q', '-m', `feat: ${branch}`)
  await repo.git('push', '-q', 'origin', 'master')
  return repo.git('rev-parse', 'HEAD')
}

function value<T = CommitRead>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

test('a commit on origin’s default branch is evidence: where it landed, what it touched, the range to review', async () => {
  const repo = await fresh()
  const sha = await repo.commit('src/a.ts', 'export const a = 1\n', 'feat: a')
  const got = value(await read(repo, [sha]))
  const tip = await repo.git('rev-parse', 'origin/master')
  expect(got).toMatchObject({ landedAt: tip, commits: [sha], paths: ['src/a.ts'] })
  expect(got.mergedAt).toBeInstanceOf(Date)
  expect(got.reviewRanges).toEqual([{ base: await repo.git('rev-parse', `${sha}^`), head: sha }])
})

test('mergedSha is the commit that holds the named ones, not the tip a later commit of someone else moved', async () => {
  const repo = await fresh()
  const sha = await repo.commit('src/a.ts', 'export const a = 1\n', 'feat: a')
  const other = await repo.other()
  const later = await other.commit('theirs.ts', 'x\n', 'feat: theirs')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  const got = value(await read(repo, [sha]))
  expect(got.landedAt).toBe(later)
  expect(got.mergedSha).toBe(sha)
})

test('mergedSha of a commit a merge commit brought in is the merge commit', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'side')
  const side = await repo.commit('side.ts', 's\n', 'feat: side')
  await repo.git('checkout', '-q', 'master')
  await repo.git('merge', '-q', '--no-ff', '-m', 'Merge side', 'side')
  const merge = await repo.git('rev-parse', 'HEAD')
  await repo.git('push', '-q', 'origin', 'master')
  await (await repo.other()).commit('theirs.ts', 'x\n')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  const got = value(await read(repo, [side], { cut }))
  expect(got.mergedSha).toBe(merge)
  expect(got.landedAt).not.toBe(merge)
})

test('mergedSha of a rebased run is its newest commit', async () => {
  const repo = await fresh()
  const one = await repo.commit('a.ts', '1\n')
  const two = await repo.commit('b.ts', '2\n')
  await (await repo.other()).commit('theirs.ts', 'x\n')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  expect(value(await read(repo, [one, two])).mergedSha).toBe(two)
  expect(value(await read(repo, [one])).mergedSha).toBe(one)
})

test('landedRange of a squashed branch is the one commit it added to the base, not the branch’s commits', async () => {
  const repo = await fresh()
  const { cut } = await branchWith(repo, 'factory/1-1', 'src/a.ts')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.commit('src/b.ts', 'b\n', 'wip b')
  await repo.git('checkout', '-q', 'master')
  const before = await repo.commit('theirs.ts', 'x\n', 'feat: theirs')
  const squashed = await squash(repo, 'factory/1-1')
  const got = value(await read(repo, [squashed], { branch: 'factory/1-1', cut }))
  expect(got.landedRange).toEqual({ base: before, head: squashed })
  expect(await repo.git('rev-list', `${before}..${squashed}`)).toBe(squashed)
  expect(await repo.git('branch', '--contains', squashed, '--format=%(refname:short)')).toContain('master')
})

test('landedRange of a push without a pull request is every commit pushed, down to what was there before', async () => {
  const repo = await fresh()
  const before = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/1-1')
  await repo.commit('src/a.ts', 'a\n', 'feat: a')
  const two = await repo.commit('src/b.ts', 'b\n', 'feat: b')
  await repo.git('push', '-q', 'origin', 'factory/1-1:master')
  const got = value(await read(repo, [two], { branch: 'factory/1-1', cut: before }))
  expect(got.landedRange).toEqual({ base: before, head: two })
})

test('landedRange of a rebase merge is every copied commit, and none of what the branch took in before', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/1-1')
  await repo.git('checkout', '-q', 'master')
  const theirs = await repo.commit('theirs.ts', 'x\n', 'feat: theirs')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('merge', '-q', '--ff-only', 'master')
  const one = await repo.commit('src/a.ts', 'a\n', 'feat: a')
  const two = await repo.commit('src/b.ts', 'b\n', 'feat: b')
  await repo.git('checkout', '-q', 'master')
  await repo.git('cherry-pick', '-n', one)
  await repo.git('commit', '-q', '-m', 'feat: a (#1)')
  await repo.git('cherry-pick', '-n', two)
  await repo.git('commit', '-q', '-m', 'feat: b (#1)')
  await repo.git('push', '-q', 'origin', 'master')
  const head = await repo.git('rev-parse', 'HEAD')
  const got = value(await read(repo, [head], { branch: 'factory/1-1', cut }))
  expect(got.landedRange).toEqual({ base: theirs, head })
})

test('landedRange of a rebase merge reaches past a copy with no lines to compare (an empty file)', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/1-1')
  const one = await repo.commit('src/a.ts', 'a\n', 'feat: a')
  const empty = await repo.commit('src/marker', '', 'feat: marker')
  const three = await repo.commit('src/c.ts', 'c\n', 'feat: c')
  await repo.git('checkout', '-q', 'master')
  for (const sha of [one, empty, three]) {
    await repo.git('cherry-pick', '-n', sha)
    await repo.git('commit', '-q', '-m', `copy of ${sha}`)
  }
  await repo.git('push', '-q', 'origin', 'master')
  const head = await repo.git('rev-parse', 'HEAD')
  const got = value(await read(repo, [head], { branch: 'factory/1-1', cut }))
  expect(got.landedRange).toEqual({ base: cut, head })
})

test('landedRange of a push that merged the default branch in starts where the base was, without others’ commits', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/1-1')
  await repo.commit('src/a.ts', 'a\n', 'feat: a')
  await repo.git('checkout', '-q', 'master')
  const theirs = await repo.commit('theirs.ts', 'x\n', 'feat: theirs')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('merge', '-q', '--no-edit', 'master')
  const merge = await repo.git('rev-parse', 'HEAD')
  await repo.git('push', '-q', 'origin', 'factory/1-1:master')
  const got = value(await read(repo, [merge], { branch: 'factory/1-1', cut }))
  expect(got.landedRange).toEqual({ base: theirs, head: merge })
})

test('landedRange of a push that merged an older side branch in keeps the walk on the base’s own line', async () => {
  const repo = await fresh()
  const { cut: old } = await branchWith(repo, 'side', 'side.ts')
  const cut = await repo.commit('theirs.ts', 'x\n', 'feat: theirs')
  await repo.git('checkout', '-q', '-b', 'factory/1-1')
  await repo.commit('src/a.ts', 'a\n', 'feat: a')
  await repo.git('merge', '-q', '--no-edit', 'side')
  const merge = await repo.git('rev-parse', 'HEAD')
  await repo.git('push', '-q', 'origin', 'factory/1-1:master')
  const got = value(await read(repo, [merge], { branch: 'factory/1-1', cut }))
  expect(old).not.toBe(cut)
  expect(got.landedRange).toEqual({ base: cut, head: merge })
})

test('landedRange of a merge commit that brought the branch in starts at the base’s side of it', async () => {
  const repo = await fresh()
  const { cut } = await branchWith(repo, 'factory/1-1', 'src/a.ts')
  const theirs = await repo.commit('theirs.ts', 'x\n', 'feat: theirs')
  await repo.git('merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'factory/1-1')
  const merge = await repo.git('rev-parse', 'HEAD')
  await repo.git('push', '-q', 'origin', 'master')
  const got = value(await read(repo, [merge], { branch: 'factory/1-1', cut }))
  expect(got.landedRange).toEqual({ base: theirs, head: merge })
})

test('two neighbouring commits are one range; a commit by someone else between them splits it', async () => {
  const repo = await fresh()
  const one = await repo.commit('a.ts', '1\n')
  const two = await repo.commit('b.ts', '2\n')
  const together = value(await read(repo, [one, two]))
  expect(together.reviewRanges).toEqual([{ base: await repo.git('rev-parse', `${one}^`), head: two }])

  const other = await repo.other()
  await other.commit('theirs.ts', 'x\n')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  const three = await repo.commit('c.ts', '3\n')
  const split = value(await read(repo, [one, two, three]))
  expect(split.reviewRanges).toHaveLength(2)
  expect(split.reviewRanges[1]?.head).toBe(three)
})

test('a commit that is not on the default branch is refused: merge it first', async () => {
  const repo = await fresh()
  await repo.git('checkout', '-q', '-b', 'feature')
  await Bun.write(`${repo.path}/f.ts`, 'f\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'feat: f')
  const sha = await repo.git('rev-parse', 'HEAD')
  const got = await read(repo, [sha])
  expect(got).toEqual({
    ok: false,
    error: { kind: 'refused', detail: expect.stringContaining('is not on origin/master: merge it first') },
  })
})

test('a commit made before the Issue was filed is refused where no cut says what is older', async () => {
  const repo = await fresh()
  const sha = await repo.commit('old.ts', 'x\n')
  const input = { repo: repo.path, branch: null, cut: null, since: null, reported: [sha] }
  expect((await new GitCommits().read({ ...input, notBefore: new Date(Date.now() - 60_000) })).ok).toBe(true)
  expect(await new GitCommits().read({ ...input, notBefore: new Date(Date.now() + 60_000) })).toEqual({
    ok: false,
    error: { kind: 'refused', detail: expect.stringContaining('is older than this Issue') },
  })
})

test('a commit git does not know is refused: push it first', async () => {
  const repo = await fresh()
  const got = await read(repo, ['deadbeef'])
  expect(got).toEqual({
    ok: false,
    error: {
      kind: 'refused',
      detail: `commit deadbeef is not in ${repo.path}: push it first (one that landed in another repo ships with --repo <name>)`,
    },
  })
})

test('a commit merged elsewhere is found after a fetch (a pull request merged on GitHub)', async () => {
  const repo = await fresh()
  const other = await repo.other()
  const sha = await other.commit('remote.ts', 'r\n', 'feat: remote')
  expect(value(await read(repo, [sha])).commits).toEqual([sha])
})

test('a commit from before the Issue’s cut proves nothing about it', async () => {
  const repo = await fresh()
  const old = await repo.commit('old.ts', 'o\n')
  const cut = await repo.commit('cut.ts', 'c\n')
  const got = await read(repo, [old], { cut })
  expect(got).toEqual({
    ok: false,
    error: { kind: 'refused', detail: expect.stringContaining('is older than this Issue') },
  })
})

test('the cut is the Issue’s: what an earlier attempt landed before this attempt was cut still counts', async () => {
  const repo = await fresh()
  const first = await repo.git('rev-parse', 'HEAD')
  const earlier = await repo.commit('earlier.ts', 'e\n', 'feat: earlier attempt')
  const second = await repo.commit('other.ts', 'o\n', 'feat: someone else')
  expect(value(await read(repo, [earlier], { cut: second, since: first })).commits).toEqual([earlier])
  const older = await read(repo, [first], { cut: second, since: first })
  expect(older).toEqual({
    ok: false,
    error: { kind: 'refused', detail: expect.stringContaining('is older than this Issue') },
  })
})

test('landed: a branch merged with a merge commit is that merge; one fast-forwarded is its tip', async () => {
  const repo = await fresh()
  const { cut, sha } = await branchWith(repo, 'factory/1-1', 'm.ts')
  await repo.git('merge', '-q', '--no-ff', '-m', 'Merge', 'factory/1-1')
  await repo.git('push', '-q', 'origin', 'master')
  const merge = await repo.git('rev-parse', 'HEAD')
  expect(value(await landed(repo, [{ branch: 'factory/1-1', cut }]))).toEqual({
    commits: [merge],
    held: true,
    base: 'origin/master',
  })
  expect(value(await read(repo, [merge], { branch: 'factory/1-1', cut })).commits).toEqual([merge, sha])

  const next = await branchWith(repo, 'factory/2-1', 'f.ts')
  await repo.git('merge', '-q', '--ff-only', 'factory/2-1')
  await repo.git('push', '-q', 'origin', 'master')
  expect(value(await landed(repo, [{ branch: 'factory/2-1', cut: next.cut }])).commits).toEqual([next.sha])
})

test('landed: a branch rebased, then merging the moved default branch in, and squashed is the squash', async () => {
  const repo = await fresh()
  const { cut } = await branchWith(repo, 'factory/1-1', 'mine.ts')
  const other = await repo.other()
  await other.commit('x.ts', 'x\n', 'feat: x')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('rebase', '-q', 'master')
  await other.commit('y.ts', 'y\n', 'feat: y')
  await repo.git('checkout', '-q', 'master')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('merge', '-q', '--no-edit', 'master')
  await repo.git('checkout', '-q', 'master')
  const squashed = await squash(repo, 'factory/1-1')
  expect(value(await landed(repo, [{ branch: 'factory/1-1', cut }])).commits).toEqual([squashed])
})

test('read: a branch rebased, then merging the moved default branch in, owns only its own commits', async () => {
  const repo = await fresh()
  const { cut, sha } = await branchWith(repo, 'factory/1-1', 'mine.ts')
  const other = await repo.other()
  await other.commit('x.ts', 'x\n', 'feat: x')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('rebase', '-q', 'master')
  const rebased = await repo.git('rev-parse', 'HEAD')
  await other.commit('y.ts', 'y\n', 'feat: y')
  await repo.git('checkout', '-q', 'master')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('merge', '-q', '--no-edit', 'master')
  await repo.git('checkout', '-q', 'master')
  const squashed = await squash(repo, 'factory/1-1')
  const got = value(await read(repo, [squashed], { branch: 'factory/1-1', cut }))
  expect(got.commits).toEqual([squashed])
  expect(got.branchCommits).toEqual([rebased])
  expect(got.paths).toEqual(['mine.ts'])
  expect(sha).not.toBe(rebased)
})

test('read: a rebased branch fast-forwarded to the default branch it landed on owns only its own commits', async () => {
  const repo = await fresh()
  const { cut } = await branchWith(repo, 'factory/1-1', 'mine.ts')
  const other = await repo.other()
  await other.commit('x.ts', 'x\n', 'feat: x')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('rebase', '-q', 'master')
  const rebased = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', 'master')
  await repo.git('merge', '-q', '--no-ff', '-m', 'Merge', 'factory/1-1')
  const merge = await repo.git('rev-parse', 'HEAD')
  await repo.git('push', '-q', 'origin', 'master')
  await (await repo.other()).commit('y.ts', 'y\n', 'feat: y')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('merge', '-q', '--ff-only', 'master')
  await repo.git('checkout', '-q', 'master')
  const got = value(await read(repo, [merge], { branch: 'factory/1-1', cut }))
  expect(got.commits).toEqual([merge, rebased])
})

test('landed: a squashed branch is the squash commit, found by content past later commits of others', async () => {
  const repo = await fresh()
  const { cut } = await branchWith(repo, 'factory/1-1', 's.ts')
  const squashed = await squash(repo, 'factory/1-1')
  await (await repo.other()).commit('theirs.ts', 'x\n')
  const found = value(await landed(repo, [{ branch: 'factory/1-1', cut }]))
  expect(found.commits).toEqual([squashed])
  // what was found is what the gate then accepts
  expect(value(await read(repo, found.commits, { branch: 'factory/1-1', cut })).commits).toContain(squashed)
})

test('landed: a branch rebased onto a master that changed the same file is found by patch, at its newest commit', async () => {
  const repo = await fresh()
  await repo.commit('shared.ts', 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n', 'feat: shared')
  await repo.git('push', '-q', 'origin', 'master')
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/1-1')
  await Bun.write(`${repo.path}/shared.ts`, 'a\nB\nc\nd\ne\nf\ng\nh\ni\nj\n')
  await repo.git('commit', '-q', '-am', 'mine one')
  await Bun.write(`${repo.path}/shared.ts`, 'a\nB\nc\nd\ne\nf\ng\nh\ni\nJ\n')
  await repo.git('commit', '-q', '-am', 'mine two')
  await repo.git('checkout', '-q', 'master')
  const other = await repo.other()
  await other.commit('shared.ts', 'a\nb\nc\nd\nE\nf\ng\nh\ni\nj\n', 'theirs')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  // the rebase merge: copies of the branch's commits on master; the branch itself stays as it was
  await repo.git('checkout', '-q', '-b', 'copy', 'factory/1-1')
  await repo.git('rebase', '-q', 'master')
  const newest = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', 'master')
  await repo.git('merge', '-q', '--ff-only', 'copy')
  await repo.git('push', '-q', 'origin', 'master')
  const found = value(await landed(repo, [{ branch: 'factory/1-1', cut }]))
  expect(found.commits).toEqual([newest])
  expect(value(await read(repo, found.commits, { branch: 'factory/1-1', cut })).commits).toContain(newest)
})

test('landed: a branch that merged the default branch in and was squashed is the squash, never the merged-in commits', async () => {
  const repo = await fresh()
  const { cut } = await branchWith(repo, 'factory/1-1', 'mine.ts')
  await (await repo.other()).commit('theirs.ts', 'x\n', 'feat: theirs')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('merge', '-q', '--no-edit', 'master')
  await repo.git('checkout', '-q', 'master')
  const squashed = await squash(repo, 'factory/1-1')
  expect(value(await landed(repo, [{ branch: 'factory/1-1', cut }])).commits).toEqual([squashed])
})

test('landed: the default branch fast-forwarded into the branch is not the lead’s; its own commit squashed is the squash', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('branch', '-q', 'factory/1-1')
  await (await repo.other()).commit('theirs.ts', 'x\n', 'feat: theirs')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('merge', '-q', '--ff-only', 'master')
  const branches = [{ branch: 'factory/1-1', cut }]
  // Only someone else's work so far: nothing of the lead's, so nothing is held and nothing landed.
  expect(value(await landed(repo, branches))).toEqual({ commits: [], held: false, base: 'origin/master' })
  await Bun.write(`${repo.path}/mine.ts`, 'm\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'wip mine')
  await repo.git('checkout', '-q', 'master')
  const squashed = await squash(repo, 'factory/1-1')
  expect(value(await landed(repo, branches)).commits).toEqual([squashed])
})

test('read: a branch fetched forward into the default branch (git says fast-forward in lower case) owns its own commit alone', async () => {
  const repo = await fresh()
  const { cut, sha } = await branchWith(repo, 'factory/1-1', 'mine.ts')
  await repo.git('merge', '-q', '--no-ff', '-m', 'Merge', 'factory/1-1')
  await repo.git('push', '-q', 'origin', 'master')
  await (await repo.other()).commit('theirs.ts', 'x\n', 'feat: theirs')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('fetch', '-q', '.', 'origin/master:factory/1-1')
  expect(value(await read(repo, [sha], { branch: 'factory/1-1', cut })).commits).toEqual([sha])
})

test('read: a branch only fast-forwarded to a newer default branch before its commit owns that commit alone', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('branch', 'factory/1-1')
  const other = await repo.other()
  await other.commit('theirs.ts', 'x\n', 'feat: theirs')
  const newer = await other.commit('theirs2.ts', 'x\n', 'feat: theirs too')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('merge', '-q', '--ff-only', 'master')
  const own = await repo.commit('src/a.ts', 'a\n', 'feat: a')
  await repo.git('push', '-q', 'origin', 'factory/1-1:master')
  const got = value(await read(repo, [own], { branch: 'factory/1-1', cut }))
  expect(got.commits).toEqual([own])
  expect(got.paths).toEqual(['src/a.ts'])
  expect(got.reviewRanges).toEqual([{ base: newer, head: own }])
  expect(got.landedRange).toEqual({ base: newer, head: own })
  // agw's ledger holds the one review of the landed commit, and the ship asks for no other range
  const review = new AgwReview({
    bin: 'agw',
    run: async (cmd) => {
      const covered = cmd.includes(`${newer}..${own}`)
      const answer =
        cmd[2] === 'route' ? { tier: 'standard' } : { covered, commits: [], uncovered: covered ? [] : [own] }
      return { exitCode: 0, stdout: JSON.stringify(answer) }
    },
  })
  const reviewed = value(await review.read({ repo: repo.path, ranges: got.reviewRanges }))
  expect(reviewed).toMatchObject({ covered: true, uncovered: [] })
})

test('landed: what every attempt landed counts, the newest attempt first', async () => {
  const repo = await fresh()
  const first = await branchWith(repo, 'factory/1-1', 'one.ts')
  const s1 = await squash(repo, 'factory/1-1')
  const second = await branchWith(repo, 'factory/1-2', 'two.ts')
  const s2 = await squash(repo, 'factory/1-2')
  const branches = [
    { branch: 'factory/1-2', cut: second.cut },
    { branch: 'factory/1-1', cut: first.cut },
  ]
  expect(value(await landed(repo, branches)).commits).toEqual([s2, s1])
  expect(value(await read(repo, [s2, s1], { branch: 'factory/1-2', cut: second.cut, since: first.cut })).paths).toEqual(
    ['one.ts', 'two.ts'],
  )
})

test('landed: a branch that has not landed is held work and no commit; a branch with nothing is neither', async () => {
  const repo = await fresh()
  const { cut } = await branchWith(repo, 'factory/1-1', 'u.ts')
  expect(value(await landed(repo, [{ branch: 'factory/1-1', cut }]))).toEqual({
    commits: [],
    held: true,
    base: 'origin/master',
  })
  await repo.git('branch', '-q', 'factory/2-1')
  expect(value(await landed(repo, [{ branch: 'factory/2-1', cut: await repo.git('rev-parse', 'HEAD') }]))).toEqual({
    commits: [],
    held: false,
    base: 'origin/master',
  })
})

test('landed: an earlier attempt’s squashed branch, whose local ref is gone, is read from the remote’s copy', async () => {
  const repo = await fresh()
  const { cut: first } = await branchWith(repo, 'factory/1-1', 'a1.ts')
  await repo.git('push', '-q', 'origin', 'factory/1-1')
  const squashed = await squash(repo, 'factory/1-1')
  await repo.git('branch', '-q', '-D', 'factory/1-1')
  await repo.git('branch', '-q', 'factory/1-2')
  const second = await repo.git('rev-parse', 'HEAD')
  const branches = [
    { branch: 'factory/1-2', cut: second },
    { branch: 'factory/1-1', cut: first },
  ]
  expect(value(await landed(repo, branches)).commits).toEqual([squashed])
  expect(value(await read(repo, [squashed], { branch: 'factory/1-2', cut: second, since: first })).commits).toEqual([
    squashed,
  ])
})

test('landed: a branch squashed, reset and squashed again is both squashes, from the heads factory land recorded', async () => {
  const repo = await fresh()
  const older = await repo.git('rev-parse', 'HEAD')
  await repo.commit('before.ts', 'before\n', 'feat: before the Issue')
  const { cut, sha: first } = await branchWith(repo, 'factory/1-1', 'a1.ts')
  const s1 = await squash(repo, 'factory/1-1')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('reset', '-q', '--hard', 'master')
  const second = await repo.commit('a2.ts', 'a2\n', 'fix: forward')
  await repo.git('checkout', '-q', 'master')
  const s2 = await squash(repo, 'factory/1-1')
  const branches = [{ branch: 'factory/1-1', cut }]
  // the ref holds the last range only
  expect(value(await landed(repo, branches)).commits).toEqual([s2])
  // a line that is no sha, a sha git does not know and a head older than the cut count for nothing
  await Bun.write(`${repo.path}/.git/factory-landed/1`, `--all\n${'f'.repeat(40)}\n${older}\n${first}\n${second}\n`)
  expect(value(await landed(repo, branches)).commits).toEqual([s2, s1])
  const got = value(await read(repo, [s2, s1], { branch: 'factory/1-1', cut }))
  expect(got.paths).toEqual(['a1.ts', 'a2.ts'])
})

test.each([
  ['the common git dir', () => '*--git-common-dir*'],
  ['a recorded head', (head: string) => `*"merge-base --is-ancestor ${head} "*`],
  ['where a recorded head forked', (head: string) => `*"merge-base origin/master ${head}"`],
])('landed: a git that does not answer for %s is unreadable, never a head dropped in silence', async (_, failing) => {
  const repo = await fresh()
  const { cut, sha } = await branchWith(repo, 'factory/1-1', 'a1.ts')
  await squash(repo, 'factory/1-1')
  await Bun.write(`${repo.path}/.git/factory-landed/1`, `${sha}\n`)
  const git = `${repo.path}/.git/failing-git`
  await Bun.write(git, `#!/bin/sh\ncase "$*" in ${failing(sha)}) exit 128 ;; esac\nexec git "$@"\n`)
  await chmod(git, 0o755)
  const got = await new GitCommits({ git }).landed({ repo: repo.path, branches: [{ branch: 'factory/1-1', cut }] })
  expect(got).toMatchObject({ ok: false, error: { kind: 'unreadable' } })
})

test('the lead’s branch counts too: work on it that is not on the base is refused', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/issue_1-1')
  await Bun.write(`${repo.path}/wip.ts`, 'w\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'wip')
  await repo.git('checkout', '-q', 'master')
  const merged = await repo.commit('named.ts', 'n\n', 'feat: named')
  const got = await read(repo, [merged], { branch: 'factory/issue_1-1', cut })
  expect(got).toEqual({
    ok: false,
    error: { kind: 'refused', detail: expect.stringContaining('holds work that is not on origin/master') },
  })
})

test('a squash merge of the branch is on the base: the branch’s content landed', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/issue_1-1')
  await Bun.write(`${repo.path}/s.ts`, 's\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'wip')
  await repo.git('checkout', '-q', 'master')
  await repo.git('merge', '-q', '--squash', 'factory/issue_1-1')
  await repo.git('commit', '-q', '-m', 'feat: s')
  await repo.git('push', '-q', 'origin', 'master')
  const squashed = await repo.git('rev-parse', 'HEAD')
  const got = value(await read(repo, [squashed], { branch: 'factory/issue_1-1', cut }))
  expect(got.paths).toContain('s.ts')
  // A review is bound to the commits it judged: the squash commit's tree is none of the reviewed heads'.
  expect(got.reviewRanges).toEqual([{ base: cut, head: await repo.git('rev-parse', 'factory/issue_1-1') }])
})

test('a squash that changed other paths than the branch stays its own range to review', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/issue_1-1')
  await Bun.write(`${repo.path}/s.ts`, 's\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'wip')
  await repo.git('checkout', '-q', 'master')
  await repo.git('merge', '-q', '--squash', 'factory/issue_1-1')
  await Bun.write(`${repo.path}/extra.ts`, 'x\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'feat: s and more')
  await repo.git('push', '-q', 'origin', 'master')
  const squashed = await repo.git('rev-parse', 'HEAD')
  const got = value(await read(repo, [squashed], { branch: 'factory/issue_1-1', cut }))
  expect(got.reviewRanges).toEqual([{ base: await repo.git('rev-parse', `${squashed}^`), head: squashed }])
})

test('a squash of a branch with a later fix commit is reviewed as the branch’s commits, both of them', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/issue_1-1')
  await Bun.write(`${repo.path}/s.ts`, 's\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'wip')
  await Bun.write(`${repo.path}/s.ts`, 's2\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'fix: review round')
  const tip = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', 'master')
  await repo.git('merge', '-q', '--squash', 'factory/issue_1-1')
  await repo.git('commit', '-q', '-m', 'feat: s')
  await repo.git('push', '-q', 'origin', 'master')
  const squashed = await repo.git('rev-parse', 'HEAD')
  const got = value(await read(repo, [squashed], { branch: 'factory/issue_1-1', cut }))
  expect(got.reviewRanges).toEqual([{ base: cut, head: tip }])
})

test('a later commit on the base with the squash’s paths keeps its own range: one squash stands for the branch', async () => {
  const repo = await fresh()
  const cut = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/issue_1-1')
  await Bun.write(`${repo.path}/s.ts`, 's\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'wip')
  const tip = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', 'master')
  await repo.git('merge', '-q', '--squash', 'factory/issue_1-1')
  await repo.git('commit', '-q', '-m', 'feat: s')
  await repo.git('push', '-q', 'origin', 'master')
  const squashed = await repo.git('rev-parse', 'HEAD')
  const followUp = await repo.commit('s.ts', 's3\n', 'fix: s again')
  const got = value(await read(repo, [squashed, followUp], { branch: 'factory/issue_1-1', cut }))
  expect(got.reviewRanges).toEqual([
    { base: squashed, head: followUp },
    { base: cut, head: tip },
  ])
})

test('without a cut, the range starts at the parent of the oldest commit named', async () => {
  const repo = await fresh()
  const one = await repo.commit('a.ts', '1\n')
  const two = await repo.commit('b.ts', '2\n')
  const got = value(await read(repo, [two, one]))
  expect(got.reviewRanges).toEqual([{ base: await repo.git('rev-parse', `${one}^`), head: two }])
})

test('the checkout fast-forwards to origin; one with a tracked change or another branch is blocked, never moved', async () => {
  const repo = await fresh()
  const other = await repo.other()
  await other.commit('n.ts', 'n\n')
  const advanced = await syncCheckout(repo.path)
  expect(advanced.state).toBe('advanced')
  expect((await syncCheckout(repo.path)).state).toBe('current')

  await other.commit('m.ts', 'm\n')
  await Bun.write(`${repo.path}/n.ts`, 'dirty\n')
  const dirty = await syncCheckout(repo.path)
  expect(dirty).toMatchObject({ state: 'blocked', detail: expect.stringContaining('uncommitted changes (n.ts)') })
  await repo.git('checkout', '-q', '--', 'n.ts')
  await Bun.write(`${repo.path}/m.ts`, 'untracked\n')
  expect(await syncCheckout(repo.path)).toMatchObject({ state: 'blocked', detail: expect.stringContaining('m.ts') })
  await rm(`${repo.path}/m.ts`)
  await repo.git('checkout', '-q', '-b', 'side')
  expect(await syncCheckout(repo.path)).toMatchObject({
    state: 'blocked',
    detail: expect.stringContaining('on branch side'),
  })
})

test('the deployed commit must hold where the work landed', async () => {
  const repo = await fresh()
  const early = await repo.git('rev-parse', 'HEAD')
  const landed = await repo.commit('a.ts', '1\n')
  expect(await deployedHolds(repo.path, landed, landed)).toMatchObject({ ok: true })
  const later = await repo.commit('b.ts', '2\n')
  expect(await deployedHolds(repo.path, later, landed)).toMatchObject({ ok: true })
  expect(await deployedHolds(repo.path, early, landed)).toMatchObject({
    ok: false,
    lacks: true,
    detail: expect.stringContaining('`make deploy` has not run'),
  })
  expect(await deployedHolds(repo.path, 'f'.repeat(40), landed)).toMatchObject({
    ok: false,
    detail: expect.stringContaining('is not in'),
  })
  expect(await deployedHolds(repo.path, 'f'.repeat(40), landed)).not.toHaveProperty('lacks')
})

test('deploy.paths: a deployed commit behind only by paths the project does not deploy still holds', async () => {
  const repo = await fresh()
  const deployed = await repo.commit('apps/a.ts', '1\n')
  const core = await repo.commit('core/b.ts', '2\n')
  const deployPaths = ['apps/**']
  expect(await deployedHolds(repo.path, deployed, core, { deployPaths })).toMatchObject({ ok: true })
  expect(await deployedHolds(repo.path, deployed, core)).toMatchObject({ ok: false })
  const app = await repo.commit('apps/c.ts', '3\n')
  expect(await deployedHolds(repo.path, deployed, app, { deployPaths })).toMatchObject({ ok: false })
})

test('a deployed commit behind where the work landed only by changes no deploy carries still holds it', async () => {
  const repo = await fresh()
  const deployed = await repo.commit('src/a.ts', '1\n')
  const docs = await repo.commit('docs/notes.md', 'x\n')
  const tests = await repo.commit('src/a.test.ts', 't\n')
  expect(await deployedHolds(repo.path, deployed, docs)).toMatchObject({ ok: true })
  expect(await deployedHolds(repo.path, deployed, tests)).toMatchObject({ ok: true })
  const code = await repo.commit('src/b.ts', '2\n')
  expect(await deployedHolds(repo.path, deployed, code)).toMatchObject({
    ok: false,
    detail: expect.stringContaining('`make deploy` has not run'),
  })
  const after = await repo.commit('docs/more.md', 'y\n')
  expect(await deployedHolds(repo.path, deployed, after)).toMatchObject({ ok: false })
})

test('a plan or project.yaml edit after the deploy never regresses it; a change under apps/ does', async () => {
  const repo = await fresh()
  const deployed = await repo.commit('apps/server/a.ts', '1\n')
  await repo.commit('project.yaml', 'a: 1\n')
  const plan = await repo.commit('docs/plan.yaml', 'b: 1\n')
  expect(await deployedHolds(repo.path, deployed, plan)).toMatchObject({ ok: true })
  const code = await repo.commit('apps/server/b.ts', '2\n')
  expect(await deployedHolds(repo.path, deployed, code)).toMatchObject({ ok: false })
})

test('the main checkout on the default branch and clean reads as such', async () => {
  const repo = await fresh()
  expect(await readMainCheckout(repo.path)).toEqual({ branch: 'master', defaultBranch: 'master', dirty: [] })
})

test('the main checkout on another branch names it', async () => {
  const repo = await fresh()
  await repo.git('checkout', '-q', '-b', 'lead/work')
  expect(await readMainCheckout(repo.path)).toEqual({ branch: 'lead/work', defaultBranch: 'master', dirty: [] })
})

test('tracked changes are dirty; an untracked file is not', async () => {
  const repo = await fresh()
  await writeFile(join(repo.path, 'untracked.txt'), 'x\n')
  expect((await readMainCheckout(repo.path)).dirty).toEqual([])
  await writeFile(join(repo.path, 'README.txt'), 'changed\n')
  expect((await readMainCheckout(repo.path)).dirty).toEqual(['README.txt'])
})

test('a staged rename lists its new path once, even when the old path has a space at column 3', async () => {
  const repo = await fresh()
  await writeFile(join(repo.path, 'my file.ts'), 'x\n')
  await repo.git('add', 'my file.ts')
  await repo.git('commit', '-q', '-m', 'add')
  await repo.git('mv', 'my file.ts', 'renamed.ts')
  expect((await readMainCheckout(repo.path)).dirty).toEqual(['renamed.ts'])
})

test('a detached HEAD has no branch', async () => {
  const repo = await fresh()
  await repo.git('checkout', '-q', '--detach')
  expect(await readMainCheckout(repo.path)).toMatchObject({ branch: null, defaultBranch: 'master' })
})

test('a directory that is no repo throws', async () => {
  await expect(readMainCheckout('/tmp/factory-no-such-repo')).rejects.toThrow()
})

/** A fix made on a branch of its own and fast-forwarded into origin's v1, a branch that is not the default. */
async function fixOnV1(repo: GitRepo): Promise<{ cut: string; sha: string }> {
  await repo.git('push', '-q', 'origin', 'master:v1')
  await repo.git('fetch', '-q', 'origin')
  const made = await branchWith(repo, 'fix/v1', 'fix.ts')
  await repo.git('checkout', '-q', '-b', 'v1', 'origin/v1')
  await repo.git('merge', '-q', '--ff-only', 'fix/v1')
  await repo.git('push', '-q', 'origin', 'v1')
  await repo.git('checkout', '-q', 'master')
  return made
}

test('a fix on another branch is evidence against that branch, and the evidence names it', async () => {
  const repo = await fresh()
  const { cut, sha } = await fixOnV1(repo)
  const tip = await repo.git('rev-parse', 'origin/v1')
  const got = value(await read(repo, [sha], { branch: 'fix/v1', cut, base: 'v1' }))
  expect(got).toMatchObject({ landedAt: tip, commits: [sha], paths: ['fix.ts'], base: 'v1' })
  expect(got.reviewRanges).toEqual([{ base: cut, head: sha }])
  // the default branch does not hold it: without the base the same ship is refused, as before
  const refused = await read(repo, [sha], { branch: 'fix/v1', cut })
  expect(refused.ok).toBe(false)
  expect(value(await read(repo, [await repo.git('rev-parse', 'master')])).base).toBeUndefined()
})

/** A base `v1` that diverged from master with one commit of its own, and a lead branch cut from master. */
async function divergedV1(repo: GitRepo): Promise<{ cut: string; before: string }> {
  await repo.git('checkout', '-q', '-b', 'v1')
  await Bun.write(`${repo.path}/old.ts`, 'old\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'old v1 work')
  const before = await repo.git('rev-parse', 'HEAD')
  await repo.git('push', '-q', 'origin', 'v1')
  await repo.git('checkout', '-q', 'master')
  const cut = await repo.commit('master.ts', 'master\n')
  await repo.git('checkout', '-q', '-b', 'factory/1-1', 'origin/master')
  return { cut, before }
}

for (const [how, args] of [
  ['reset', ['reset', '-q', '--hard', 'origin/v1']],
  ['reset by the local name', ['reset', '-q', '--hard', 'v1']],
  ['checked out again', ['checkout', '-q', '-B', 'factory/1-1', 'origin/v1']],
] as const) {
  test(`a lead branch ${how} to a base that diverged leaves that base’s history out of the ship`, async () => {
    const repo = await fresh()
    const { cut, before } = await divergedV1(repo)
    await repo.git(...args)
    await Bun.write(`${repo.path}/fix.ts`, 'fix\n')
    await repo.git('add', '-A')
    await repo.git('commit', '-q', '-m', 'fix: v1')
    const sha = await repo.git('rev-parse', 'HEAD')
    await repo.git('push', '-q', 'origin', 'factory/1-1:v1')

    const got = value(await read(repo, [sha], { branch: 'factory/1-1', cut, base: 'v1' }))
    expect(got.commits).toEqual([sha])
    expect(got.paths).toEqual(['fix.ts'])
    expect(got.reviewRanges).toEqual([{ base: before, head: sha }])
    expect(got.landedRange).toEqual({ base: before, head: sha })
  })
}

test.each(['origin/master', 'master'])(
  'a lead branch reset to %s leaves others’ landings out of the ship',
  async (name) => {
    const repo = await fresh()
    const cut = await repo.git('rev-parse', 'HEAD')
    await repo.git('branch', 'factory/1-1')
    const theirs = await repo.commit('theirs.ts', 'x\n')
    await repo.git('checkout', '-q', 'factory/1-1')
    await repo.git('reset', '-q', '--hard', name)
    await Bun.write(`${repo.path}/fix.ts`, 'fix\n')
    await repo.git('add', '-A')
    await repo.git('commit', '-q', '-m', 'fix')
    const sha = await repo.git('rev-parse', 'HEAD')
    await repo.git('push', '-q', 'origin', 'factory/1-1:master')

    const got = value(await read(repo, [sha], { branch: 'factory/1-1', cut }))
    expect(got.commits).toEqual([sha])
    expect(got.reviewRanges).toEqual([{ base: theirs, head: sha }])
  },
)

test('a squash onto a base that diverged is reviewed as the branch’s own commit', async () => {
  const repo = await fresh()
  const { cut, before } = await divergedV1(repo)
  await repo.git('reset', '-q', '--hard', 'origin/v1')
  await Bun.write(`${repo.path}/fix.ts`, 'fix\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'fix: v1')
  const own = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', 'v1')
  await repo.git('merge', '-q', '--squash', 'factory/1-1')
  await repo.git('commit', '-q', '-m', 'fix: squashed')
  const squashed = await repo.git('rev-parse', 'HEAD')
  await repo.git('push', '-q', 'origin', 'v1')

  const got = value(await read(repo, [squashed], { branch: 'factory/1-1', cut, base: 'v1' }))
  // `own` is the lead's pre-squash commit: no hash of the base, so it is the branch's twin, never a landed commit
  expect(got.commits).toEqual([squashed])
  expect(got.branchCommits).toEqual([own])
  expect(got.paths).toEqual(['fix.ts'])
  expect(got.reviewRanges).toEqual([{ base: before, head: own }])
})

test('a ship that names no commit finds the landing on the base it names', async () => {
  const repo = await fresh()
  const { cut, sha } = await fixOnV1(repo)
  expect(value(await landed(repo, [{ branch: 'fix/v1', cut }], 'v1'))).toMatchObject({
    commits: [sha],
    base: 'origin/v1',
  })
  expect(value(await landed(repo, [{ branch: 'fix/v1', cut }]))).toMatchObject({ commits: [], held: true })
})

test('a base origin does not have is refused with its name', async () => {
  const repo = await fresh()
  const sha = await repo.commit('a.ts', '1\n')
  const refused = await read(repo, [sha], { base: 'nope' })
  expect(refused.ok ? '' : refused.error.detail).toContain('no origin/nope')
  const none = await landed(repo, [{ branch: 'x', cut: sha }], 'nope')
  expect(none.ok).toBe(false)
})

test('syncCheckout follows the base it is given', async () => {
  const repo = await fresh()
  await fixOnV1(repo)
  await repo.git('checkout', '-q', 'v1')
  await repo.git('reset', '-q', '--hard', 'HEAD~1')
  expect(await syncCheckout(repo.path, { base: 'v1' })).toMatchObject({ state: 'advanced' })
  expect(await syncCheckout(repo.path, { base: 'v1' })).toMatchObject({ state: 'current' })
})

test('deployAt holds a later land of the Issue’s own that the ship did not name, and no other lead’s', async () => {
  const repo = await fresh()
  const { cut, sha } = await branchWith(repo, 'factory/1-1', 'src/a.ts')
  const first = await squash(repo, 'factory/1-1')
  const theirs = await branchWith(repo, 'factory/2-1', 'src/b.ts')
  await squash(repo, 'factory/2-1')
  const branches = [{ branch: 'factory/1-1', cut }]
  const ask = () =>
    new GitCommits().read({
      repo: repo.path,
      branch: 'factory/1-1',
      cut,
      since: cut,
      branches,
      reported: [first],
    })
  expect(value(await ask()).deployAt).toBe(first)

  await repo.git('checkout', '-q', '-B', 'factory/1-1', 'master')
  await Bun.write(`${repo.path}/src/c.ts`, 'c\n')
  await repo.git('add', '-A')
  await repo.git('commit', '-q', '-m', 'wip c')
  const later = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', 'master')
  const second = await squash(repo, 'factory/1-1')
  await (await repo.other()).commit('theirs-too.ts', 'x\n')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await Bun.write(`${repo.path}/.git/factory-landed/1`, `${sha}\n${later}\n`)
  expect(theirs.sha).not.toBe(second)
  expect(value(await ask()).deployAt).toBe(second)
})

test('deployAt ignores what a branch only took in from the default branch by a fast-forward', async () => {
  const repo = await fresh()
  const { cut, sha } = await branchWith(repo, 'factory/1-1', 'src/a.ts')
  await repo.git('merge', '-q', '--ff-only', 'factory/1-1')
  await repo.git('push', '-q', 'origin', 'master')
  await (await repo.other()).commit('theirs.ts', 'x\n')
  await repo.git('pull', '-q', '--ff-only', 'origin', 'master')
  await repo.git('checkout', '-q', 'factory/1-1')
  await repo.git('merge', '-q', '--ff-only', 'master')
  await repo.git('checkout', '-q', 'master')
  expect(value(await read(repo, [sha], { branch: 'factory/1-1', cut })).deployAt).toBe(sha)
})
