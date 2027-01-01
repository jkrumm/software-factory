import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keptByWords, runsBrowserTest } from '../src/command-home.ts'

const wrapped = (line: string) => ['env', 'FACTORY_SLOT_ACTIVE=1', '/bin/zsh', '-c', line]

describe('a command line that stays on the mini', () => {
  test.each([
    '(cd packages/ui && bunx tsc --noEmit); FACTORY_SLOT_REMOTE=0 make check-fast > .check.log 2>&1',
    "export FACTORY_SLOT_REMOTE='0'; bunx tsc --noEmit",
    'bunx tsc && FACTORY_SLOT_HOST=mini make test',
    '(bunx tsc); git add packages && git commit -q --fixup=HEAD~1',
    'bunx tsc; GIT_SEQUENCE_EDITOR=true git rebase -q --autosquash origin/master',
    'bunx tsc | head; git -C apps/web checkout -- .',
    'for f in a b; do git restore $f; done; bunx tsc',
    'if git rebase origin/master; then bunx tsc; fi',
    'bunx tsc; ! git merge x',
    'ls | xargs -r git add; bunx tsc',
    'command git reset -q; /usr/bin/git commit -m x',
    'timeout 60 git commit -m x; nice -n 5 git rebase main',
    'env -i git add .',
    'ls | xargs -n 1 -I{} git add {}',
    'time -p git merge x',
    'bash -lc "git push" && bunx tsc',
    "'git' commit -m x; bunx tsc",
    'git --git-dir .git --no-pager commit -m x',
    'git branch -D old && bunx tsc',
    'git config core.hooksPath x; bunx tsc',
  ])('%s', (line) => {
    expect(keptByWords(wrapped(line))).not.toBeNull()
  })

  test.each([
    'bunx tsc --noEmit -p .',
    'bunx tsc; git status --short; git log --oneline -3; git diff HEAD',
    'FACTORY_SLOT_REMOTE=1 bunx tsc',
    'cat .gitignore; ls my-git add; bunx tsc',
    'ls src/adapters/git src; bunx tsc; git -C apps/web rev-parse HEAD',
  ])('leaves %s to the placement', (line) => {
    expect(keptByWords(wrapped(line))).toBeNull()
  })

  test.each(['timeout 60 git commit', 'env -i git add .', 'xargs -n 1 git add'])(
    'a git write among the words: %s',
    (words) => {
      expect(keptByWords(words.split(' '))).not.toBeNull()
    },
  )

  test('a shell with options before -c', () => {
    expect(keptByWords(['/bin/zsh', '-o', 'pipefail', '-c', 'git commit -m x'])).toContain('git commit')
  })

  test('a git command given as words, and a variable among them', () => {
    expect(keptByWords(['git', 'commit', '-m', 'x'])).toContain('git commit')
    expect(keptByWords(['env', 'FACTORY_SLOT_REMOTE=0', 'bunx', 'tsc'])).toBe('the command sets FACTORY_SLOT_REMOTE=0')
    expect(keptByWords(['git', 'diff', '--check'])).toBeNull()
  })
})

describe('a command that starts a browser test', () => {
  const root = mkdtempSync(join(tmpdir(), 'factory-browser-'))
  mkdirSync(join(root, 'web'))
  mkdirSync(join(root, 'broken'))
  const scripts = { 'test:e2e': 'bun run build && playwright test', e2e: 'bun run test:e2e', test: 'playwright test' }
  writeFileSync(join(root, 'web/package.json'), JSON.stringify({ scripts }))
  writeFileSync(join(root, 'broken/package.json'), '{')
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const runs = (line: string, cwd = 'web') => runsBrowserTest({ lines: [line], cwd: join(root, cwd) })

  test.each([
    'bunx playwright test tests/a.spec.ts',
    "sh -c 'cd web && node_modules/.bin/playwright test'",
    'npx -y playwright@1.59.0 test',
    'bun run test:e2e',
    'bun test:e2e tests/a.spec.ts',
    'bun run e2e',
    'npm test',
  ])('%s', (line) => {
    expect(runs(line)).toBe(true)
  })

  test('a script where a line cds to is looked up there', () => {
    expect(runs('cd web && bun run test:e2e', '.')).toBe(true)
  })

  test('a package.json that cannot be read counts as one', () => {
    expect(runs('bun run lint', 'broken')).toBe(true)
  })

  test.each(['bun test src', 'bunx playwright install chromium', 'bun run lint', 'make test'])('not: %s', (line) => {
    expect(runs(line)).toBe(false)
  })
})
