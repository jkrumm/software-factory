import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createHygieneChecker } from '../../src/adapters/hygiene/index.ts'
import { defaultTools } from '../../src/adapters/hygiene/git.ts'
import { dependabotProbe } from '../../src/adapters/hygiene/probes/dependabot.ts'
import { dependabotProcedure, memberLines } from '../../src/domains/hygiene/dependabot.ts'
import { batchSignalText, probeSection } from '../../src/domains/hygiene/hygiene.ts'
import type { ProbeFinding } from '../../src/domains/hygiene/hygiene-model.ts'
import { shipMember } from '../../src/app/quality-member.ts'
import type { StoredProject } from '../../src/domains/planning/sync.ts'
import { rootedRepos } from '../../src/adapters/git/repos.ts'

let base: string
let counter = 0

const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
}

function git(cwd: string, args: string[]): string {
  const result = Bun.spawnSync(['git', ...args], { cwd, env: { ...process.env, ...ID } })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

/** A committed repo whose origin is `remote`; the probe reads the remote's URL and nothing of the files. */
function repo(remote: string): string {
  const dir = join(base, `repo-${++counter}`)
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q', '-b', 'master'])
  writeFileSync(join(dir, 'README.md'), '# x\n')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '-m', 'init'])
  git(dir, ['remote', 'add', 'origin', remote])
  return dir
}

const REMOTE = 'https://token@github.com/example-org/work-repo-1.git'

/** A `gh` that records its arguments and `GH_CONFIG_DIR`, prints `stdout` and exits `exit`. */
function fakeGh(stdout: string, exit = 0): { gh: string; seen: () => { args: string; config: string } } {
  const dir = join(base, `gh-${++counter}`)
  mkdirSync(dir)
  writeFileSync(join(dir, 'out.json'), stdout)
  const gh = join(dir, 'gh')
  writeFileSync(
    gh,
    `#!/bin/sh\necho "$*" > "${dir}/args"\necho "\${GH_CONFIG_DIR:-unset}" > "${dir}/config"\ncat "${dir}/out.json"\nexit ${exit}\n`,
  )
  chmodSync(gh, 0o755)
  return {
    gh,
    seen: () => ({
      args: readFileSync(join(dir, 'args'), 'utf8').trim(),
      config: readFileSync(join(dir, 'config'), 'utf8').trim(),
    }),
  }
}

/** The one run of a project with no members. */
const ownRun = async (...args: Parameters<typeof dependabotProbe>) => {
  const runs = await dependabotProbe(...args)
  expect(runs.map((run) => run.covers)).toEqual(['dependabot'])
  const outcome = runs[0]?.outcome
  if (!outcome) throw new Error('the probe gave no run')
  return outcome
}

