import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkProject } from '@software-factory/project-lint'
import type { Tools } from '../../src/adapters/hygiene/git.ts'
import { projectProbe } from '../../src/adapters/hygiene/probes/project.ts'
import { planLifecycle } from '../../src/domains/hygiene/hygiene-lifecycle.ts'
import { finderOf } from '../../src/domains/improve/finders.ts'
import { PLAN_TIDY_KEY } from '../../src/kernel/recurring-findings.ts'

const TOOLS = {} as Tools
const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
}

let base: string
let counter = 0

function git(cwd: string, args: string[]): void {
  const result = Bun.spawnSync(['git', ...args], { cwd, env: { ...process.env, ...ID } })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
}

/** The files of a repo named `repo-a` (or `name`), committed, as a main checkout. */
function repo(files: Record<string, string>, name = 'repo-a'): string {
  const dir = join(base, `case-${++counter}`, name)
  mkdirSync(dir, { recursive: true })
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  git(dir, ['init', '-q', '-b', 'master'])
  // a fixture adds a worktree: git's auto maintenance would prune its record mid-add (see stale.test.ts)
  git(dir, ['config', 'maintenance.auto', 'false'])
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '-m', 'init'])
  return dir
}

const GOOD = [
  'apiVersion: factory/v2',
  'name: repo-a',
  'deploy:',
  '  mode: make',
  '  targets:',
  '    - { name: mini, verify: make verify }',
  'checks: { fast: make check-fast, full: make check }',
  'doctor: make doctor',
  '',
].join('\n')
const MAKEFILE = 'check-fast:\n\ttrue\ncheck:\n\ttrue\ndeploy:\n\ttrue\nverify:\n\ttrue\ndoctor:\n\ttrue\n'

