// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gone } from './gone.ts'
import {
  BRANCH,
  calls,
  commitFile,
  dir,
  git,
  land,
  lastAccepted,
  locks,
  masterOf,
  origin,
  state,
  useLandWorld,
  work,
} from './land-support.ts'

/** `factory land` against a scratch repo (land-support.ts). A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)
useLandWorld()

describe('factory land', () => {
  test('a green run rebases, pushes, merges and prints the landed commits', async () => {
    const result = await land().done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    const head = await git(work, 'rev-parse', 'HEAD')
    expect(await masterOf()).toBe(head)
    expect(await git(work, 'log', '-1', '--format=%s', 'HEAD~1')).toBe('chore: someone else')
    expect(result.err).toContain('land: rebase: onto origin/master')
    expect(result.err).toContain('land: ci: green')
    expect(result.err).toContain('land: merge: #7 by squash')
    expect(result.err).toContain('land: landed on master:')
    // stdout is data: the landed commits and nothing else
    expect(result.out).toMatch(/^ {2}[0-9a-f]+ feat: the feature\n$/)
    expect(await calls()).toContain(`gh pr merge 7 --squash --match-head-commit ${head}`)
    expect(await gone(join(locks, 'app.merge.lock'))).toBe(true)
  })

  const releasing = async (rebaseAllowed: boolean) => {
    await writeFile(
      join(state, 'repo-view'),
      JSON.stringify({ squashMergeAllowed: true, rebaseMergeAllowed: rebaseAllowed, mergeCommitAllowed: false }),
    )
    await commitFile('.releaserc.json', 'fix: the release config')
  }

  test('a repo that releases from commit subjects is rebased, each commit as written', async () => {
    await releasing(true)
    await writeFile(join(state, 'rebase-merge'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: merge: #7 by rebase')
    expect(await git(origin, 'log', '-2', '--format=%s', 'master')).toBe('fix: the release config\nfeat: the feature')
    expect(await calls()).not.toContain('--subject')
    // the ship's review read proves the rebased commits from the checked range
    expect(await lastAccepted()).toMatchObject({ head: await masterOf(), tip: await git(work, 'rev-parse', 'HEAD') })
  })

  test('where it cannot rebase, the squash takes a typed subject of the range', async () => {
    await releasing(false)
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toMatch(/gh pr merge 7 --squash --match-head-commit \S+ --subject feat: the feature \(#7\)/)
  })

  test('a squash there with no typed subject is refused', async () => {
    await git(work, 'commit', '--quiet', '--amend', '-m', 'the feature')
    await writeFile(join(work, '.releaserc'), '{}\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'the release config')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('a squash releases nothing')
    expect(await calls()).not.toContain('gh pr merge')
  })

  for (const [what, args, releases] of [
    ['the pull request text', '--format=%s%x1f%b%x1e', false],
    ['the squash subject of a releasing repo', '--format=%s%x1f%b%x1e', true],
  ] as const)
    test(`a git log that fails refuses ${what}, it is not read as no commits`, async () => {
      if (releases) await releasing(false)
      // a releasing repo's pull request is open already, so its first refusing read is the squash subject's
      else await writeFile(join(state, 'no-pr'), '')
      await writeFile(
        join(dir, 'bin', 'git'),
        `#!/bin/sh\ncase "$*" in *"log --reverse ${args}"*) echo 'fatal: bad object' >&2; exit 128 ;; esac\nexec ${Bun.which('git')} "$@"\n`,
        { mode: 0o755 },
      )
      const result = await land().done
      expect(result.code).toBe(1)
      expect(result.err).toContain("the branch's commits cannot be read")
      expect(await calls()).not.toContain(releases ? 'gh pr merge' : 'gh pr create')
    })

  test('a merge that answers 504 after it went through ends the first run rc=0', async () => {
    await writeFile(join(state, 'merge-504'), '')
    const result = await land().done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
    expect(result.err).toContain('land: merge: #7 is merged, though gh pr merge failed: HTTP 504')
    expect(result.err).toContain('land: landed on master:')
  })

  test('--log appends progress, guard output and landed commits, then rc=0', async () => {
    await writeFile(join(work, 'Makefile'), 'merge-guard:\n\t@echo guard-output\n')
    await git(work, 'add', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: guard')
    await writeFile(join(work, 'land.log'), 'earlier\n')
    const result = await land(['--log', 'land.log']).done
    const log = await Bun.file(join(work, 'land.log')).text()
    expect(result.code).toBe(0)
    expect(log.startsWith('earlier\n')).toBe(true)
    expect(result.err).toContain('guard-output')
    expect(log).toContain('guard-output')
    expect(log).toContain(result.out)
    expect(log).toEndWith('rc=0\n')
  })

  test('--log records a refusal and rc=1 while still printing it', async () => {
    await writeFile(join(state, 'covered'), '{"covered":false,"commits":[],"uncovered":["aaaaaaaa"]}')
    const result = await land(['--log', join(state, 'land.log')]).done
    const log = await Bun.file(join(state, 'land.log')).text()
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: next:')
    expect(log).toContain(result.err)
    expect(log).toEndWith('rc=1\n')
  })

  test('--log refuses an unopenable file before landing', async () => {
    const result = await land(['--log', join(state, 'missing', 'land.log')]).done
    expect(result.code).toBe(2)
    expect(result.err).toContain('land: cannot open log')
    expect(await calls()).toBe('')
  })

  /** origin's `v1`, a branch that runs production: the commit the factory branch was cut from. */
  async function releaseBranch(): Promise<string> {
    const cut = await git(work, 'rev-parse', `${BRANCH}~1`)
    await git(origin, 'update-ref', 'refs/heads/v1', cut)
    return cut
  }

  test('--base lands onto another branch: rebased on it, merged into it, master untouched, and the ship is named', async () => {
    const cut = await releaseBranch()
    const master = await masterOf()
    const result = await land(['--base', 'v1'], { LAND_BASE: 'v1' }).done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    const head = await git(work, 'rev-parse', 'HEAD')
    expect(await git(origin, 'rev-parse', 'refs/heads/v1')).toBe(head)
    expect(await git(work, 'rev-parse', 'HEAD~1')).toBe(cut)
    expect(await masterOf()).toBe(master)
    expect(result.err).toContain('land: rebase: already on origin/v1')
    expect(result.err).toContain('land: landed on v1:')
    expect(result.err).toContain('factory issue ship <id> --base v1')
    expect(await calls()).toContain('gh run list --branch v1')
  })

  test('a pull request aimed at another branch lands there without --base', async () => {
    await releaseBranch()
    const master = await masterOf()
    const result = await land([], { LAND_BASE: 'v1' }).done
    expect(result.code).toBe(0)
    expect(await git(origin, 'rev-parse', 'refs/heads/v1')).toBe(await git(work, 'rev-parse', 'HEAD'))
    expect(await masterOf()).toBe(master)
    expect(result.err).toContain('land: landed on v1:')
  })

  test('--base that disagrees with the pull request base is refused before anything moves', async () => {
    await releaseBranch()
    const master = await masterOf()
    const v1 = await git(origin, 'rev-parse', 'refs/heads/v1')
    const result = await land(['--base', 'v1']).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: pr: refused: --base v1 but #7 is aimed at master')
    expect(await masterOf()).toBe(master)
    expect(await git(origin, 'rev-parse', 'refs/heads/v1')).toBe(v1)
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('the default branch is landed on with no ship hint', async () => {
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).not.toContain('--base')
  })

  test('--base names a branch, not an option or a range', async () => {
    for (const bad of ['-x', 'a..b']) {
      const result = await land(['--base', bad]).done
      expect(result.code).not.toBe(0)
      expect(result.err).toContain('land: --base needs a branch name')
    }
  })

  test('an unreviewed range is refused with the review command, and nothing is pushed or merged', async () => {
    await writeFile(
      join(state, 'covered'),
      JSON.stringify({
        covered: false,
        commits: [
          { sha: 'aaaaaaaaaa', subject: 'feat: the feature', required: 'standard', coveredBy: null, reason: 'stale' },
          { sha: 'bbbbbbbbbb', subject: 'chore: small', required: 'light', coveredBy: null },
        ],
        uncovered: ['aaaaaaaaaa', 'bbbbbbbbbb'],
      }),
    )
    const before = await masterOf()
    const pushed = await git(origin, 'rev-parse', `refs/heads/${BRANCH}`)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused: 1 commit(s) need a review: aaaaaaa (standard, stale)')
    expect(result.err).toMatch(/land: next: \/review [0-9a-f]{40}\.\.HEAD --thread factory-7-rebase/)
    expect(await masterOf()).toBe(before)
    expect(await git(origin, 'rev-parse', `refs/heads/${BRANCH}`)).toBe(pushed)
    expect(await calls()).not.toContain('gh pr merge')
  })

  const SPENT =
    '{"resources":{"core":{"limit":5000,"remaining":0,"reset":1796076771},"graphql":{"limit":5000,"remaining":12,"reset":1796077022}}}'

  test('a used-up GitHub budget is named with its reset when the merge methods cannot be read', async () => {
    await writeFile(join(state, 'repo-view-fails'), 'GraphQL: something failed\n')
    await writeFile(join(state, 'rate-limit'), SPENT)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(
      /land: merge: refused: the merge methods the repo allows cannot be read: GraphQL: something failed; GitHub's rate limit is used up: core \(0 of 5000 left, resets at (?:Mon 30 Nov|Tue 1 Dec)(?: 2026)?, \d\d:12\)/,
    )
    expect(result.err).toMatch(
      /land: next: factory land again after (?:Mon 30 Nov|Tue 1 Dec)(?: 2026)?, \d\d:12; if it refuses the same way then: factory land --method/,
    )
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a budget the answer's headers say is used up is named with its reset, though the body lists it untouched", async () => {
    await writeFile(join(state, 'repo-view-fails'), 'HTTP 403: API rate limit exceeded\n')
    await writeFile(
      join(state, 'rate-limit'),
      '{"resources":{"core":{"limit":5000,"remaining":5000,"reset":1796080000}}}',
    )
    await writeFile(
      join(state, 'rate-limit-headers'),
      'X-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: 1796076771\r\nX-Ratelimit-Resource: core\r\n',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(
      /GitHub's rate limit is used up: core \(0 of 5000 left, resets at (?:Mon 30 Nov|Tue 1 Dec)(?: 2026)?, \d\d:12\)/,
    )
    expect(result.err).toMatch(/land: next: factory land again after (?:Mon 30 Nov|Tue 1 Dec)(?: 2026)?, \d\d:12/)
  })

  test('a spent Actions window is named with its reset, though rate_limit shows budget left', async () => {
    await writeFile(join(state, 'repo-view-fails'), 'HTTP 403: API rate limit exceeded\n')
    await writeFile(
      join(state, 'actions-headers'),
      'X-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: 1796076771\r\nX-Ratelimit-Resource: core\r\n',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(
      /GitHub's rate limit is used up: core \(0 of 5000 left, resets at (?:Mon 30 Nov|Tue 1 Dec)(?: 2026)?, \d\d:12\)/,
    )
  })

  test('a rate limit gh words with no used-up budget listed is named as one', async () => {
    await writeFile(join(state, 'repo-view-fails'), 'HTTP 403: You have exceeded a secondary rate limit\n')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('GitHub refused on a rate limit')
    expect(result.err).toContain('land: next: wait a few minutes, then factory land again')
  })

  test('a failed read with budget left keeps its own words and next command', async () => {
    await writeFile(join(state, 'repo-view-fails'), 'GraphQL: something failed\n')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('the merge methods the repo allows cannot be read: GraphQL: something failed')
    expect(result.err).toContain('land: next: factory land --method squash|rebase|merge')
    expect(result.err).not.toContain('rate limit')
  })

  test('a network failure that stays is tried three times, and the next step is another land', async () => {
    await writeFile(join(state, 'repo-view-fails'), 'dial tcp: i/o timeout\n')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('the merge methods the repo allows cannot be read: dial tcp: i/o timeout')
    expect(result.err).toContain('land: next: factory land again')
    expect((await calls()).split('\n').filter((line) => line.startsWith('gh repo view'))).toHaveLength(3)
  })
})