const pr = (number: number, title: string, labels: string[] = ['dependencies']) => ({
  number,
  title,
  url: `https://github.com/example-org/work-repo-1/pull/${number}`,
  createdAt: '2026-12-21T05:00:12Z',
  labels: labels.map((name) => ({ name })),
  author: { login: 'app/dependabot' },
})

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'factory-dependabot-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('the dependabot probe reads GitHub, not the checkout', () => {
  test('open pull requests are red: one line each, the count, the procedure, and the work account', async () => {
    const fake = fakeGh(
      JSON.stringify([pr(161, 'Bump zod from 4.1.0 to 4.1.1'), pr(156, 'Bump vite from 7.0.1 to 7.0.2')]),
    )
    const outcome = await ownRun({ ...defaultTools(), gh: fake.gh }, repo(REMOTE), {
      ghConfigDir: '/cfg/gh-work',
    })
    expect(outcome.outcome).toBe('found')
    const [found] = outcome.findings
    expect(found).toMatchObject({ probe: 'dependabot', key: 'dependabot', count: 2 })
    expect(found?.lines).toEqual([
      '#156 Bump vite from 7.0.1 to 7.0.2 (opened 2026-12-21, dependencies) https://github.com/example-org/work-repo-1/pull/156',
      '#161 Bump zod from 4.1.0 to 4.1.1 (opened 2026-12-21, dependencies) https://github.com/example-org/work-repo-1/pull/161',
    ])
    expect(found?.plan).toEqual(dependabotProcedure())
    expect(found?.reproduce).toBe('gh pr list --repo example-org/work-repo-1 --author app/dependabot --state open')
    const { args, config } = fake.seen()
    expect(args).toContain('pr list --repo example-org/work-repo-1 --author app/dependabot --state open')
    expect(args).toContain('--json number,title,url,createdAt,labels')
    expect(config).toBe('/cfg/gh-work')
  })

  test('an open pull request labelled escalated is held: named in the run, no finding, green when every open one is held', async () => {
    const outcome = await ownRun(
      {
        ...defaultTools(),
        gh: fakeGh(
          JSON.stringify([
            pr(157, 'Bump a', ['dependencies', 'escalated']),
            pr(158, 'Bump b', ['dependencies', 'escalated']),
          ]),
        ).gh,
      },
      repo(REMOTE),
    )
    expect(outcome).toMatchObject({ outcome: 'clean', findings: [] })
    expect(outcome.detail).toBe(
      'no open Dependabot pull request is red; 2 held as escalated: #157 (dependencies, escalated), #158 (dependencies, escalated)',
    )
  })

  test('one unlabelled open pull request is red; the held one is named in the detail, not in the finding', async () => {
    const outcome = await ownRun(
      {
        ...defaultTools(),
        gh: fakeGh(
          JSON.stringify([pr(157, 'Bump a', ['dependencies', 'escalated']), pr(161, 'Bump zod from 4.1.0 to 4.1.1')]),
        ).gh,
      },
      repo(REMOTE),
    )
    expect(outcome.outcome).toBe('found')
    expect(outcome.detail).toBe(
      '1 open Dependabot pull request(s); 1 held as escalated: #157 (dependencies, escalated)',
    )
    expect(outcome.findings).toHaveLength(1)
    expect(outcome.findings[0]).toMatchObject({ probe: 'dependabot', key: 'dependabot', count: 1 })
    expect(outcome.findings[0]?.lines).toEqual([
      '#161 Bump zod from 4.1.0 to 4.1.1 (opened 2026-12-21, dependencies) https://github.com/example-org/work-repo-1/pull/161',
    ])
  })

  test('held pull requests cannot hide an unheld one: the listing reads past the cap', async () => {
    const held = Array.from({ length: 101 }, (_, i) => pr(i + 1, 'Bump x', ['dependencies', 'escalated']))
    const outcome = await ownRun(
      { ...defaultTools(), gh: fakeGh(JSON.stringify([...held, pr(200, 'Bump zod')])).gh },
      repo(REMOTE),
    )
    expect(outcome.outcome).toBe('found')
    expect(outcome.findings[0]).toMatchObject({ count: 1 })
  })

  test('a full listing of held pull requests is failed, never green', async () => {
    const held = Array.from({ length: 1000 }, (_, i) => pr(i + 1, 'Bump x', ['dependencies', 'escalated']))
    const outcome = await ownRun({ ...defaultTools(), gh: fakeGh(JSON.stringify(held)).gh }, repo(REMOTE))
    expect(outcome.outcome).toBe('failed')
  })

  test('a full listing of open pull requests says more than the listing', async () => {
    const open = Array.from({ length: 1000 }, (_, i) => pr(i + 1, 'Bump x'))
    const outcome = await ownRun({ ...defaultTools(), gh: fakeGh(JSON.stringify(open)).gh }, repo(REMOTE))
    expect(outcome.detail).toBe('more than 1000 open Dependabot pull request(s)')
    expect(outcome.findings[0]?.count).toBe(100)
  })

  test('the listing asks gh for the whole read window, not the cap', async () => {
    const fake = fakeGh('[]')
    await ownRun({ ...defaultTools(), gh: fake.gh }, repo(REMOTE))
    expect(fake.seen().args).toContain('--limit 1000')
  })

  test('every held pull request is counted, though only the first 100 are named', async () => {
    const held = Array.from({ length: 101 }, (_, i) => pr(i + 1, 'Bump x', ['dependencies', 'escalated']))
    const outcome = await ownRun({ ...defaultTools(), gh: fakeGh(JSON.stringify(held)).gh }, repo(REMOTE))
    expect(outcome.outcome).toBe('clean')
    expect(outcome.detail).toContain('101 held as escalated: #1 (dependencies, escalated)')
    expect(outcome.detail).toContain(', and more')
  })

  test('more open pull requests than the cap are counted as "more than" the cap, never as the cap', async () => {
    const many = Array.from({ length: 101 }, (_, i) => pr(i + 1, 'Bump x'))
    const outcome = await ownRun({ ...defaultTools(), gh: fakeGh(JSON.stringify(many)).gh }, repo(REMOTE))
    expect(outcome.detail).toBe('more than 100 open Dependabot pull request(s)')
    expect(outcome.findings[0]?.count).toBe(100)
  })

  test("a repo that is not a work repo gets the host's own gh account", async () => {
    const fake = fakeGh('[]')
    await ownRun({ ...defaultTools(), gh: fake.gh }, repo(REMOTE))
    expect(fake.seen().config).not.toBe('/cfg/gh-work')
  })

  test('no open pull request is green', async () => {
    const outcome = await ownRun({ ...defaultTools(), gh: fakeGh('[]').gh }, repo(REMOTE))
    expect(outcome).toMatchObject({ outcome: 'clean', findings: [] })
  })

  test('a gh that fails, answers no JSON or an unexpected shape, or a remote that is not GitHub, is failed, never green', async () => {
    const tools = (stdout: string, exit = 0) => ({ ...defaultTools(), gh: fakeGh(stdout, exit).gh })
    expect((await ownRun(tools('', 1), repo(REMOTE))).outcome).toBe('failed')
    expect((await ownRun(tools('not json'), repo(REMOTE))).outcome).toBe('failed')
    expect((await ownRun(tools('{"a":1}'), repo(REMOTE))).outcome).toBe('failed')
    expect((await ownRun(tools('[]'), repo('https://example.com/a/b.git'))).outcome).toBe('failed')
  })
})

