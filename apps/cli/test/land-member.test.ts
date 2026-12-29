// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { BRANCH, calls, dir, git, land, masterOf, onMaster, state, useLandWorld, work } from './land-support.ts'

/** `factory land` in a member of a home project (land-support.ts): the home checkout is the scratch directory around the clone. */
setDefaultTimeout(60_000)
useLandWorld()

/** A member with no committed project file, listed by the home project's host-local file, on a forge that wants a review. */
async function member(policy = 'merge: person, dependabot: factory'): Promise<void> {
  await onMaster(null)
  await mkdir(join(dir, '.git'))
  const home = basename(dir)
  await writeFile(
    join(dir, 'projects', `${home}.yaml`),
    `apiVersion: factory/v2\nname: ${home}\nmembers:\n  - { path: work, ${policy} }\n`,
  )
  await writeFile(join(state, 'merge-refused'), '')
  await writeFile(join(state, 'admin-ok'), '')
  await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
}

const openedBy = (login: string) => writeFile(join(state, 'pr-author'), login)

describe("factory land in a member of a home project follows the home project's members entry", () => {
  test('a pull request authored by app/dependabot is admin-merged on green CI', async () => {
    await member()
    await openedBy('app/dependabot')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('merging as admin (merge: factory)')
    expect(await calls()).toContain('--admin')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('any other author waits for approval', async () => {
    await member()
    await openedBy('colleague')
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7')
    expect(await calls()).not.toContain('gh pr merge')
    expect(await masterOf()).toBe(before)
  })

  test('a branch merely named like a Dependabot branch gets no admin merge', async () => {
    await member()
    const branch = 'dependabot/npm_and_yarn/zod-4.1.1'
    await git(work, 'branch', '-m', BRANCH, branch)
    await git(work, 'push', '--quiet', 'origin', branch)
    await openedBy('colleague')
    const before = await masterOf()
    const result = await land([], { LAND_BRANCH: branch }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain("merges on a person's approval")
    expect(await calls()).not.toContain('gh pr merge')
    expect(await masterOf()).toBe(before)
  })

  test('the member takes no --no-ci past a red head', async () => {
    await member()
    await openedBy('app/dependabot')
    const result = await land(['--no-ci']).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('green CI only')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a member's own host-local file wins over the home project's entry", async () => {
    await member()
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nmerge: person\n')
    await openedBy('app/dependabot')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7')
    expect(await calls()).not.toContain('--admin')
  })
})
