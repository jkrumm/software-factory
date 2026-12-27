// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BRANCH,
  git,
  land,
  locks,
  masterMoves,
  onMaster,
  origin,
  sleepers,
  state,
  stderrSays,
  useLandWorld,
  work,
} from './land-support.ts'

/** A change already green takes its place in the merge line with no run of its rebased head (NL86). */
setDefaultTimeout(120_000)
useLandWorld()

const ON_GREEN = 'land: line: on the green run https://github.com/o/app/actions/runs/1 of'
const set = (name: string, text: string) => writeFile(join(state, name), text)
const branchOnOrigin = () => git(origin, 'rev-parse', `refs/heads/${BRANCH}`)
/** Whether the head was pushed, and its CI waited for, before the merge window was held. */
const provenBeforeTheLine = (err: string) => {
  const window = err.indexOf('lock: holding')
  const push = err.indexOf('land: push: ')
  return !err.includes(ON_GREEN) && push >= 0 && (window < 0 || push < window)
}

/** Commits on the work tree and publishes it, as a land that went before did. */
async function publish(file: string, text: string): Promise<void> {
  await mkdir(join(work, file, '..'), { recursive: true })
  await writeFile(join(work, file), text)
  await git(work, 'add', '.')
  await git(work, 'commit', '--quiet', '-m', `feat: ${file}`)
  await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
}

describe('factory land on a change already green', () => {
  test('a clean rebase is neither pushed nor waited for before the line: the window pushes it and runs it once', async () => {
    const green = await branchOnOrigin()
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain(`${ON_GREEN} ${green.slice(0, 7)}`)
    const window = result.err.indexOf('lock: holding')
    expect(result.err.indexOf('land: push: ')).toBeGreaterThan(window)
    expect(result.err.indexOf('land: ci: ')).toBeGreaterThan(window)
    expect(result.err.match(/land: ci: green on [0-9a-f]+ \(/g)).toHaveLength(1)
  })

  test('a default branch that moves during the wait rebases the branch and pushes nothing', async () => {
    const green = await branchOnOrigin()
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land([], { FACTORY_LAND_REBASE_POLL_MS: '20' }, work, true)
    await stderrSays(run, 'place 1 in line')
    await masterMoves('later.txt', 'later\n')
    const old = await git(work, 'rev-parse', 'HEAD')
    while ((await git(work, 'rev-parse', 'HEAD')) === old) await Bun.sleep(20)
    expect(await branchOnOrigin()).toBe(green)
    holder.kill()
    expect((await run.done).code).toBe(0)
  })

  test('changed content is pushed and proven before the line', async () => {
    await writeFile(join(work, 'feature.txt'), 'two\n')
    await git(work, 'commit', '--quiet', '-am', 'fix: the feature')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(provenBeforeTheLine(result.err)).toBe(true)
  })

  test('a conflict resolved by hand is proven before the line', async () => {
    await masterMoves('feature.txt', 'theirs\n')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'rebase', '--quiet', 'origin/master').catch(async () => {
      await writeFile(join(work, 'feature.txt'), 'one\ntheirs\n')
      await git(work, 'add', '.')
      await git(work, '-c', 'core.editor=true', 'rebase', '--continue')
    })
    const result = await land().done
    expect(result.code).toBe(0)
    expect(provenBeforeTheLine(result.err)).toBe(true)
  })

  test('a renumbered migration is proven before the line', async () => {
    await onMaster('name: app\nship:\n  - { via: pr }\n# moved\n')
    await writeFile(
      join(work, 'Makefile'),
      'check:\n\t@true\nmerge-renumber:\n\t@test ! -e m/0001_a.sql || echo "m/0001_a.sql m/0002_a.sql"\n',
    )
    await publish('m/0001_a.sql', 'select 1;\n')
    await masterMoves('later.txt', 'later\n')
    const result = await land().done
    expect(result.err).toContain('renamed 0001_a.sql to 0002_a.sql')
    expect(provenBeforeTheLine(result.err)).toBe(true)
  })

  test('an edit made during the wait survives the next rebase of a renumbered migration, and the land refuses', async () => {
    await onMaster('name: app\nship:\n  - { via: pr }\n# moved\n')
    await writeFile(
      join(work, 'Makefile'),
      'check:\n\t@true\nmerge-renumber:\n\t@test ! -e m/0001_a.sql || echo "m/0001_a.sql m/0002_a.sql"\n',
    )
    await publish('m/0001_a.sql', 'select 1;\n')
    await masterMoves('later.txt', 'later\n')
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land([], { FACTORY_LAND_REBASE_POLL_MS: '20' }, work, true)
    await stderrSays(run, 'place 1 in line')
    await writeFile(join(work, 'feature.txt'), 'edited while waiting\n')
    await masterMoves('latest.txt', 'latest\n')
    const result = await run.done
    holder.kill()
    expect(await Bun.file(join(work, 'feature.txt')).text()).toBe('edited while waiting\n')
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: rebase: refused: the worktree has uncommitted changes: feature.txt')
  })

  test('a red last run is proven before the line', async () => {
    await set(
      'head-runs',
      '[{"status":"completed","conclusion":"failure","url":"https://github.com/o/app/actions/runs/1"}]',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).not.toContain(ON_GREEN)
    expect(result.err).not.toContain('lock: holding')
    expect(result.err).toContain('land: push: ')
  })

  test("a project merged on a person's approval pushes before the line, since a later push could dismiss it", async () => {
    await onMaster('name: app\nmerge: person\nship:\n  - { via: pr }\n')
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    await masterMoves('later.txt', 'later\n')
    await set('review-decision', 'APPROVED')
    const result = await land().done
    expect(provenBeforeTheLine(result.err)).toBe(true)
  })

  test('nothing merges on a red run in the window', async () => {
    const first = await branchOnOrigin()
    // green for the pushed head, red for any other one
    const gh = join(state, '..', 'bin', 'gh')
    const fake = await Bun.file(gh).text()
    await writeFile(
      gh,
      fake.replace(
        '"pr checks")',
        `"pr checks") [ "$(git --git-dir="$LAND_ORIGIN" rev-parse "refs/heads/$LAND_BRANCH")" = "${first}" ] || { echo '[{"name":"ci","bucket":"fail"}]'; exit 0; };`,
      ),
    )
    const master = await git(origin, 'rev-parse', 'refs/heads/master')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain(ON_GREEN)
    expect(result.err).toContain('land: ci: refused')
    expect(await git(origin, 'rev-parse', 'refs/heads/master')).toBe(master)
  })
})