describe('the procedure the finding carries', () => {
  test('is numbered, names the merge, the escalation to Jira and the lessons', () => {
    const lines = dependabotProcedure()
    expect(lines.slice(1).map((line) => line.slice(0, 2))).toEqual(['1.', '2.', '3.', '4.', '5.', '6.', '7.'])
    const text = lines.join('\n')
    for (const part of [
      'npm run deps:align-vite-plus',
      'npm run validate',
      'Bump everything on the lead branch in one change',
      'list the open Dependabot pull requests again',
      'gh label create escalated --force',
      'gh pr edit <n> --add-label escalated',
      'git diff origin/main -- package-lock.json',
      'gh pr list --author app/dependabot --state open',
      'epx jira create',
      "epx jira transition <KEY> 'In Progress' --commit",
      '.github/dependabot.yml',
      'prompts/dependency.md',
      'factory signal file --repo <its project>',
      'before each `factory land`',
      'factory signal file --repo software-factory',
      'Lessons',
    ]) {
      expect(text).toContain(part)
    }
    expect(text).not.toContain('gh pr merge <n>')
  })
})

describe('the sweep runs the probe only where the project names it', () => {
  const checkout = (remote: string) => ({ path: repo(remote), ref: 'abc', source: '/unused' })
  const checker = (gh: string) =>
    createHygieneChecker({
      repos: rootedRepos([join(base, 'repos')]),
      workDir: join(base, 'data'),
      gh,
      workGhConfigDir: '/cfg/gh-work',
    })

  test('only: [dependabot] runs that probe alone and reads no document', async () => {
    const fake = fakeGh(JSON.stringify([pr(156, 'Bump vite from 7.0.1 to 7.0.2')]))
    const report = await checker(fake.gh).sweep(checkout(REMOTE), { only: ['dependabot'], work: true, scope: 'full' })
    expect(report.runs.map((run) => [run.probe, run.outcome])).toEqual([['dependabot', 'found']])
    expect(report.findings.map((f) => f.key)).toEqual(['dependabot'])
    expect(report.stale).toEqual([])
    expect(report.slop).toEqual([])
    expect(fake.seen().config).toBe('/cfg/gh-work')
  })

  test('a gh that cannot start is a failed run of the probe, never an error of the sweep and never green', async () => {
    const report = await checker(join(base, 'no-such-gh')).sweep(checkout(REMOTE), { only: ['dependabot'] })
    expect(report.runs).toMatchObject([{ probe: 'dependabot', outcome: 'failed' }])
    expect(report.findings).toEqual([])
  })

  test('the daily sweep of the whole catalogue never runs it', async () => {
    const fake = fakeGh('[]')
    const report = await checker(fake.gh).sweep(checkout(REMOTE), { scope: 'daily' })
    expect(report.runs.length).toBeGreaterThan(0)
    expect(report.runs.map((run) => run.probe)).not.toContain('dependabot')
  })
})

