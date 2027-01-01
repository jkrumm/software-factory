import { describe, expect, test } from 'bun:test'
import { isPlanOnly, isPlanOnlyPath, planFilesOf, proseFilesOf } from '../src/plan-only.ts'

/** The rows of the review route's docs-only table (agent-workflows `decide`) that this rule reads the same way. */
const PATHS: [string, boolean][] = [
  ['docs/plan.yaml', true],
  ['docs/plan/row-a.yaml', true],
  ['docs/plan/done/row-b.yaml', true],
  ['README.md', true],
  ['docs/operations.md', true],
  ['docs/guide/start.mdx', false],
  ['apps/marketing/src/guides/rollhook.mdx', false],
  ['notes/x.md', true],
  ['AGENTS.md', false],
  ['apps/cli/AGENTS.md', false],
  ['CLAUDE.md', false],
  ['REVIEW.md', false],
  ['skills/x/SKILL.md', false],
  ['.claude/skills/y/SKILL.md', false],
  ['.claude/rules/z.md', false],
  ['rules/code-style.md', false],
  ['agents/implementer.md', false],
  ['docs/rules/a.md', false],
  ['docs/plan/rules/a.md', false],
  // not prose: code, YAML elsewhere, workflows, lockfiles, images
  ['apps/cli/src/land.ts', false],
  ['project.yaml', false],
  ['docs/other.yaml', false],
  ['docs/plan.yaml.bak', false],
  ['docs/plan/helper.ts', false],
  ['docs/plan/run.sh', false],
  ['docs/plan/x.json', false],
  ['docs/plan.json', false],
  ['.github/workflows/ci.yml', false],
  ['bun.lock', false],
  ['docs/img/a.png', false],
  ['docs/notes.txt', false],
  ['docs/../apps/x.md', false],
]

describe('isPlanOnly', () => {
  test.each(PATHS)('%s is plan-only: %p', (path, expected) => {
    expect(isPlanOnlyPath(path)).toBe(expected)
  })

  test('every path decides; one other path makes the change a pull request', () => {
    expect(isPlanOnly(['docs/plan.yaml', 'README.md'])).toBe(true)
    expect(isPlanOnly(['docs/plan.yaml', 'apps/cli/src/land.ts'])).toBe(false)
    expect(isPlanOnly(['README.md', 'skills/x/SKILL.md'])).toBe(false)
  })

  test('no path is no change', () => {
    expect(isPlanOnly([])).toBe(false)
  })

  test('plan files and prose files are told apart', () => {
    const paths = ['docs/plan.yaml', 'docs/plan/a.yaml', 'docs/plan/a.md', 'docs/plan/p/plan.md', 'docs/b.md']
    expect(planFilesOf(paths)).toEqual(['docs/plan.yaml', 'docs/plan/a.yaml', 'docs/plan/p/plan.md'])
    expect(proseFilesOf(paths)).toEqual(['docs/plan/a.md', 'docs/plan/p/plan.md', 'docs/b.md'])
  })
})
