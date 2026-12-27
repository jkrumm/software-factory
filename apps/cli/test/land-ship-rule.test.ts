// heavy: apps/cli/test/landing.paths
import { beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BRANCH,
  COVERED,
  FAKE_SSH,
  calls,
  dir,
  git,
  land,
  masterOf,
  onMaster,
  origin,
  pollGap,
  state,
  useLandWorld,
  work,
} from './land-support.ts'

/** `factory land` against a scratch repo (land-support.ts). A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)
useLandWorld()

describe('factory land with no stated ship rule', () => {
  beforeEach(async () => {
    await onMaster('name: app\n')
  })

  /** origin as GitHub spells it, served from the scratch repo. */
  async function onGitHub(): Promise<Record<string, string>> {
    const ssh = join(dir, 'bin', 'fake-ssh')
    await writeFile(ssh, FAKE_SSH)
    await chmod(ssh, 0o755)
    await git(work, 'remote', 'set-url', 'origin', 'git@github.com:o/app.git')
    return { GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: 'simple' }
  }

  /** origin refuses a push to master with a ruleset's words; the fake gh's merge moves the ref past it. */
  async function protectMaster(): Promise<void> {
    const hook = join(origin, 'hooks', 'pre-receive')
    await writeFile(
      hook,
      '#!/bin/sh\nwhile read -r _ _ ref; do [ "$ref" = refs/heads/master ] && { echo "error: GH013: Repository rule violations found for $ref." >&2; echo "- Changes must be made through a pull request." >&2; exit 1; }; done\nexit 0\n',
    )
    await chmod(hook, 0o755)
  }

  test.each(['pull_request', 'required_status_checks'])(
    'a %s rule on the default branch lands by pull request',
    async (type) => {
      await writeFile(join(state, 'rules'), JSON.stringify([{ type: 'deletion' }, { type }]))
      const result = await land([], await onGitHub()).done
      expect(result.err).not.toContain('refused')
      expect(result.code).toBe(0)
      expect(result.err).toContain('land: merge: #7 by squash')
      expect(await calls()).toContain('gh api repos/{owner}/{repo}/rules/branches/master?per_page=100')
    },
  )

  test.each([
    ['no rule that demands a pull request', 'rules', '[{"type":"deletion"},{"type":"non_fast_forward"}]'],
    ['a plan with no rulesets', 'rules-error', 'gh: Upgrade to GitHub Pro or make this repository public (HTTP 403)'],
  ])('%s lands by push', async (_name, file, text) => {
    await writeFile(join(state, file), text)
    const result = await land([], await onGitHub()).done
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
    expect(await calls()).not.toContain('gh pr')
  })

  test('rules that cannot be read refuse before anything is pushed', async () => {
    await writeFile(join(state, 'rules-error'), 'dial tcp: i/o timeout')
    const before = await masterOf()
    const result = await land([], await onGitHub()).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: setup: refused: no project file states how this repo ships')
    expect(result.err).toContain('dial tcp: i/o timeout')
    expect(await masterOf()).toBe(before)
  })

  test("a default branch whose project.yaml states no ship: leaves the host-local file's ship: unread", async () => {
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: pr }\n')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('to origin master')
    expect(result.err).not.toContain('land: pr: opened')
  })

  test('a push rejected for want of a pull request names the way through, and --pr takes it', async () => {
    await protectMaster()
    const before = await masterOf()
    const rejected = await land().done
    expect(rejected.code).toBe(1)
    expect(rejected.err).toContain('land: push: refused')
    expect(rejected.err).toContain(
      `gh pr create --title <title> --base master --head ${BRANCH}, then factory land --pr <n>`,
    )
    expect(await masterOf()).toBe(before)
    const landed = await land(['--pr', '7']).done
    expect(landed.code).toBe(0)
    expect(landed.err).toContain('land: merge: #7 by squash')
  })

  test('a stated push whose push is rejected for want of a pull request names the file to change', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await protectMaster()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: next: .*origin\/master:project\.yaml states ship: \[\{ via: push \}\]/)
  })

  test('a rejected push that a host-local file chose sends the lead to the owner, who owns that file', async () => {
    await onMaster(null)
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nmerge: factory\nship:\n  - { via: push }\n')
    await protectMaster()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: next: .*\/projects\/work\.yaml is the owner's host file: raise an Errand/)
  })
})

