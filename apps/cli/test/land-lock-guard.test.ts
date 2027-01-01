// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  COVERED,
  calls,
  git,
  land,
  locks,
  masterMoves,
  masterOf,
  sleepers,
  state,
  reviewReads,
  stderrSays,
  until,
  useLandWorld,
  work,
} from './land-support.ts'

/** `factory land` against a scratch repo (land-support.ts). A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)
useLandWorld()

describe('factory land', () => {
  test('a held merge lock is waited for, then the land goes on', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const before = await masterOf()
    const run = land([], {}, work, true)
    if (!run.observedStderr) throw new Error('stderr observation was not enabled')
    const reader = run.observedStderr.getReader()
    const decoder = new TextDecoder()
    let stderr = ''
    const waiting = `merge lock for app: place 1 in line, the window is held by pid ${holder.pid}`
    while (!stderr.includes(waiting)) {
      const chunk = await reader.read()
      if (chunk.done) break
      stderr += decoder.decode(chunk.value, { stream: true })
    }
    reader.releaseLock()
    expect(stderr).toContain(waiting)
    expect(run.proc.exitCode).toBeNull()
    expect(await masterOf()).toBe(before)
    holder.kill()
    const result = await run.done
    expect(result.code).toBe(0)
    expect(result.err).toContain('merge lock for app: got the window at ')
    expect(await masterOf()).not.toBe(before)
  })

  test('a conflict with master is refused before the window is asked for, with the lock still held by another', async () => {
    await masterMoves('feature.txt', 'theirs\n')
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: rebase: refused: the rebase onto origin/master stopped on a conflict')
    expect(result.err).not.toContain('lock: holding')
    expect(await masterOf()).toBe(before)
  })

  test('a conflict where CI waits names only the tests of the resolution, not the whole check', async () => {
    await masterMoves('feature.txt', 'theirs\n')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('stopped on a conflict')
    expect(result.err).toContain('land: next: ')
    expect(result.err).toContain('run only the tests of the files the resolution changed, then factory land again')
    expect(result.err).not.toContain("run the repo's check")
  })

  test('a conflict under --no-ci still names the repo check, the only check that runs', async () => {
    await masterMoves('feature.txt', 'theirs\n')
    const result = await land(['--no-ci']).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('stopped on a conflict')
    expect(result.err).toContain("resolve the conflict, run the repo's check, then factory land again")
    expect(result.err).not.toContain('run only the tests of the files')
  })

  test('master moving under a wait for the window: a clean move is rebased onto, a conflict ends the wait at once', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land([], { FACTORY_LAND_REBASE_POLL_MS: '0' }, work, true)
    await stderrSays(run, 'place 1 in line')
    const before = await reviewReads()
    await masterMoves('second.txt', 'second\n')
    await until(async () => (await reviewReads()) > before)
    expect(run.proc.exitCode).toBeNull()
    await masterMoves('feature.txt', 'theirs\n')
    const result = await run.done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: rebase: onto origin/master')
    expect(result.err).toContain('land: rebase: refused: the rebase onto origin/master stopped on a conflict')
    expect(result.err).not.toContain('lock: holding')
  })

  test('a rebase during the wait that leaves the range without a review ends the wait, the window never held', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land([], { FACTORY_LAND_REBASE_POLL_MS: '0' }, work, true)
    await stderrSays(run, 'place 1 in line')
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[{"sha":"abc1234def","subject":"feat: the feature","required":"standard","reason":"stale"}],"uncovered":["abc1234def"],"state":"uncovered"}',
    )
    await masterMoves('second.txt', 'second\n')
    const result = await run.done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused: 1 commit(s) need a review: abc1234 (standard, stale)')
    expect(result.err).toContain('--thread factory-7-rebase')
    expect(result.err).not.toContain('lock: holding')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a failed review read during the wait is a blip: the wait goes on and the window checks again', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land([], { FACTORY_LAND_REBASE_POLL_MS: '0' }, work, true)
    await stderrSays(run, 'place 1 in line')
    const before = await reviewReads()
    await writeFile(join(state, 'covered'), 'not json')
    await masterMoves('second.txt', 'second\n')
    // read again and again with master standing still: a failed read leaves the new range unchecked
    await until(async () => (await reviewReads()) >= before + 2)
    expect(run.proc.exitCode).toBeNull()
    await writeFile(join(state, 'covered'), COVERED)
    holder.kill()
    expect((await run.done).code).toBe(0)
  })

  test('a clean move of master during the wait is landed on top of', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land([], { FACTORY_LAND_REBASE_POLL_MS: '0' }, work, true)
    await stderrSays(run, 'place 1 in line')
    const before = await reviewReads()
    await masterMoves('second.txt', 'second\n')
    await until(async () => (await reviewReads()) > before)
    holder.kill()
    const result = await run.done
    expect(result.code).toBe(0)
    expect(await git(work, 'log', '-1', '--format=%s', 'HEAD~1')).toBe('chore: second.txt')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a held lock past the wait is exit 75 and nothing moves', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const before = await masterOf()
    const result = await land([], { FACTORY_MERGE_LOCK_WAIT_MS: '100' }).done
    expect(result.code).toBe(75)
    expect(await masterOf()).toBe(before)
  })

  test('red CI is refused with the failing check, and nothing is merged', async () => {
    await writeFile(
      join(state, 'checks'),
      '[{"name":"unit","bucket":"fail","link":"https://ci/9"},{"name":"lint","bucket":"pass"}]',
    )
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: CI on')
    expect(result.err).toContain('unit fail (https://ci/9)')
    expect(await masterOf()).toBe(before)
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a head that never gets a check is refused, never merged', async () => {
    await writeFile(join(state, 'checks'), '[]')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '200' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: no CI check on')
    expect(result.err).toContain('factory land --no-ci')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a repo's ciWorkflow names the workflow whose run is the CI of the head", async () => {
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\nciWorkflow: build.yml\n')
    await git(work, 'add', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: name the CI workflow')
    // the fake answers every workflow but ci.yml from head-other-runs: a red one there is build.yml's run
    await writeFile(
      join(state, 'head-other-runs'),
      '[{"status":"completed","conclusion":"failure","url":"https://github.com/o/app/actions/runs/9"}]',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('finished failure')
    expect(await calls()).toContain('--workflow build.yml')
    expect(await calls()).not.toContain('--workflow ci.yml')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a ciWorkflow that is no workflow file name is refused before anything is read', async () => {
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\nciWorkflow: build\n')
    await git(work, 'add', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: a bad CI workflow name')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('ciWorkflow in')
    expect(await calls()).not.toContain('gh run list')
  })

  test("a repo's make merge-guard is told the same CI workflow name", async () => {
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\nciWorkflow: build.yml\n')
    await writeFile(join(work, 'Makefile'), 'merge-guard:\n\t@echo guard-workflow=$$MERGE_GUARD_WORKFLOW\n')
    await git(work, 'add', 'project.yaml', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: name the CI workflow')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('guard-workflow=build.yml')
  })

  test("the repo's make merge-guard runs, its output goes to stderr and stdout keeps the landed commits alone", async () => {
    await writeFile(join(work, 'Makefile'), 'merge-guard:\n\t@echo guard-clear\n')
    await git(work, 'add', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: a guard')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('guard-clear')
    expect(result.err).toContain('land: guard: make merge-guard is clear')
    expect(result.out).not.toContain('guard-clear')
    expect(result.out).toMatch(/^( {2}[0-9a-f]+ [^\n]+\n)+$/)
  })

  test('a merge-guard whose prerequisite is missing is refused, never skipped', async () => {
    await writeFile(join(work, 'Makefile'), 'merge-guard: merge-guard.stamp\n\t@echo guard-clear\n')
    await git(work, 'add', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: a broken guard')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: guard: refused: make merge-guard refused')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('an included merge-guard whose prerequisite is missing is refused, never skipped', async () => {
    await writeFile(join(work, 'Makefile'), 'include ci.mk\n')
    await writeFile(join(work, 'ci.mk'), 'merge-guard: merge-guard.stamp\n\t@echo guard-clear\n')
    await git(work, 'add', 'Makefile', 'ci.mk')
    await git(work, 'commit', '--quiet', '-m', 'chore: an included guard')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: guard: refused: make -n merge-guard failed')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a GNUmakefile's merge-guard runs, and it shadows a Makefile without one", async () => {
    await writeFile(join(work, 'GNUmakefile'), 'merge-guard:\n\t@echo gnu-guard-clear\n')
    await writeFile(join(work, 'Makefile'), 'check:\n\t@true\n')
    await git(work, 'add', 'GNUmakefile', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: a GNUmakefile guard')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('gnu-guard-clear')
    expect(result.err).toContain('land: guard: make merge-guard is clear')
  })

  test('a merge-guard from an sinclude file runs', async () => {
    await writeFile(join(work, 'Makefile'), 'sinclude ci.mk\n')
    await writeFile(join(work, 'ci.mk'), 'merge-guard:\n\t@echo guard-clear\n')
    await git(work, 'add', 'Makefile', 'ci.mk')
    await git(work, 'commit', '--quiet', '-m', 'chore: an sincluded guard')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('guard-clear')
    expect(result.err).toContain('land: guard: make merge-guard is clear')
  })

  test('an included Makefile that defines no merge-guard falls back to the rule held here', async () => {
    await writeFile(join(work, 'Makefile'), 'include ci.mk\n')
    await writeFile(join(work, 'ci.mk'), 'check:\n\t@true\n')
    await git(work, 'add', 'Makefile', 'ci.mk')
    await git(work, 'commit', '--quiet', '-m', 'chore: an include without a guard')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: guard: contains the default branch')
  })
})
