// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BRANCH,
  calls,
  dir,
  git,
  land,
  locks,
  masterOf,
  onMaster,
  origin,
  state,
  useLandWorld,
  work,
} from './land-support.ts'

/** `factory land` against a scratch repo (land-support.ts). A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)
useLandWorld()

describe('factory land on a refused merge', () => {
  test.each([
    ['REVIEW_REQUIRED', "it waits on another person's review: factory issue defer"],
    ['CHANGES_REQUESTED', 'a reviewer asked for changes'],
    ['APPROVED', 'fix what it names, then factory land again'],
  ])('a review decision of %s names the next step', async (decision, next) => {
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'review-decision'), decision)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: merge: refused')
    expect(result.err).toContain(`land: next: ${next}`)
  })
})

describe("factory land follows the project's merge setting", () => {
  const lockFiles = async () => {
    const { readdir } = await import('node:fs/promises')
    return (await readdir(locks).catch(() => [] as string[])).filter((name) => name.includes('.merge.lock'))
  }

  /** The setting lands on master, as the owner's committed file has it; the lead's branch is rebased onto it. */
  async function setMerge(line: string): Promise<void> {
    await onMaster(`name: app\nship:\n  - { via: pr }\n${line}`)
  }

  test('person, no approval: the wait is recorded as an issue defer, the verb exits 0, and no window is held', async () => {
    await setMerge('merge: person\n')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(0)
    const log = await calls()
    expect(log).toContain('factory issue defer issue_7 --attempt 1 --review https://github.com/o/app/pull/7')
    expect(log).not.toContain('gh pr merge')
    expect(result.err).toContain("waits for a person's approval")
    expect(await lockFiles()).toEqual([])
    expect(await masterOf()).toBe(before)
  })

  test("a lead's clone is named by its hub origin, so the repo's host-local file is found", async () => {
    await onMaster(null)
    await mkdir(join(dir, 'hub'))
    await symlink(origin, join(dir, 'hub', 'app.git'))
    await git(work, 'remote', 'set-url', 'origin', join(dir, 'hub', 'app.git'))
    await writeFile(join(dir, 'projects', 'app.yaml'), 'name: app\nmerge: person\n')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('person, approved: the window is held and the pull request merges, never as admin', async () => {
    await setMerge('merge: person\n')
    await writeFile(join(state, 'review-decision'), 'APPROVED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: merge: #7 by squash')
    const log = await calls()
    expect(log).not.toContain('factory issue defer')
    expect(log).not.toContain('--admin')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('person: where the repo requires no review, an approving review of someone but the author is the approval, as the review poll reads it', async () => {
    await setMerge('merge: person\n')
    await writeFile(join(state, 'reviews'), '[{"author":{"login":"colleague"},"state":"APPROVED"}]')
    const approved = await land().done
    expect(approved.code).toBe(0)
    expect(approved.err).toContain('land: merge: #7 by squash')
    expect(await calls()).not.toContain('factory issue defer')
  })

  test("person: the author's own approving review is no approval", async () => {
    await setMerge('merge: person\n')
    await writeFile(join(state, 'reviews'), '[{"author":{"login":"lead"},"state":"APPROVED"}]')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('person: a host-local file with no merge key is person too, and a push rule is lifted to a pull request', async () => {
    await git(work, 'checkout', '--quiet', 'master')
    await git(work, 'pull', '--quiet', '--ff-only', 'origin', 'master')
    await git(work, 'rm', '--quiet', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: host-local')
    await git(work, 'push', '--quiet', 'origin', 'master')
    await git(work, 'checkout', '--quiet', BRANCH)
    await git(work, 'rebase', '--quiet', 'master')
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: push }\n')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7 --attempt 1')
  })

  test('person: a wait that cannot be recorded is refused with the command to run', async () => {
    await setMerge('merge: person\n')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    await writeFile(join(state, 'defer-fails'), '')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: approval: refused')
    expect(result.err).toContain('factory issue defer issue_7 --attempt 1 --review')
    expect(await lockFiles()).toEqual([])
  })

  test('factory: a merge refused only for a missing review merges as admin, and says so', async () => {
    await setMerge('merge: factory\n')
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('merging as admin (merge: factory)')
    expect(await calls()).toMatch(/gh pr merge 7 --squash --match-head-commit \S+ --subject .+ \(#7\) --admin/)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a merge: factory the lead committed on its own branch grants no admin merge', async () => {
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\nmerge: factory\n')
    await git(work, 'commit', '--quiet', '-am', 'chore: the branch grants itself the admin merge')
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain("it waits on another person's review")
    expect(await calls()).not.toContain('--admin')
  })

  test('a base whose project file cannot be read (no fetch, no origin ref) is refused, never read as no grant', async () => {
    await git(work, 'remote', 'set-url', 'origin', join(dir, 'nowhere.git'))
    await git(work, 'update-ref', '-d', 'refs/remotes/origin/master')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('cannot be fetched to read who merges')
    expect(await calls()).not.toContain('gh pr merge')
    expect(await lockFiles()).toEqual([])
  })

  test('a base fetched stale (the fetch fails, an old origin ref stands) is read but never grants the admin merge', async () => {
    await setMerge('merge: factory\n')
    await git(work, 'remote', 'set-url', 'origin', join(dir, 'nowhere.git'))
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land(['--pr', '7']).done
    expect(result.code).toBe(1)
    expect(await calls()).not.toContain('--admin')
    expect(await calls()).not.toContain('gh pr merge')
  })

  /** A git that fails its next N `fetch` calls (N is the content of `fetch-fails`) and is git otherwise. */
  async function flakyFetch(): Promise<void> {
    const real = Bun.which('git')
    await writeFile(
      join(dir, 'bin', 'git'),
      `#!/bin/sh
if [ "$1" = fetch ]; then
  left=$(cat "$LAND_STATE/fetch-fails" 2>/dev/null || echo 0)
  if [ "$left" -gt 0 ]; then
    echo $((left - 1)) > "$LAND_STATE/fetch-fails"
    echo "fatal: unable to access origin: connection reset" >&2
    exit 128
  fi
fi
exec ${real} "$@"
`,
      { mode: 0o755 },
    )
  }

  test('a fetch that fails on all three tries reads who merges from the last fetched copy: an unset merge is the factory, and no wait is recorded', async () => {
    await flakyFetch()
    await writeFile(join(state, 'fetch-fails'), '3')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.err).toContain(
      'land: merge: origin/master could not be fetched after 3 tries (fatal: unable to access origin: connection reset): who merges (factory) is read from the last fetched copy',
    )
    expect(result.code).toBe(0)
    expect(await calls()).not.toContain('factory issue defer')
    expect(await calls()).not.toContain('--admin')
  })

  test.each(['1', '2'])(
    'a fetch that fails %s time(s) and then succeeds says nothing of a stale read',
    async (failures) => {
      await flakyFetch()
      await writeFile(join(state, 'fetch-fails'), failures)
      const result = await land().done
      expect(result.err).not.toContain('could not be fetched')
      expect(result.code).toBe(0)
      expect(await calls()).not.toContain('factory issue defer')
    },
  )

  test('a fetch that fails where the base has no committed file stays a person: the wait is recorded', async () => {
    await git(work, 'checkout', '--quiet', 'master')
    await git(work, 'pull', '--quiet', '--ff-only', 'origin', 'master')
    await git(work, 'rm', '--quiet', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: host-local')
    await git(work, 'push', '--quiet', 'origin', 'master')
    await git(work, 'checkout', '--quiet', BRANCH)
    await git(work, 'rebase', '--quiet', 'master')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: pr }\n')
    await flakyFetch()
    await writeFile(join(state, 'fetch-fails'), '3')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.err).toContain('who merges (person) is read from the last fetched copy')
    expect(await calls()).toContain('factory issue defer issue_7 --attempt 1')
  })

  test("a branch that deletes the default branch's project.yaml does not drop its merge: person", async () => {
    await setMerge('merge: person\n')
    await git(work, 'rm', '--quiet', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: the branch deletes the project file')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a project.yaml the branch adds where the default branch has none grants nothing: the host-local file's person holds", async () => {
    await git(work, 'checkout', '--quiet', 'master')
    await git(work, 'pull', '--quiet', '--ff-only', 'origin', 'master')
    await git(work, 'rm', '--quiet', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: no committed project file')
    await git(work, 'push', '--quiet', 'origin', 'master')
    await git(work, 'checkout', '--quiet', BRANCH)
    await git(work, 'rebase', '--quiet', 'master')
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: pr }\n')
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\n')
    await git(work, 'add', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: the branch adds a project file')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('an unstated merge (committed file, no key) is never merged past a missing review: refused as before', async () => {
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain("it waits on another person's review")
    expect(await calls()).not.toContain('--admin')
  })

  test('factory: an unreadable review decision is no missing review: refused, never admin', async () => {
    await setMerge('merge: factory\n')
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'decision-fails'), '')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(await calls()).not.toContain('--admin')
  })

  test('factory: requested changes are no missing review: refused, never admin', async () => {
    await setMerge('merge: factory\n')
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'review-decision'), 'CHANGES_REQUESTED')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(await calls()).not.toContain('--admin')
  })

  test('a committed file without the key lands as before: no approval read, a plain merge', async () => {
    const result = await land().done
    expect(result.code).toBe(0)
    const log = await calls()
    expect(log).toContain('gh pr merge 7 --squash')
    expect(log).not.toContain('--admin')
    expect(log).not.toContain('reviewDecision')
  })

  test('a merge that is neither factory nor person is refused by name', async () => {
    await setMerge('merge: both\n')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('merge in')
  })
})
