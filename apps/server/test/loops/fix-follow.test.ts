import { expect, test } from 'bun:test'
import { isCodeLine, isRevertSubject, oldCodeLines } from '../../src/domains/hygiene/fix-follow.ts'

test('a revert is a conventional revert subject or git’s own; a fix or a mention of one is not', () => {
  for (const subject of ['revert: the cache', 'revert(queue)!: the claim', 'Revert "feat: a thing"'])
    expect(isRevertSubject(subject)).toBe(true)
  for (const subject of ['fix: revert the cache', 'reverting: x', 'revert the cache', 'docs: revert'])
    expect(isRevertSubject(subject)).toBe(false)
})

test('a code line is a non-blank, non-comment line of a source file no tool writes', () => {
  expect(isCodeLine('src/a.ts', 'const a = 1')).toBe(true)
  expect(isCodeLine('test/a.test.ts', '  expect(a).toBe(1)')).toBe(true)
  expect(isCodeLine('migrations/1_x.sql', 'ALTER TABLE x')).toBe(true)
  expect(isCodeLine('Makefile', '\t@true')).toBe(true)
  expect(isCodeLine('src/a.ts', '  // why')).toBe(false)
  expect(isCodeLine('src/a.ts', ' * why')).toBe(false)
  expect(isCodeLine('src/a.ts', '   ')).toBe(false)
  expect(isCodeLine('deploy.sh', '# why')).toBe(false)
  expect(isCodeLine('migrations/1_x.sql', '-- why')).toBe(false)
  for (const path of ['README.md', 'docs/plan.yaml', 'package.json', 'bun.lock', 'src/generated/ops.ts', 'a.gen.ts'])
    expect(isCodeLine(path, 'x')).toBe(false)
})

test('the old code lines of a diff are those it removes or rewrites, by the file as it was', () => {
  const diff = [
    'diff --git a/src/old.ts b/src/new.ts',
    'similarity index 80%',
    'rename from src/old.ts',
    'rename to src/new.ts',
    '--- a/src/old.ts',
    '+++ b/src/new.ts',
    '@@ -2,3 +2 @@ context',
    '-const b = 2',
    '--- not a header: a removed line',
    '-const c = 3',
    '+const d = 4',
    '@@ -9,0 +8,2 @@',
    '+only added',
    '+only added',
    '@@ -20 +20,0 @@',
    '-const e = 5',
    'diff --git a/added.ts b/added.ts',
    '--- /dev/null',
    '+++ b/added.ts',
    '@@ -0,0 +1 @@',
    '+new',
    'diff --git a/notes.md b/notes.md',
    '--- a/notes.md',
    '+++ b/notes.md',
    '@@ -1 +1 @@',
    '-text',
    '+text',
  ].join('\n')
  expect(oldCodeLines(diff)).toEqual([{ path: 'src/old.ts', lines: [2, 3, 4, 20] }])
})
