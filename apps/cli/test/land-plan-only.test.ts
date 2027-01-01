// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  BRANCH,
  calls,
  git,
  land,
  locks,
  masterMoves,
  masterOf,
  onMaster,
  origin,
  state,
  useLandWorld,
  work,
} from './land-support.ts'

/** `factory land` of a range of plan files and Markdown docs in a `via: pr` repo (land-support.ts): straight to master. */
setDefaultTimeout(60_000)
useLandWorld()

/** The branch is cut from origin's master again and holds one commit with these files. */
async function branchWith(files: Record<string, string>): Promise<void> {
  await git(work, 'fetch', '--quiet', 'origin')
  await git(work, 'reset', '--quiet', '--hard', 'origin/master')
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(work, path)), { recursive: true })
    await writeFile(join(work, path), text)
  }
  await git(work, 'add', '.')
  await git(work, 'commit', '--quiet', '-m', 'docs: the change')
}

const PLAN = 'rows: []\n'

describe('factory land of a plan-only range', () => {
  test('only docs/plan.yaml in a via: pr repo pushes to the base: no pull request, no CI read, the plan checked, the window held', async () => {
    await branchWith({ 'docs/plan.yaml': PLAN })
    const result = await land().done
    expect(result.err).toContain('land: plan-only: 1 path(s)')
    expect(result.err).toContain('land: lock: holding the merge window of app')
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
    const seen = await calls()
    expect(seen).toContain('factory plan check docs/plan.yaml')
    expect(seen).not.toMatch(/gh (pr|run)/)
    expect(seen).toContain('agw review covered')
    // the branch itself is not pushed again: origin's branch is the one the world made
    expect(await git(origin, 'log', '--format=%s', '-1', BRANCH)).toBe('feat: the feature')
  })

  test('docs/plan.yaml with a code file takes the pull-request route', async () => {
    await branchWith({ 'docs/plan.yaml': PLAN, 'src/a.ts': 'export const a = 1\n' })
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.err).not.toContain('plan-only')
    expect(result.err).toContain('land: pr: opened #7')
    expect(await calls()).toContain('gh pr merge 7')
  })

  test.each([['AGENTS.md'], ['skills/x/SKILL.md']])('%s takes the pull-request route', async (path) => {
    await branchWith({ [path]: 'text\n' })
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.err).not.toContain('plan-only')
    expect(await calls()).toContain('gh pr merge 7')
  })

  test('an .mdx site page takes the pull-request route', async () => {
    await branchWith({ 'apps/marketing/src/guides/start.mdx': 'import Note from "./note.ts"\n\n# Start\n' })
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.err).not.toContain('plan-only')
    expect(result.err).toContain('land: pr: opened #7')
    expect(await calls()).toContain('gh pr merge 7')
  })

  test('two Markdown files push after make docs-check ran', async () => {
    await masterMoves('Makefile', 'docs-check:\n\t@echo ran > "$(LAND_STATE)/docs-check"\n')
    await branchWith({ 'docs/a.md': 'a\n', 'docs/b.md': 'b\n' })
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: plan-only: 2 path(s)')
    expect(await readFile(join(state, 'docs-check'), 'utf8')).toBe('ran\n')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
    expect(await calls()).not.toMatch(/gh (pr|run)/)
  })

  test('plan folder files alone run no make docs-check: factory plan check reads each plan.md', async () => {
    await masterMoves('Makefile', 'docs-check:\n\t@exit 1\n')
    await branchWith({ 'docs/plan/demo/plan.md': '---\n---\n', 'docs/plan/demo/demo-one.yaml': 'title: One\n' })
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory plan check docs/plan/demo/plan.md')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a plan.md beside other Markdown in a via: pr repo is still checked', async () => {
    await branchWith({ 'docs/plan/demo/plan.md': '---\n---\n', 'docs/a.md': 'a\n' })
    expect((await land().done).code).toBe(0)
    expect(await calls()).toContain('factory plan check docs/plan/demo/plan.md')
  })

  test('the plan-only docs-check sees the landing it runs in', async () => {
    await masterMoves('Makefile', 'docs-check:\n\t@echo "$(FACTORY_LANDING)" > "$(LAND_STATE)/docs-check"\n')
    await branchWith({ 'docs/a.md': 'a\n', 'docs/b.md': 'b\n' })
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await readFile(join(state, 'docs-check'), 'utf8')).toBe('line\n')
  })

  test('a failing make docs-check refuses before the push', async () => {
    await masterMoves('Makefile', 'docs-check:\n\t@echo "README.md: no pictures" >&2; exit 1\n')
    await branchWith({ 'README.md': 'x\n' })
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: plan-only: refused: make docs-check exited')
    expect(result.err).toContain('README.md: no pictures')
    expect(await masterOf()).toBe(before)
  })

  test('a finding of make public-scan in one plan YAML refuses before the push and names the amend', async () => {
    await masterMoves('Makefile', 'public-scan:\n\t@! grep -rn planted docs\n')
    await branchWith({ 'docs/plan.yaml': `# planted\n${PLAN}` })
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: plan-only: refused: make public-scan exited')
    expect(result.err).toContain('docs/plan.yaml:1')
    expect(result.err).toContain('git commit --amend')
    expect(await masterOf()).toBe(before)
  })

  test('a plan file factory plan check refuses stops the land with file and line', async () => {
    await writeFile(join(state, 'plan-check-fails'), '')
    await branchWith({ 'docs/plan.yaml': PLAN })
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain(
      'land: plan-only: refused: factory plan check docs/plan.yaml failed: docs/plan.yaml:3:1',
    )
    expect(await masterOf()).toBe(before)
  })

  const PUSH = 'name: app\nship:\n  - { via: push }\n'
  const NEW_PLAN = {
    'docs/plan/demo/plan.md': '---\nname: Demo\n---\n',
    'docs/plan/demo/demo-one.yaml': 'title: One\n',
  }

  const UNFORMATTED = 'title:   One\n'

  test.each([
    ['a format:check script', 'package.json', '{"scripts":{"format:check":"bun fmt --no-script --check docs"}}\n'],
    ['a Makefile that runs bun fmt --check', 'Makefile', 'check:\n\t@bun fmt --no-script --check .\n'],
  ])('an unformatted plan file is refused and named in a repo with %s', async (_, file, text) => {
    await masterMoves(file, text)
    await branchWith({ 'docs/plan/demo/demo-one.yaml': UNFORMATTED })
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain("the repo's format check failed on docs/plan/demo/demo-one.yaml")
    expect(await masterOf()).toBe(before)
  })

  test('a formatted plan file passes the format check, and a repo that states none runs none', async () => {
    await masterMoves('Makefile', 'check:\n\t@bun fmt --no-script --check .\n')
    await branchWith({ 'docs/plan.yaml': PLAN })
    expect((await land().done).code).toBe(0)
    await masterMoves('Makefile', 'check:\n\t@true\n')
    await branchWith({ 'docs/plan/demo/demo-one.yaml': UNFORMATTED })
    expect((await land().done).code).toBe(0)
  })

  test('a push repo refuses an unformatted row too', async () => {
    await onMaster(PUSH)
    await masterMoves('Makefile', 'check:\n\t@bun fmt --no-script --check .\n')
    await branchWith({ ...NEW_PLAN, 'docs/plan/demo/demo-one.yaml': UNFORMATTED })
    const before = await masterOf()
    const result = await land().done
    expect(result.err).toContain("the repo's format check failed on docs/plan/demo/demo-one.yaml")
    expect(await masterOf()).toBe(before)
  })

  test('a push GitHub refuses names the pull-request command', async () => {
    const hook = join(origin, 'hooks', 'pre-receive')
    await writeFile(
      hook,
      '#!/bin/sh\ncat >/dev/null\necho "remote: error: GH013: Changes must be made through a pull request." >&2\nexit 1\n',
    )
    await chmod(hook, 0o755)
    await branchWith({ 'docs/plan.yaml': PLAN })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: push: refused')
    expect(result.err).toContain(
      `land: next: master refuses a direct push of this plan-only change: git push -u origin HEAD && gh pr create --title <title> --base master --head ${BRANCH}, then factory land --pr <n>`,
    )
  })

  test('HEAD on the base branch with commits ahead lands', async () => {
    await git(work, 'fetch', '--quiet', 'origin')
    await git(work, 'checkout', '--quiet', '-B', 'master', 'origin/master')
    await mkdir(join(work, 'docs'), { recursive: true })
    await writeFile(join(work, 'docs', 'plan.yaml'), PLAN)
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'docs: the plan')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: plan-only:')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('the merge window is taken for the push', async () => {
    await branchWith({ 'docs/plan.yaml': PLAN })
    const before = await masterOf()
    const result = await land([], { FACTORY_DEPLOY_LOCK_DIR: locks }).done
    expect(result.err).toContain('lock: holding the merge window')
    expect(result.code).toBe(0)
    expect(await masterOf()).not.toBe(before)
  })

  test('a push repo lands a new plan on a moved base with the plan check and no check of the repo', async () => {
    await onMaster(PUSH)
    // the repo's check fails on this base: a land that started it would refuse
    await masterMoves('.fail-check', '')
    await branchWith(NEW_PLAN)
    await masterMoves('moved.txt', 'moved\n')
    const result = await land().done
    expect(result.err).toContain('plan folder files only: the plan and format checks, no check of the repo')
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
    expect(await calls()).toContain('factory plan check docs/plan/demo/demo-one.yaml')
  })

  test('a push repo checks a range of one plan.md alone, and a refused one stops the land', async () => {
    await onMaster(PUSH)
    await writeFile(join(state, 'plan-check-fails'), '')
    await branchWith({ 'docs/plan/demo/plan.md': '---\nbroken\n---\n' })
    const before = await masterOf()
    const result = await land().done
    expect(result.err).toContain('factory plan check docs/plan/demo/plan.md failed')
    expect(await masterOf()).toBe(before)
  })

  test('a push repo keeps its check for other Markdown in the range', async () => {
    await onMaster(PUSH)
    await masterMoves('.fail-check', '')
    await branchWith({ ...NEW_PLAN, 'docs/a.md': 'a\n' })
    await masterMoves('moved.txt', 'moved\n')
    const before = await masterOf()
    const result = await land().done
    expect(result.err).not.toContain('plan-only')
    expect(result.err).toContain('make check')
    expect(result.code).toBe(1)
    expect(await masterOf()).toBe(before)
  })

  test('a merge: person repo takes the pull-request route', async () => {
    await onMaster('name: app\nmerge: person\nship:\n  - { via: pr }\n')
    await branchWith({ 'docs/plan.yaml': PLAN })
    const before = await masterOf()
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.err).not.toContain('plan-only')
    expect(result.err).toContain('land: pr: opened #7')
    expect(await masterOf()).toBe(before)
  })

  test('--pr keeps the pull-request route', async () => {
    await branchWith({ 'docs/plan.yaml': PLAN })
    const result = await land(['--pr', '7']).done
    expect(result.err).not.toContain('plan-only')
    expect(await calls()).toContain('gh pr')
  })
})
