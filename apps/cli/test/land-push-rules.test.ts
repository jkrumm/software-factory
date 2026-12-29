// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BRANCH,
  FAKE_SSH,
  calls,
  dir,
  git,
  land,
  locks,
  masterMoves,
  masterOf,
  onMaster,
  sleepers,
  state,
  useLandWorld,
  work,
} from './land-support.ts'

/** `factory land` against a scratch repo (land-support.ts). A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)
useLandWorld()

/** origin as GitHub spells it, served from the scratch repo: the land's env carries the fake ssh that serves it. */
async function onGitHubOrigin(): Promise<Record<string, string>> {
  const ssh = join(dir, 'bin', 'fake-ssh')
  await writeFile(ssh, FAKE_SSH)
  await chmod(ssh, 0o755)
  await git(work, 'remote', 'set-url', 'origin', 'git@github.com:o/app.git')
  return { GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: 'simple' }
}

describe('factory land', () => {
  test('a repo whose project file is host-local lands by pull request, as the file in FACTORY_PROJECTS_DIR says', async () => {
    await onMaster(null)
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: pr }\n')
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.err).toContain('land: pr: opened #7')
    expect(result.code).toBe(0)
  })

  test('a worktree outside .claude/worktrees (the wtp layout) is named by its main checkout, so its host-local file is read', async () => {
    await onMaster(null)
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: pr }\n')
    await writeFile(join(state, 'no-pr'), '')
    const elsewhere = join(dir, 'wtp', 'work-factory-7-1')
    await git(work, 'checkout', '--quiet', '--detach')
    await git(work, 'worktree', 'add', '--quiet', elsewhere, BRANCH)
    const result = await land([], {}, elsewhere).done
    expect(result.err).toContain('land: pr: opened #7')
    expect(result.code).toBe(0)
  })

  test('a relative FACTORY_PROJECTS_DIR is refused by name, as the server refuses it', async () => {
    await onMaster(null)
    const result = await land([], { FACTORY_PROJECTS_DIR: 'projects' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('FACTORY_PROJECTS_DIR must be an absolute path, got: projects')
  })

  test('a gh failure is not "no pull request": it names gh stderr and GH_CONFIG_DIR first', async () => {
    await writeFile(join(state, 'gh-fail'), '')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain(
      'land: pr: refused: gh could not read the pull request for factory/7-1: GraphQL: Could not resolve to a Repository',
    )
    expect(result.err).toContain('check the gh account first')
    expect(result.err).toContain('GH_CONFIG_DIR')
    expect(result.err).not.toContain('no pull request for')
  })

  test('a first read that fails on the network is tried again and the land merges', async () => {
    await writeFile(join(state, 'blip-first'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('gh pr merge 7')
  })

  test('a 401 is no passing failure: refused at once, with no second read', async () => {
    await writeFile(join(state, 'unauthorized'), '')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('HTTP 401: Bad credentials')
    expect((await calls()).split('\n').filter((line) => line.startsWith('gh pr view'))).toHaveLength(1)
  })

  test('a merge GitHub answers with 502, and did not make, is asked once more', async () => {
    await writeFile(join(state, 'merge-blip'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('by squash, on a second try')
  })

  test('a gh failure while CI is polled is named once, the poll goes on and the land merges', async () => {
    await writeFile(join(state, 'blip'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('gh could not read the pull request for #7: dial tcp: i/o timeout')
    expect(result.err).toContain('polling again')
    expect(await calls()).toContain('gh pr merge 7')
  })

  test('a gh failure past the no-check bound is not read as "no CI check": the poll goes on', async () => {
    await writeFile(join(state, 'blip'), '')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '0' }).done
    expect(result.err).not.toContain('no CI check')
    expect(result.code).toBe(0)
  })

  test('a blip that comes back after a good read is named again, cause and "polling again" included', async () => {
    await writeFile(join(state, 'blip-twice'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err.split('dial tcp: i/o timeout; polling again').length - 1).toBe(2)
    expect(await calls()).toContain('gh pr merge 7')
  })

  test('a failed checks read with no JSON is named and polled again, not read as no CI check', async () => {
    await writeFile(join(state, 'checks-blip'), '')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '0' }).done
    expect(result.code).toBe(0)
    expect(result.err).toContain('gh could not read the checks on')
    expect(result.err).toContain('dial tcp: i/o timeout; polling again')
    expect(result.err).toContain('the checks on')
    expect(result.err).toContain('not read yet')
    expect(result.err).not.toContain('no check yet')
    expect(result.err).not.toContain('no CI check')
    expect(await calls()).toContain('gh pr merge 7')
  })

  test('gh saying no checks reported is no CI check, not a blip: refused once the bound passes', async () => {
    await writeFile(join(state, 'checks-none'), '')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '200' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: no CI check on')
    expect(result.err).not.toContain('could not read the checks')
  })

  test('gh printing no checks reported on stdout is no CI check too', async () => {
    await writeFile(join(state, 'checks-none-out'), '')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '200' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: no CI check on')
    expect(result.err).not.toContain('could not read the checks')
  })

  test('a repo that ships by push refuses an unreviewed range before the window is asked for', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[],"uncovered":["abc1234def"],"state":"uncovered"}',
    )
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
    expect(result.err).not.toContain('lock: holding')
    expect(await masterOf()).toBe(before)
  })

  test('a repo that ships by push lands by pushing to the default branch, with no CI wait and no merge', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
    expect(result.err).toContain('land: push:')
    expect(await calls()).not.toContain('gh pr')
  })

  test("a ship: push the branch commits grants nothing: the default branch's pr holds, so the branch lands by pull request", async () => {
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: push }\n')
    await git(work, 'commit', '--quiet', '-am', 'chore: the branch asks to push')
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: pr: opened #7')
    expect(result.err).not.toContain('to origin master')
  })

  test('a commit an open important finding blocks names the redesign thread for a thread at its cap', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[{"sha":"c","required":"standard","coveredBy":null,"reason":"open-important"}],"uncovered":["c"]}',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(
      /land: next: \/review [0-9a-f]{40}\.\.HEAD --thread \S+ --min standard, then factory land again; if the thread answers needs-human/,
    )
    expect(result.err).toMatch(/--thread \S+-redesign --min standard/)
  })

  test('a range after a landed one is reviewed on a thread of its own', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    expect((await land().done).code).toBe(0)
    await writeFile(join(work, 'fix.txt'), 'fix\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'fix: forward')
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[{"sha":"c","required":"standard","coveredBy":null}],"uncovered":["c"]}',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: next: \/review [0-9a-f]{40}\.\.HEAD --thread factory-7-ship2 --min standard,/)
  })

  test('a push repo whose rebase moved the head refuses it when the rebased head fails its check, before the push', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await masterMoves('.fail-check', 'broken\n')
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('make check exited')
    expect(result.err).not.toContain('land: push:')
    expect(await masterOf()).toBe(before)
  })

  test('a rerun after a failed check on the rebased head checks it again, though the head no longer moves', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await masterMoves('.fail-check', 'broken\n')
    const before = await masterOf()
    expect((await land().done).code).toBe(1)
    const head = await git(work, 'rev-parse', 'HEAD')
    const again = await land().done
    expect(again.err).toContain('check: make check on the rebased head (an earlier run owed its check)')
    expect(again.err).toContain('make check exited')
    expect(again.code).toBe(1)
    expect(await git(work, 'rev-parse', 'HEAD')).toBe(head)
    expect(await masterOf()).toBe(before)
  })

  test('a push repo with no Makefile gate runs each step of its checks.full, and a red step refuses', async () => {
    const npm = join(dir, 'bin', 'npm')
    await writeFile(npm, '#!/bin/sh\n[ "$1" = run ] && shift\nexec bun run "$@"\n')
    await chmod(npm, 0o755)
    await onMaster(
      'name: app\nship:\n  - { via: push }\nchecks: { fast: npm test, full: npm run typecheck && npm test }\n',
    )
    await writeFile(
      join(work, 'package.json'),
      '{"scripts":{"typecheck":"echo typed","test":"test ! -e .fail-check"}}\n',
    )
    await git(work, 'add', 'package.json')
    await git(work, 'commit', '--quiet', '-m', 'chore: package scripts')
    await masterMoves('.fail-check', 'broken\n')
    const before = await masterOf()
    const result = await land().done
    expect(result.err).toContain('check: npm run typecheck && npm test on the rebased head')
    expect(result.err).toContain('npm test exited')
    expect(await calls()).toContain('factory slot run --name app typecheck -- npm run typecheck')
    expect(result.code).toBe(1)
    expect(await masterOf()).toBe(before)
  })

  test('a push repo whose rebase moved the head lands it when the rebased head passes its check', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await masterMoves('other2.txt', 'two\n')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('check: make check on the rebased head')
    expect(result.err).toContain('land: push:')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  const TIERED = 'name: app\nship:\n  - { via: push }\nchecks: { fast: make check-fast, full: make check, ci: true }\n'

  /** A check-fast that passes beside a full check that `.fail-check` fails. */
  async function fastTierOnBranch(): Promise<void> {
    const makefile = join(work, 'Makefile')
    await writeFile(makefile, `${await readFile(makefile, 'utf8')}check-fast:\n\t@echo fast\n`)
    await git(work, 'commit', '--quiet', '-am', 'chore: fast tier')
  }

  test('a push repo whose CI runs the full gate checks a moved head with its fast tier and names it', async () => {
    await onMaster(TIERED)
    await workflowOnMaster('ci')
    await fastTierOnBranch()
    await masterMoves('.fail-check', 'broken\n')
    const result = await land().done
    expect(result.err).toContain(
      'check: make check-fast on the rebased head (a rebase moved the head; the fast tier: CI runs make check on the push)',
    )
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a push repo with checks.ci but no CI workflow file checks a moved head with its full gate', async () => {
    await onMaster(TIERED)
    await fastTierOnBranch()
    await masterMoves('.fail-check', 'broken\n')
    const before = await masterOf()
    const result = await land().done
    expect(result.err).toContain('check: make check on the rebased head')
    expect(result.code).toBe(1)
    expect(await masterOf()).toBe(before)
  })

  test("a checks.ci only the branch's project.yaml states leaves a moved head on the full gate", async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await workflowOnMaster('ci')
    await writeFile(join(work, 'project.yaml'), TIERED)
    await git(work, 'commit', '--quiet', '-am', 'chore: the branch asks for the fast tier')
    await fastTierOnBranch()
    await masterMoves('.fail-check', 'broken\n')
    const before = await masterOf()
    const result = await land().done
    expect(result.err).toContain('check: make check on the rebased head')
    expect(result.code).toBe(1)
    expect(await masterOf()).toBe(before)
  })

  test('a push repo with checks.ci checks a moved head with its full gate when it lands on another branch', async () => {
    await onMaster(TIERED)
    await workflowOnMaster('ci')
    await git(work, 'push', '--quiet', 'origin', 'master:maintenance')
    await fastTierOnBranch()
    await git(join(dir, 'other'), 'pull', '--quiet', '--rebase', 'origin', 'master')
    await writeFile(join(join(dir, 'other'), '.fail-check'), 'broken\n')
    await git(join(dir, 'other'), 'add', '.')
    await git(join(dir, 'other'), 'commit', '--quiet', '-m', 'chore: maintenance moves')
    await git(join(dir, 'other'), 'push', '--quiet', 'origin', 'HEAD:maintenance')
    const result = await land(['--base', 'maintenance']).done
    expect(result.err).toContain('check: make check on the rebased head')
    expect(result.code).toBe(1)
  })

  test('a push repo with checks.ci runs the full gate under --no-ci', async () => {
    await onMaster(TIERED)
    await workflowOnMaster('ci')
    await fastTierOnBranch()
    await masterMoves('other2.txt', 'two\n')
    const result = await land(['--no-ci']).done
    expect(result.err).toContain('check: make check on the rebased head (--no-ci)')
    expect(result.code).toBe(0)
  })

  test('a push repo refuses to push onto a default branch whose last CI run is red, and --allow-red lands it', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    const env = await onGitHubOrigin()
    await writeFile(
      join(state, 'master-runs'),
      '[{"status":"completed","conclusion":"failure","url":"https://ci/red"}]',
    )
    const before = await masterOf()
    const refused = await land([], env).done
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('last finished run is failure (https://ci/red)')
    expect(refused.err).not.toContain('land: push:')
    expect(await masterOf()).toBe(before)
    const allowed = await land(['--allow-red'], env).done
    expect(allowed.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  /** master with a CI workflow file of its own: a run is judged only when its workflow's file is on the default branch. */
  async function workflowOnMaster(name: string): Promise<void> {
    await git(work, 'checkout', '--quiet', 'master')
    await mkdir(join(work, '.github', 'workflows'), { recursive: true })
    await writeFile(join(work, '.github', 'workflows', 'ci.yml'), `name: ${name}\n`)
    await git(work, 'add', '.github')
    await git(work, 'commit', '--quiet', '-m', 'ci: workflow')
    await git(work, 'push', '--quiet', 'origin', 'master')
    await git(work, 'checkout', '--quiet', BRANCH)
    await git(work, 'rebase', '--quiet', 'master')
  }

  test('a push repo whose last red run belongs to a workflow deleted from its default branch lands: the guard reads only live workflows', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await workflowOnMaster('ci')
    const env = await onGitHubOrigin()
    await writeFile(
      join(state, 'master-runs'),
      '[{"status":"completed","conclusion":"failure","url":"https://ci/deploy","workflowName":"Deploy"}]',
    )
    const result = await land([], env).done
    expect(result.err).not.toContain('last finished run')
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a red run without its workflow name still refuses the push: an unattributable run counts', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await workflowOnMaster('ci')
    const env = await onGitHubOrigin()
    await writeFile(
      join(state, 'master-runs'),
      '[{"status":"completed","conclusion":"failure","url":"https://ci/unnamed"}]',
    )
    const before = await masterOf()
    const refused = await land([], env).done
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('last finished run of ci.yml is failure (https://ci/unnamed)')
    expect(await masterOf()).toBe(before)
  })

  test('a red run of a workflow still on the default branch refuses the push, whatever the newer deleted workflow ran', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await workflowOnMaster('ci')
    const env = await onGitHubOrigin()
    await writeFile(
      join(state, 'master-runs'),
      '[{"status":"completed","conclusion":"success","url":"https://ci/deploy","workflowName":"Deploy"},{"status":"completed","conclusion":"failure","url":"https://ci/red","workflowName":"ci"}]',
    )
    const before = await masterOf()
    const refused = await land([], env).done
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('last finished run of ci.yml is failure (https://ci/red)')
    expect(await calls()).toContain('gh run list --branch master --workflow ci.yml')
    expect(await masterOf()).toBe(before)
  })

  test('a push repo whose origin is a local path pushes without reading the default branch CI runs', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await writeFile(
      join(state, 'master-runs'),
      '[{"status":"completed","conclusion":"failure","url":"https://ci/red"}]',
    )
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('origin is a local path')
    expect(await calls()).not.toContain('gh run list')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a merged pull request counts once, however often the land is run again', async () => {
    const heads = async () => (await readFile(join(work, '.git', 'factory-landed', '7'), 'utf8')).trim().split('\n')
    expect((await land().done).code).toBe(0)
    expect(await heads()).toEqual([await git(work, 'rev-parse', 'HEAD')])
    expect((await land().done).code).toBe(0)
    expect(await heads()).toHaveLength(1)
  })
})
