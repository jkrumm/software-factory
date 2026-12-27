// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BRANCH, calls, git, land, masterOf, onMaster, state, useLandWorld, work } from './land-support.ts'

/** `factory land` of a repo that states `ship: via push` and `merge: person`, so its change takes a pull request (a person's approval merges). */
setDefaultTimeout(60_000)
useLandWorld()

const PUSH_PERSON = 'name: app\nmerge: person\nship:\n  - { via: push }\n'
const FAST = { FACTORY_LAND_NO_RUN_MS: '200', FACTORY_LAND_POLL_MS: '10' }

describe('factory land of a push-declared repo', () => {
  test('with no workflow file on the head, no CI run is owed: the approved pull request lands', async () => {
    await onMaster(PUSH_PERSON)
    await writeFile(join(state, 'review-decision'), 'APPROVED')
    await writeFile(join(state, 'checks'), '[]')
    await writeFile(join(state, 'head-runs'), '[]')
    const result = await land([], FAST).done
    expect(result.err).toContain('land: ci: none owed on')
    expect(result.err).not.toContain('no run of ci.yml')
    expect(result.code).toBe(0)
    expect(await calls()).toContain('gh pr merge')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a red check of another service still refuses it, never merged', async () => {
    await onMaster(PUSH_PERSON)
    await writeFile(join(state, 'review-decision'), 'APPROVED')
    await writeFile(join(state, 'checks'), '[{"name":"Vercel","bucket":"fail","link":"https://vercel.com/o/app"}]')
    await writeFile(join(state, 'head-runs'), '[]')
    const result = await land([], FAST).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: CI on')
    expect(result.err).toContain('is red')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a branch that deletes the base's workflow file still owes its CI run: refused early, never merged", async () => {
    await git(work, 'checkout', '--quiet', 'master')
    await git(work, 'pull', '--quiet', '--ff-only', 'origin', 'master')
    await mkdir(join(work, '.github', 'workflows'), { recursive: true })
    await writeFile(join(work, '.github', 'workflows', 'ci.yml'), 'name: CI\n')
    await writeFile(join(work, 'project.yaml'), PUSH_PERSON)
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'chore: project and ci on master')
    await git(work, 'push', '--quiet', 'origin', 'master')
    await git(work, 'checkout', '--quiet', BRANCH)
    await git(work, 'rebase', '--quiet', 'master')
    await git(work, 'rm', '--quiet', '-r', '.github')
    await git(work, 'commit', '--quiet', '-m', 'ci: drop the workflow')
    await writeFile(join(state, 'review-decision'), 'APPROVED')
    await writeFile(join(state, 'checks'), '[{"name":"Vercel","bucket":"pass","link":"https://vercel.com/o/app"}]')
    await writeFile(join(state, 'head-runs'), '[]')
    const result = await land([], FAST).done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: ci: refused: no run of ci\.yml on [0-9a-f]{7}/)
    expect(result.err).toContain('restore ci.yml on this branch')
    expect(result.err).not.toContain('none owed')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a workflow file on the head still owes its CI run: no run is refused early, never merged', async () => {
    await onMaster(PUSH_PERSON)
    await mkdir(join(work, '.github', 'workflows'), { recursive: true })
    await writeFile(join(work, '.github', 'workflows', 'ci.yml'), 'name: CI\n')
    await git(work, 'add', '.github')
    await git(work, 'commit', '--quiet', '-m', 'ci: workflow')
    await writeFile(join(state, 'review-decision'), 'APPROVED')
    await writeFile(join(state, 'checks'), '[{"name":"Vercel","bucket":"pass","link":"https://vercel.com/o/app"}]')
    await writeFile(join(state, 'head-runs'), '[]')
    const result = await land([], FAST).done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: ci: refused: no run of ci\.yml on [0-9a-f]{7}/)
    expect(result.err).not.toContain('none owed')
    expect(await calls()).not.toContain('gh pr merge')
  })
})
