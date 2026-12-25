import { expect, test } from 'bun:test'
import { gitMainCheckouts } from '../../src/adapters/quality/main-checkouts.ts'
import type { Run } from '../../src/adapters/process.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { ok } from '../../src/kernel/result.ts'

/** A git on `master` with a clean tree; `reads` counts the looks that reached it (one `status` each). */
function fakeGit() {
  const git = { reads: 0, broken: false }
  const run: Run = async (command) => {
    if (command.includes('status')) {
      git.reads++
      return { exitCode: git.broken ? 128 : 0, stdout: '' }
    }
    return { exitCode: 0, stdout: command.includes('refs/remotes/origin/HEAD') ? 'origin/master\n' : 'master\n' }
  }
  return { git, run }
}

const repos = { locate: async (repo: string) => ok(`/repos/${repo}`) }

test('a good read answers for a minute, a failed one is not kept', async () => {
  const clock = fixedClock('2026-12-25T10:00:00Z')
  const { git, run } = fakeGit()
  const checkouts = gitMainCheckouts(repos, clock, { keepMs: 60_000, run })
  const clean = ok({ branch: 'master', defaultBranch: 'master', dirty: [] })

  for (let look = 0; look < 6; look++) {
    expect(await checkouts.look('a')).toEqual(clean)
    clock.advance(10_000)
  }
  expect(git.reads).toBe(1)

  expect(await checkouts.look('a')).toEqual(clean)
  expect(git.reads).toBe(2)

  git.broken = true
  expect((await checkouts.look('b')).ok).toBe(false)
  git.broken = false
  expect(await checkouts.look('b')).toEqual(clean)
  expect(git.reads).toBe(4)
})
