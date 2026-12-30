// heavy: apps/cli/test/landing.paths
import { beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  calls,
  dir,
  git,
  land,
  masterMoves,
  masterOf,
  notPushedYet,
  onMaster,
  origin,
  state,
  until,
  useLandWorld,
  work,
} from './land-support.ts'

/** A range of plan folder files takes no merge window, and the holder of one lands through such a push. */
setDefaultTimeout(60_000)
useLandWorld()
// the base takes a merge on a proof of the tree
beforeEach(() => writeFile(join(state, 'rules'), '[]'))

const other = () => join(dir, 'other')

/** Shell lines that add `files` to origin's master from the second clone, as another landing would. */
const moveMaster = (files: Record<string, string>, from = other()) =>
  [
    'unset $(git rev-parse --local-env-vars)',
    `cd "${from}"`,
    'git checkout -q master',
    'git pull -q --rebase origin master',
    ...Object.entries(files).map(([path, text]) => `mkdir -p "${dirname(path)}" && printf '${text}' > "${path}"`),
    'git add .',
    "git commit -q -m 'chore: moved'",
    'git push -q origin master',
  ].join(' && ')

/** The second clone on a branch of its own with one plan row, ready to land. */
async function planClone(): Promise<string> {
  await git(other(), 'pull', '--quiet', '--rebase', 'origin', 'master')
  await git(other(), 'checkout', '--quiet', '-b', 'plan-row')
  await mkdir(join(other(), 'docs', 'plan', 'demo'), { recursive: true })
  await writeFile(join(other(), 'docs', 'plan', 'demo', 'one.yaml'), 'title: One\n')
  await git(other(), 'add', '.')
  await git(other(), 'commit', '--quiet', '-m', 'docs(plan): one')
  return other()
}

/** The window's own read of CI (the third) waits until `release` is called: the holder holds the window meanwhile. */
async function holderWaits(after = 'true') {
  await writeFile(
    join(state, 'on-checks-3'),
    `touch "${state}/holding"; while [ ! -f "${state}/release" ]; do sleep 0.1; done; ${after}\n`,
  )
  const run = land()
  await until(async () => existsSync(join(state, 'holding')))
  return { run, release: () => writeFile(join(state, 'release'), '') }
}

const checkReads = async () => ((await calls()).match(/^gh pr checks/gm) ?? []).length
const moves = (err: string) => err.match(/moved under the window: the window rebases onto it/g)?.length ?? 0