describe('factory land renumbers a migration master took', () => {
  const MIGRATIONS = 'apps/server/migrations'
  const STALE_FEATURE =
    '{"covered":false,"commits":[{"sha":"abc1234def","subject":"feat: the feature","required":"standard","reason":"stale"}],"uncovered":["abc1234def"],"state":"uncovered"}'

  /** master took 0003; the branch holds 0003_mine.sql across two commits and has pushed them. */
  async function takenNumber(): Promise<void> {
    const guard = join(import.meta.dir, '..', '..', '..', 'scripts', 'merge-guard.ts')
    await writeFile(join(work, 'Makefile'), `merge-renumber:\n\t@bun ${guard} --renumber\n`)
    await mkdir(join(work, MIGRATIONS), { recursive: true })
    await writeFile(join(work, MIGRATIONS, '0003_mine.sql'), 'select 1;\n')
    await git(work, 'add', MIGRATIONS)
    await git(work, 'commit', '--quiet', '-m', 'feat: a migration')
    await writeFile(join(work, MIGRATIONS, '0003_mine.sql'), 'select 1;\nselect 2;\n')
    await git(work, 'commit', '--quiet', '-am', 'fix: the migration')
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    const other = join(dir, 'other')
    await git(other, 'pull', '--quiet', 'origin', 'master')
    await mkdir(join(other, MIGRATIONS), { recursive: true })
    await writeFile(join(other, MIGRATIONS, '0003_theirs.sql'), 'select 3;\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'feat: theirs')
    await git(other, 'push', '--quiet', 'origin', 'master')
  }

  test("the branch's migration takes the next free number inside its own commits, and the land goes on", async () => {
    await takenNumber()
    const result = await land().done
    expect(result.err).toContain('renamed 0003_mine.sql to 0004_mine.sql')
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    const head = await git(work, 'rev-parse', 'HEAD')
    expect(await masterOf()).toBe(head)
    const files = await git(work, 'ls-tree', '--name-only', 'HEAD', `${MIGRATIONS}/`)
    expect(files).toBe(`${MIGRATIONS}/0003_theirs.sql\n${MIGRATIONS}/0004_mine.sql`)
    expect(await git(work, 'show', `HEAD:${MIGRATIONS}/0004_mine.sql`)).toBe('select 1;\nselect 2;')
    // the branch's two commits stay two: no rename commit
    expect(await git(work, 'log', '--format=%s', '-3')).toBe('fix: the migration\nfeat: a migration\nfeat: the feature')
  })

  test('a branch whose number is free is left as it is', async () => {
    await takenNumber()
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'mv', `${MIGRATIONS}/0003_mine.sql`, `${MIGRATIONS}/0004_mine.sql`)
    await git(work, 'commit', '--quiet', '-m', 'fix: take 0004')
    const result = await land().done
    expect(result.err).not.toContain('renamed')
    expect(result.code).toBe(0)
  })

  test('the review of the commits stands when only the migration was renamed', async () => {
    await takenNumber()
    await writeFile(join(state, 'stale-at-head'), '')
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE_FEATURE)
    const result = await land().done
    expect(result.err).toContain('the migration renames are the only change since the reviewed head')
    expect(result.err).not.toContain('landed without a review')
    expect(result.code).toBe(0)
  })

  test('a rename whose reviewed head is not covered is no keeper of a review', async () => {
    await takenNumber()
    await writeFile(join(state, 'covered'), STALE_FEATURE)
    const result = await land().done
    expect(result.err).toContain('renamed 0003_mine.sql to 0004_mine.sql')
    expect(result.err).toContain('land: review: refused')
    expect(result.code).toBe(1)
  })

  test('a base that moves again renames from the reviewed commits, not from the renamed ones', async () => {
    await takenNumber()
    await writeFile(join(state, 'stale-at-head'), '')
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE_FEATURE)
    // the first run stops at its own check (this repo has no make check) after the rename and the accepted review
    const first = await land(['--no-ci']).done
    expect(first.err).toContain('renamed 0003_mine.sql to 0004_mine.sql')
    expect(first.err).toContain('the migration renames are the only change since the reviewed head')
    expect(first.code).toBe(1)
    // master takes 0004 as well while the land is not running; land again
    const other = join(dir, 'other')
    await git(other, 'pull', '--quiet', 'origin', 'master')
    await writeFile(join(other, MIGRATIONS, '0004_theirs_too.sql'), 'select 4;\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'feat: theirs too')
    await git(other, 'push', '--quiet', 'origin', 'master')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    const second = await land(['--no-ci']).done
    expect(second.err).toContain('rebase: back on')
    expect(second.err).toContain('renamed 0003_mine.sql to 0005_mine.sql')
  })
})

describe('pollGap', () => {
  test('grows from the base to four times it, and no further', () => {
    expect(pollGap(15_000, 0, '')).toBe(15_000)
    expect(pollGap(15_000, 4, '')).toBe(30_000)
    expect(pollGap(15_000, 12, '')).toBe(60_000)
    expect(pollGap(15_000, 100, '')).toBe(60_000)
  })

  test('a secondary limit and abuse detection read as rate limited too', () => {
    expect(pollGap(15_000, 1, 'You have exceeded a secondary rate limit')).toBe(60_000)
    expect(pollGap(15_000, 1, 'abuse detection mechanism')).toBe(60_000)
  })

  test('a rate-limited read waits the longest gap at once', () => {
    expect(pollGap(15_000, 1, 'gh: API rate limit exceeded for user ID 1')).toBe(60_000)
  })
})