describe('a home project asks GitHub for each member repo', () => {
  const SLUGS = { with: 'example-org/with-pulls', without: 'example-org/no-pulls' }

  /** A `gh` that answers per slug: one open pull request for `with`, none for the others. */
  function memberGh(): string {
    const dir = join(base, `gh-${++counter}`)
    mkdirSync(dir)
    writeFileSync(join(dir, 'open.json'), JSON.stringify([pr(7, 'Bump zod from 4.1.0 to 4.1.1')]))
    const gh = join(dir, 'gh')
    writeFileSync(gh, `#!/bin/sh\ncase "$*" in *"${SLUGS.with} "*) cat "${dir}/open.json" ;; *) echo '[]' ;; esac\n`)
    chmodSync(gh, 0o755)
    return gh
  }

  /** A home checkout under the repo roots with its clones in the git-ignored `repos/`. */
  function home(members: Record<string, string>): string {
    const dir = join(base, 'repos', `home-${++counter}`)
    mkdirSync(join(dir, 'repos'), { recursive: true })
    git(dir, ['init', '-q', '-b', 'master'])
    // a fixture adds a worktree: git's auto maintenance would prune its record mid-add (see stale.test.ts)
    git(dir, ['config', 'maintenance.auto', 'false'])
    writeFileSync(join(dir, '.gitignore'), 'repos/\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-q', '-m', 'init'])
    git(dir, ['remote', 'add', 'origin', 'https://github.com/example-org/home.git'])
    for (const [name, slug] of Object.entries(members)) {
      git(join(dir, 'repos'), ['clone', '-q', repo('https://example.com/seed.git'), name])
      git(join(dir, 'repos', name), ['remote', 'set-url', 'origin', `https://github.com/${slug}.git`])
    }
    return dir
  }

  const member = (name: string) => ({ path: `repos/${name}`, merge: 'person', dependabot: 'factory' }) as const

  test('a member with open pull requests files its own finding, one without files none', async () => {
    const dir = home(SLUGS)
    const runs = await dependabotProbe({ ...defaultTools(), gh: memberGh() }, dir, {
      members: [member('with'), member('without')],
    })
    expect(runs.map((run) => [run.covers, run.outcome.outcome])).toEqual([
      ['dependabot', 'clean'],
      ['dependabot:repos/with', 'found'],
      ['dependabot:repos/without', 'clean'],
    ])
    // the own run's key is a prefix of the members': it speaks for none of them
    expect(runs[0]?.outcome.unjudged).toEqual(['dependabot:repos/with', 'dependabot:repos/without'])
    const findings = runs.flatMap((run) => run.outcome.findings)
    expect(findings.map((found) => [found.key, found.count])).toEqual([['dependabot:repos/with', 1]])
    expect(findings[0]?.plan).toEqual(memberLines(member('with')))
    expect(findings[0]?.procedure).toEqual(dependabotProcedure())
    expect(findings[0]?.plan?.join('\n')).toContain('gh pr checkout <n>')
    expect(findings[0]?.plan?.join('\n')).toContain('--repo with --commit <sha>')
    const many = Array.from({ length: 8 }, (_, i) => ({
      ...findings[0],
      key: `dependabot:repos/m${i}`,
    })) as ProbeFinding[]
    const text = batchSignalText(
      many.map((found) => probeSection(found)),
      { repo: 'home', ref: 'abc' },
    )
    expect(text.split(dependabotProcedure().join('\n'))).toHaveLength(2)
    expect(text.length).toBeLessThan(20_000)
  })

  test('a member that cannot be read is a failed run naming it, and the others are still judged', async () => {
    const dir = home({ with: SLUGS.with })
    mkdirSync(join(dir, 'repos', 'plain'))
    symlinkSync(repo(REMOTE), join(dir, 'repos', 'out'))
    const runs = await dependabotProbe({ ...defaultTools(), gh: memberGh() }, dir, {
      members: [member('gone'), member('plain'), member('out'), member('with')],
    })
    expect(runs.slice(1).map((run) => [run.outcome.outcome, run.outcome.detail])).toEqual([
      ['failed', 'repos/gone: there is no such checkout'],
      ['failed', 'repos/plain: the directory is no git checkout'],
      ['failed', 'repos/out: the path leads out of the checkout'],
      ['found', 'repos/with: 1 open Dependabot pull request(s)'],
    ])
  })

  test("the sweep's throwaway worktree finds the members in the project's main checkout", async () => {
    const dir = home({ with: SLUGS.with })
    const worktree = join(base, `tree-${++counter}`)
    git(dir, ['worktree', 'add', '-q', '--detach', worktree])
    const checker = createHygieneChecker({
      repos: rootedRepos([join(base, 'repos')]),
      workDir: join(base, 'data'),
      gh: memberGh(),
    })
    const report = await checker.sweep(
      { path: worktree, ref: 'abc', source: '/unused' },
      { only: ['dependabot'], members: [member('with')] },
    )
    expect(report.findings.map((found) => found.key)).toEqual(['dependabot:repos/with'])
    expect(report.runs.map((run) => run.covers)).toEqual(['dependabot', 'dependabot:repos/with'])
  })

  test('a member is found again by the name a ship stores, and only for its own home project', async () => {
    const dir = home({ with: SLUGS.with })
    const stored = {
      name: basename(dir),
      repo: dir,
      source: 'local',
      project: { members: [member('with')] },
    } as unknown as StoredProject
    const name = await shipMember([stored], dir, 'with')
    expect(name).toBe(`${basename(dir)}/repos/with`)
    expect(await shipMember([stored], dir, 'other')).toBeNull()
    const located = await rootedRepos([join(base, 'repos')]).locate(name ?? '')
    expect(located).toEqual({ ok: true, value: realpathSync(join(dir, 'repos', 'with')) })
    const allowed = await rootedRepos([], [dir]).locate(name ?? '')
    expect(allowed.ok).toBe(true)
  })
})