describe('factory land of plan folder files beside a held window', () => {
  test('a plan-only land ends while another land holds the window and waits for CI', async () => {
    await notPushedYet()
    const clone = await planClone()
    const holder = await holderWaits()
    const plan = await land([], { FACTORY_DEPLOY_LOCK_WAIT_MS: '2000' }, clone).done
    expect(plan.err).toContain('land: lock: holding the plan push lock of app: no merge window')
    expect(plan.err).not.toContain('holding the merge window')
    expect(plan.code).toBe(0)
    expect(await masterOf()).toBe(await git(clone, 'rev-parse', 'HEAD'))
    await holder.release()
    expect((await holder.run.done).code).toBe(0)
  })

  test('the holder merges on its proven tree with no second CI run, after two such pushes too', async () => {
    await notPushedYet()
    const clone = await planClone()
    // the second push arrives as the holder pushes its rebased branch: after its rebase, before its guard
    const hook = join(origin, 'hooks', 'post-receive')
    await writeFile(
      hook,
      `#!/bin/sh\nif grep -q refs/heads/factory/ && [ -f "${state}/second" ]; then rm "${state}/second"; ${moveMaster({ 'docs/plan/demo/two.yaml': 'title: Two\\n' })}; fi\n`,
    )
    await chmod(hook, 0o755)
    const holder = await holderWaits(`touch "${state}/second"`)
    expect((await land([], {}, clone).done).code).toBe(0)
    await holder.release()
    const result = await holder.run.done
    expect(result.code).toBe(0)
    expect(moves(result.err)).toBe(2)
    expect(result.err).toContain('land: ci: proven-tree: only plan files moved')
    expect(await checkReads()).toBe(3)
    expect(await calls()).toContain('gh pr merge')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a move that holds any other file still counts, and the second one refuses', async () => {
    await notPushedYet()
    await writeFile(
      join(state, 'on-checks-3'),
      `${moveMaster({ 'docs/plan/demo/two.yaml': 'title: Two\\n', 'moved.txt': 'm\\n' })}\n`,
    )
    await writeFile(join(state, 'on-checks-4'), `${moveMaster({ 'moved-again.txt': 'm\\n' })}\n`)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: guard: refused: origin/master moved under the window')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a plan file the holder changed too gets a full CI run', async () => {
    const row = 'docs/plan/demo/one.yaml'
    await mkdir(join(other(), dirname(row)), { recursive: true })
    await masterMoves(row, 'a: 1\nb: 2\nc: 3\nd: 4\ne: 5\nf: 6\ng: 7\n')
    await git(work, 'pull', '--quiet', '--rebase', 'origin', 'master')
    await writeFile(join(work, row), 'a: 1\nb: 2\nc: 3\nd: 4\ne: 5\nf: 6\ng: 70\n')
    await git(work, 'commit', '--quiet', '-am', 'docs(plan): the holder edits the row')
    await writeFile(
      join(state, 'on-checks-3'),
      `${moveMaster({ [row]: 'a: 10\\nb: 2\\nc: 3\\nd: 4\\ne: 5\\nf: 6\\ng: 7\\n' })}\n`,
    )
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).not.toContain('proven-tree: only plan files moved')
    // the two reads before the window and the window's own, then the run of the rebased head
    expect(await checkReads()).toBe(5)
  })

  test('a plan push that loses to another rebases, checks and pushes again', async () => {
    // master moves at the check before the lock, and again at the one between the locked rebase and the push
    const third = join(dir, 'third')
    const movesAt = (flag: string, path: string) =>
      `if [ -f "${state}/${flag}" ]; then rm "${state}/${flag}" && ${moveMaster({ [path]: 'm\\n' }, third).replaceAll('$(', '$$(')}`
    await masterMoves(
      'Makefile',
      `public-scan:\n\t@${movesAt('first', 'a.txt')}; el${movesAt('second', 'b.txt')}; fi\n`,
    )
    const clone = await planClone()
    await git(dir, 'clone', '--quiet', origin, 'third')
    await git(third, 'config', 'user.email', 'other@example.com')
    await git(third, 'config', 'user.name', 'other')
    await writeFile(join(state, 'first'), '')
    await writeFile(join(state, 'second'), '')
    const result = await land([], {}, clone).done
    expect(result.err).toContain('land: push: origin/master moved: rebasing and pushing again')
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(clone, 'rev-parse', 'HEAD'))
  })

  /** Origin moves master by `files` right after it took the landing's push, before the landing reads it back. */
  async function movedAfterPush(files: Record<string, string>): Promise<void> {
    const third = join(dir, 'third')
    await git(dir, 'clone', '--quiet', origin, 'third')
    await git(third, 'config', 'user.email', 'other@example.com')
    await git(third, 'config', 'user.name', 'other')
    const hook = join(origin, 'hooks', 'post-receive')
    await writeFile(
      hook,
      `#!/bin/sh\nif [ -f "${state}/after" ]; then rm "${state}/after"; ${moveMaster(files, third)}; fi\n`,
    )
    await chmod(hook, 0o755)
    await writeFile(join(state, 'after'), '')
  }

  test('a plan push that another landing follows at once is landed', async () => {
    const clone = await planClone()
    await movedAfterPush({ 'code.txt': 'x\\n' })
    const result = await land([], {}, clone).done
    expect(result.code).toBe(0)
  })

  test('a window push that anything but plan files follows is not reported as landed', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await git(work, 'pull', '--quiet', '--rebase', 'origin', 'master')
    await movedAfterPush({ 'code.txt': 'x\\n' })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('something else moved it')
  })

  test('a push repo lands the holder of the window through a plan push made while its check ran', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await git(work, 'pull', '--quiet', '--rebase', 'origin', 'master')
    await masterMoves(
      'Makefile',
      `check:\n\t@echo ran >> "${state}/checks-ran"; if [ -f "${state}/move" ]; then rm "${state}/move" && ${moveMaster({ 'docs/plan/demo/two.yaml': 'title: Two\\n' }).replaceAll('$(', '$$(')}; fi\n`,
    )
    await writeFile(join(state, 'move'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(moves(result.err)).toBe(1)
    expect((await Bun.file(join(state, 'checks-ran')).text()).trim().split('\n')).toHaveLength(1)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })
})
