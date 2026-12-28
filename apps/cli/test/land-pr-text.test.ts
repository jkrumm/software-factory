// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BRANCH, calls, git, land, state, useLandWorld, work } from './land-support.ts'

/** `factory land` of an amended single commit: the open pull request takes the new commit's text, unless its text was edited. */
setDefaultTimeout(60_000)
useLandWorld()

const FIRST = { subject: 'feat: the feature', body: 'The first body.' }

/** The branch's one commit is set to `FIRST` and pushed, and the open pull request holds the given text. */
async function openPullRequest(title: string, body: string): Promise<void> {
  await git(work, 'commit', '--quiet', '--amend', '-m', FIRST.subject, '-m', FIRST.body)
  await git(work, 'push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${BRANCH}`)
  await writeFile(join(state, 'pr-title'), title)
  await writeFile(join(state, 'pr-body'), body)
}

const amendTo = (subject: string, body: string) => git(work, 'commit', '--quiet', '--amend', '-m', subject, '-m', body)
const prText = async () => ({
  title: await readFile(join(state, 'pr-title'), 'utf8'),
  body: await readFile(join(state, 'pr-body'), 'utf8'),
})

describe('factory land of an amended single commit on an open pull request', () => {
  test("the pull request takes the new subject and body while it still holds the replaced commit's text", async () => {
    await openPullRequest(FIRST.subject, FIRST.body)
    await amendTo('feat: the new subject', 'The new body.')
    const result = await land().done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    expect(await prText()).toEqual({ title: 'feat: the new subject', body: 'The new body.' })
  })

  test("an authored commit rewritten beneath land's row-move commit takes the new text", async () => {
    await openPullRequest(FIRST.subject, FIRST.body)
    // the open pull request's head is land's row-move commit on top of the authored one, which is then rewritten under it
    await git(work, 'commit', '--quiet', '--allow-empty', '-m', 'docs: move row x to done')
    await git(work, 'push', '--quiet', 'origin', `HEAD:refs/heads/${BRANCH}`)
    await git(work, 'reset', '--quiet', '--hard', 'HEAD~1')
    await amendTo('feat: the new subject', 'The new body.')
    await git(work, 'commit', '--quiet', '--allow-empty', '-m', 'docs: move row x to done')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await prText()).toEqual({ title: 'feat: the new subject', body: 'The new body.' })
  })

  test('a title or body edited by hand is kept', async () => {
    await openPullRequest('Hand-written title', 'Written by hand.')
    await amendTo('feat: the new subject', 'The new body.')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await prText()).toEqual({ title: 'Hand-written title', body: 'Written by hand.' })
    expect(await calls()).not.toContain('gh pr edit')
  })
})