const lines = async (files: Record<string, string>) => {
  const outcome = await projectProbe(TOOLS, repo(files))
  return { outcome, evidence: outcome.findings[0]?.lines ?? [] }
}

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'hygiene-project-')))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('projectProbe', () => {
  test('skips a repo with no project.yaml', async () => {
    const outcome = await projectProbe(TOOLS, repo({ Makefile: MAKEFILE }))
    expect(outcome.outcome).toBe('skipped')
  })

  test('a file that passes the lint is clean', async () => {
    const outcome = await projectProbe(TOOLS, repo({ 'project.yaml': GOOD, Makefile: MAKEFILE }))
    expect(outcome.outcome).toBe('clean')
  })

  test('a broken file is a finding with its line', async () => {
    const { outcome, evidence } = await lines({ 'project.yaml': 'apiVersion: factory/v2\nname: repo-a\nbogus: 1\n' })
    expect(outcome.outcome).toBe('found')
    expect(outcome.findings[0]).toMatchObject({
      probe: 'project',
      key: 'project:project.yaml',
      title: 'Hygiene: project.yaml has problems',
    })
    expect(evidence).toEqual(['project.yaml:3: unknown key bogus'])
  })

  const planOf = (done: number) =>
    [
      'version: 1',
      'rows:',
      ...Array.from({ length: done }, (_, i) => `  - { key: done-${i}, issue: ${i + 1} }`),
      '  - { key: open, title: Open, facts: { why: x }, after: [done-stub] }',
      '  - { key: done-stub, issue: 900 }',
      '',
    ].join('\n')
  /** what the server reads of that plan: every `done-<n>` row, never the stub the open row names */
  const rowsRead = (done: number) => ({
    project: 'repo-a',
    unneededDone: Array.from({ length: done }, (_, i) => `done-${i}`),
    closed: [],
    held: [],
  })
  const heldPlan = [
    'version: 1',
    'rows:',
    '  - { key: stub, issue: 2 }',
    '  - { key: held, title: Held, facts: { why: x }, after: [stub], after_needs: shipped }',
    '  - { key: next, title: Next, facts: { why: x }, after: [held] }',
    '',
  ].join('\n')
  const planRepo = (done: number) => repo({ 'project.yaml': GOOD, Makefile: MAKEFILE, 'docs/plan.yaml': planOf(done) })

  test('a plan with 21 done rows nothing waits for is a finding that names the count and the keys', async () => {
    const outcome = await projectProbe(TOOLS, planRepo(21), rowsRead(21))
    expect(outcome.outcome).toBe('found')
    expect(outcome.findings).toHaveLength(1)
    expect(outcome.findings[0]).toMatchObject({
      probe: 'project',
      key: 'project:docs/plan.yaml',
      title: 'Hygiene: docs/plan.yaml holds done rows',
      count: 21,
      reproduce: 'factory project show repo-a --format plain',
    })
    expect(outcome.findings[0]?.lines[0]).toStartWith('21 done rows')
    const named = outcome.findings[0]?.plan?.slice(1).join(', ').split(', ')
    expect(named).toEqual(rowsRead(21).unneededDone)
    expect(outcome.unjudged).toBeUndefined()
  })

  test('20 are no finding, and neither are rows the checkout no longer holds', async () => {
    expect((await projectProbe(TOOLS, planRepo(20), rowsRead(20))).outcome).toBe('clean')
    // pruned on the branch: the server still reads 30, the file holds 20 of them
    const pruned = await projectProbe(TOOLS, planRepo(20), rowsRead(30))
    expect(pruned).toMatchObject({ outcome: 'clean' })
    expect(pruned.unjudged).toBeUndefined()
  })

  test('a held row that rows not yet done wait for is a finding that names it and what it blocks', async () => {
    const files = { 'project.yaml': GOOD, Makefile: MAKEFILE, 'docs/plan.yaml': heldPlan }
    const held = {
      project: 'repo-a',
      unneededDone: [],
      closed: [],
      held: [{ row: 'held', heldBy: ['stub (issue_2 closed dropped)'], blocks: ['next'] }],
    }
    const outcome = await projectProbe(TOOLS, repo(files), held)
    expect(outcome.outcome).toBe('found')
    expect(outcome.findings).toEqual([
      expect.objectContaining({
        key: 'project:docs/plan.yaml:held',
        count: 1,
        reproduce: 'factory plan show repo-a --format plain',
      }),
    ])
    expect(outcome.findings[0]?.plan).toEqual(['held is held by stub (issue_2 closed dropped); blocks next'])
  })

  test('a held row of a plan folder is the same finding; a done one is not', async () => {
    const row = 'title: Held\nfacts: { why: x }\n'
    const held = {
      project: 'repo-a',
      unneededDone: ['gone'],
      closed: [],
      held: [{ row: 'held', heldBy: ['stub (issue_2 closed dropped)'], blocks: ['next'] }],
    }
    const files = { 'project.yaml': GOOD, Makefile: MAKEFILE }
    const outcome = await projectProbe(TOOLS, repo({ ...files, 'docs/plan/v2/held.yaml': row }), held)
    expect(outcome.findings).toEqual([
      expect.objectContaining({
        key: 'project:docs/plan.yaml:held',
        title: 'Hygiene: docs/plan has held rows that block others',
        plan: ['held is held by stub (issue_2 closed dropped); blocks next'],
      }),
    ])
    const done = repo({ ...files, 'docs/plan/v2/done/held.yaml': 'issue: 3\n' })
    expect((await projectProbe(TOOLS, done, held)).outcome).toBe('clean')
  })

  test('no held row, or one the checkout no longer holds, is no finding', async () => {
    const files = { 'project.yaml': GOOD, Makefile: MAKEFILE, 'docs/plan.yaml': heldPlan }
    expect(
      (await projectProbe(TOOLS, repo(files), { project: 'repo-a', unneededDone: [], closed: [], held: [] })).outcome,
    ).toBe('clean')
    const gone = {
      project: 'repo-a',
      unneededDone: [],
      closed: [],
      held: [{ row: 'gone', heldBy: ['stub (issue_2 closed dropped)'], blocks: ['next'] }],
    }
    expect((await projectProbe(TOOLS, repo(files), gone)).outcome).toBe('clean')
  })

  test('a plan the server holds no rows of, or that does not parse, is not judged; no plan file is clean', async () => {
    expect((await projectProbe(TOOLS, planRepo(21))).unjudged).toEqual([
      'project:docs/plan.yaml',
      'project:docs/plan.yaml:held',
      'project:docs/plan.yaml:split',
    ])
    const broken = repo({ 'project.yaml': GOOD, Makefile: MAKEFILE, 'docs/plan.yaml': 'version: 1\nrows: 3\n' })
    expect((await projectProbe(TOOLS, broken, rowsRead(21))).unjudged).toEqual([
      'project:docs/plan.yaml',
      'project:docs/plan.yaml:held',
      'project:docs/plan.yaml:split',
    ])
    const none = await projectProbe(TOOLS, repo({ 'project.yaml': GOOD, Makefile: MAKEFILE }))
    expect(none.outcome).toBe('clean')
    expect(none.unjudged).toBeUndefined()
  })

  const row = 'title: A row\nfacts: { why: x }\n'
  const folderRepo = () =>
    repo({
      'project.yaml': GOOD,
      Makefile: MAKEFILE,
      'docs/plan/demo/shipped.yaml': row,
      'docs/plan/other/dropped.yaml': row,
      'docs/plan/demo/running.yaml': row,
      'docs/plan/demo/done/moved.yaml': 'issue: 3\n',
    })
  const closedRows = (closed: string[]) => ({ project: 'repo-a', unneededDone: [], closed, held: [] })

  test('closed rows among the open ones are one finding with the count and the keys', async () => {
    const outcome = await projectProbe(TOOLS, folderRepo(), closedRows(['shipped', 'moved', 'dropped', 'gone']))
    expect(outcome.findings).toEqual([
      expect.objectContaining({
        probe: 'project',
        key: 'project:docs/plan',
        count: 2,
        reproduce: 'factory plan tidy',
        plan: ['The rows:', 'dropped, shipped'],
      }),
    ])
    expect(outcome.findings[0]?.lines[0]).toStartWith('2 row(s)')
  })

  test('a folder with nothing waiting is clean, and one the server holds no rows of is not judged', async () => {
    const clean = await projectProbe(TOOLS, folderRepo(), closedRows(['moved']))
    expect(clean.outcome).toBe('clean')
    expect(clean.unjudged).toBeUndefined()
    expect((await projectProbe(TOOLS, folderRepo())).unjudged).toContain('project:docs/plan')
  })

  test('the tidy finding is filed at most once a day, and never reopens its closed Issue', () => {
    const now = new Date('2026-12-08T12:00:00Z')
    const after = (hours: number) => {
      const filedAt = new Date(now.getTime() - hours * 3_600_000)
      return planLifecycle({
        red: [{ probe: 'project', key: PLAN_TIDY_KEY, title: 't', lines: [], count: 1 }],
        runs: [],
        issues: [
          {
            key: PLAN_TIDY_KEY,
            issue: 'issue_1',
            state: 'closed',
            outcome: 'done',
            filedAt,
            closedAt: filedAt,
            reopens: 0,
          },
        ],
        now,
        swept: 'repo-a @ 1234567',
      })
    }
    expect(finderOf('hygiene', PLAN_TIDY_KEY)).not.toBe(finderOf('hygiene', 'project:project.yaml'))
    expect([...after(2).suppress]).toEqual([PLAN_TIDY_KEY])
    expect(after(25)).toEqual({ steps: [], suppress: new Set() })
  })

  const SPLIT = 'project:docs/plan.yaml:split'
  const legacyPlan = [
    'version: 1',
    'rows:',
    '  - { key: a-stub, issue: 2 }',
    '  - { key: a-open, title: Open, facts: { why: x, brief: docs/briefs/a.md } }',
    '',
  ].join('\n')
  const unsplit = (files: Record<string, string> = {}) =>
    repo({ 'project.yaml': GOOD, Makefile: MAKEFILE, 'docs/plan.yaml': legacyPlan, ...files })
  const nothingElse = { project: 'repo-a', unneededDone: [], closed: [], held: [], split: { twins: [] } }

  test('a plan file with rows and no folder is one finding with the count and the procedure, the same key every day', async () => {
    const outcome = await projectProbe(TOOLS, unsplit(), nothingElse)
    expect(outcome.findings).toEqual([
      expect.objectContaining({
        probe: 'project',
        key: SPLIT,
        count: 2,
        lines: ['docs/plan.yaml holds 2 row(s), 1 of them stubs, and there is no docs/plan/.'],
      }),
    ])
    const procedure = outcome.findings[0]?.plan?.join('\n') ?? ''
    expect(procedure).toContain('factory plan show repo-a --format json')
    expect(procedure).toContain('factory plan split docs/plan.yaml --by-prefix --verify')
    expect(procedure).toContain('factory plan check docs/plan')
    expect(procedure).toContain('facts.brief')
    expect((await projectProbe(TOOLS, unsplit(), nothingElse)).findings[0]?.key).toBe(SPLIT)
  })

  test('a clone is told whose plan it repeats', async () => {
    const outcome = await projectProbe(TOOLS, unsplit(), { ...nothingElse, split: { twins: ['repo-b'] } })
    expect(outcome.findings[0]?.lines.join(' ')).toContain('the plan of repo-b. Never split a clone')
  })

  test('rows: [] or a plan folder files no split', async () => {
    const empty = unsplit({ 'docs/plan.yaml': 'version: 1\nrows: []\n' })
    expect((await projectProbe(TOOLS, empty, nothingElse)).outcome).toBe('clean')
    const folder = unsplit({ 'docs/plan/demo/other.yaml': row })
    expect((await projectProbe(TOOLS, folder, nothingElse)).outcome).toBe('clean')
  })

  test('a split the server holds back is neither raised nor green', async () => {
    const outcome = await projectProbe(TOOLS, unsplit(), { ...nothingElse, split: { held: 'the project is drained' } })
    expect(outcome).toMatchObject({ outcome: 'clean', findings: [], unjudged: [SPLIT] })
    expect(outcome.detail).toContain('no split filed: the project is drained')
  })

  test('a file that is not YAML does not throw', async () => {
    const { outcome } = await lines({ 'project.yaml': 'a: [unclosed\n' })
    expect(outcome.outcome).toBe('found')
    expect(outcome.findings[0]?.count).toBeGreaterThan(0)
  })

  test('CI behind a push is said by the lint and is no finding', async () => {
    const text = GOOD.replace('full: make check }', 'full: make check, ci: true }')
    const outcome = await projectProbe(TOOLS, repo({ 'project.yaml': text, Makefile: MAKEFILE }))
    expect(outcome.outcome).toBe('clean')
  })

  test('a retired key is a warning finding', async () => {
    const text = GOOD.replace('deploy:\n', 'deploy:\n  migrations: [db]\n')
    const { evidence } = await lines({ 'project.yaml': text, Makefile: MAKEFILE })
    expect(evidence).toEqual([
      'project.yaml:4: deploy.migrations is retired: the factory accepts it and reads nothing from it; remove it',
    ])
  })

  test('a make target the Makefile lacks', async () => {
    const { evidence } = await lines({ 'project.yaml': GOOD, Makefile: MAKEFILE.replace('check-fast:\n\ttrue\n', '') })
    expect(evidence).toHaveLength(1)
    expect(evidence[0]).toContain('make check-fast: the Makefile has no target check-fast')
  })

  test('a header citing a missing document', async () => {
    const text = `# the reason is in docs/missing.md\n${GOOD}`
    const { evidence } = await lines({ 'project.yaml': text, Makefile: MAKEFILE })
    expect(evidence).toHaveLength(1)
    expect(evidence[0]).toContain('project.yaml:1: a comment cites docs/missing.md, which does not exist')
    const green = await projectProbe(TOOLS, repo({ 'project.yaml': text, Makefile: MAKEFILE, 'docs/missing.md': 'x' }))
    expect(green.outcome).toBe('clean')
  })

  test('a doctor target the file does not name', async () => {
    const { evidence } = await lines({ 'project.yaml': GOOD.replace('doctor: make doctor\n', ''), Makefile: MAKEFILE })
    expect(evidence).toHaveLength(1)
    expect(evidence[0]).toContain('the Makefile defines `doctor` but the file does not name it')
  })

  test('a verify target no deploy target names', async () => {
    const text = GOOD.replace('  targets:\n    - { name: mini, verify: make verify }\n', '')
    const { evidence } = await lines({ 'project.yaml': text, Makefile: MAKEFILE })
    expect(evidence).toHaveLength(1)
    expect(evidence[0]).toContain('no deploy target names `verify: make verify`')
    const none = await projectProbe(
      TOOLS,
      repo({ 'project.yaml': text.replace('mode: make', 'mode: none'), Makefile: MAKEFILE }),
    )
    expect(none.outcome).toBe('clean')
  })

  test('targets under a mode that deploys nothing', async () => {
    const { evidence } = await lines({ 'project.yaml': GOOD.replace('mode: make', 'mode: none'), Makefile: MAKEFILE })
    expect(evidence).toHaveLength(1)
    expect(evidence[0]).toContain('deploy.mode is none')
  })

  test('a constant without its reason, and with one', async () => {
    const bare = `${GOOD}leads: 12\nbudgets:\n  fast: 5m\n`
    const { evidence } = await lines({ 'project.yaml': bare, Makefile: MAKEFILE })
    expect(evidence.map((line) => line.split(' with no')[0])).toEqual([
      'project.yaml:9: leads is set to 12',
      'project.yaml:11: budgets.fast is set to 5m',
    ])
    const reasoned = `${GOOD}leads: 12 # one signing keychain\n# the throughput loop\nbudgets:\n  fast: 5m\n`
    const green = await projectProbe(TOOLS, repo({ 'project.yaml': reasoned, Makefile: MAKEFILE }))
    expect(green.outcome).toBe('clean')
  })

  test('a leads whose comment names the merge window is an advisory warning of the lint, and files nothing', async () => {
    const windowed = `${GOOD}ship:\n  - { via: pr }\nleads: 12 # the merge window\n`
    const { warnings } = await checkProject(windowed, null, { readFile: async () => '' })
    expect(warnings).toEqual([
      expect.objectContaining({
        advisory: true,
        path: ['leads'],
        message: expect.stringContaining('factory merge-lock'),
      }),
    ])
    expect(warnings[0]?.line).toBe(11)
    const outcome = await projectProbe(TOOLS, repo({ 'project.yaml': windowed, Makefile: MAKEFILE }))
    expect(outcome.outcome).toBe('clean')
  })

  test('a citation of a sibling repo resolves beside the main checkout, also from a linked worktree', async () => {
    const cited = `${GOOD}# the reason is in repo-b docs/why.md\n`
    const main = repo({ 'project.yaml': cited, Makefile: MAKEFILE })
    const sibling = join(dirname(main), 'repo-b')
    mkdirSync(join(sibling, 'docs'), { recursive: true })
    writeFileSync(join(sibling, 'project.yaml'), 'apiVersion: factory/v2\nname: repo-b\n')
    writeFileSync(join(sibling, 'docs', 'why.md'), 'why\n')
    expect((await projectProbe(TOOLS, main)).outcome).toBe('clean')
    // the hygiene pass reads a throwaway worktree that lives elsewhere: the sibling is still found beside the main checkout
    const linked = join(base, `throwaway-${++counter}`)
    git(main, ['worktree', 'add', '-q', '--detach', linked])
    expect((await projectProbe(TOOLS, linked)).outcome).toBe('clean')
  })

  test('the name is compared with the main checkout, also from a linked worktree', async () => {
    const main = repo({ 'project.yaml': GOOD, Makefile: MAKEFILE })
    const linked = join(dirname(main), 'throwaway-1a2b3c4-xyz')
    git(main, ['worktree', 'add', '-q', '--detach', linked])
    expect((await projectProbe(TOOLS, linked)).outcome).toBe('clean')
    const wrong = repo({ 'project.yaml': GOOD.replace('name: repo-a', 'name: repo-b'), Makefile: MAKEFILE })
    const outcome = await projectProbe(TOOLS, wrong)
    expect(outcome.findings[0]?.lines[0]).toContain('name is "repo-b", the repo is "repo-a"')
  })
})
