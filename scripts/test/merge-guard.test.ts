import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SHARED_NUMBERS as MIGRATOR_SHARED } from '../../apps/server/src/adapters/postgres/migrate.ts'
import {
  evaluate,
  headRunsOf,
  masterRed,
  nextFree,
  renumberPlan,
  SHARED_NUMBERS as GUARD_SHARED,
  type CiRun,
  type GuardPorts,
} from '../merge-guard.ts'

const GREEN: CiRun = { status: 'completed', conclusion: 'success', url: 'https://ci/green' }
const RED: CiRun = { status: 'completed', conclusion: 'failure', url: 'https://ci/red' }
const RUNNING: CiRun = { status: 'in_progress', conclusion: '', url: 'https://ci/running' }
const CANCELLED: CiRun = { status: 'completed', conclusion: 'cancelled', url: 'https://ci/cancelled' }

let root = ''

function git(cwd: string, ...args: string[]): string {
  const out = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`)
  return out.stdout.trim()
}

/** A bare origin with master holding 0001 and 0002, and a clone per lead. */
async function lead(name: string): Promise<string> {
  const dir = join(root, name)
  git(root, 'clone', '-q', join(root, 'origin.git'), dir)
  git(dir, 'config', 'user.email', 'lead@example.com')
  git(dir, 'config', 'user.name', name)
  return dir
}

async function commit(dir: string, files: Record<string, string>, message: string): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true })
    await writeFile(join(dir, path), text)
  }
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', message)
}

function portsFor(cwd: string, runs: CiRun[] | null, head: CiRun[] | null = [GREEN]): GuardPorts {
  return {
    git(args) {
      const out = spawnSync('git', args, { cwd, encoding: 'utf8' })
      return out.status === 0 ? out.stdout.trim() : null
    },
    ciRuns: () => runs,
    headRuns: () => head,
    jobs: (runId) => (runId === '9' ? [{ conclusion: 'cancelled', steps: [] }] : null),
  }
}

beforeEach(async () => {
  root = await mkdtemp('/tmp/factory-merge-guard-')
  git(root, 'init', '-q', '--bare', '-b', 'master', 'origin.git')
  const seed = await lead('seed')
  git(seed, 'checkout', '-q', '-b', 'master')
  await commit(
    seed,
    { 'apps/server/migrations/0001_a.sql': 'select 1', 'apps/server/migrations/0002_b.sql': 'select 2' },
    'seed',
  )
  git(seed, 'push', '-q', 'origin', 'master')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A lead on its own branch off master that adds one migration and fetches. */
async function leadAdding(name: string, file: string): Promise<string> {
  const dir = await lead(name)
  git(dir, 'checkout', '-q', '-b', `factory/${name}`)
  await commit(dir, { [`apps/server/migrations/${file}`]: 'select 3' }, `add ${file}`)
  return dir
}

describe('MERGE_GUARD_WORKFLOW', () => {
  test('a value that is no workflow file name exits 2, never falls back to ci.yml', () => {
    const out = spawnSync('bun', [join(import.meta.dir, '..', 'merge-guard.ts'), '--no-fetch'], {
      encoding: 'utf8',
      env: { ...process.env, MERGE_GUARD_WORKFLOW: 'build' },
    })
    expect(out.status).toBe(2)
    expect(out.stderr).toContain('MERGE_GUARD_WORKFLOW is not a workflow file name: build')
  })
})

describe('two leads adding migrations', () => {
  test('the first to merge is clear; the next free number moves past it for the second', async () => {
    const one = await leadAdding('one', '0003_one.sql')
    const two = await leadAdding('two', '0003_two.sql')
    git(one, 'fetch', '-q', 'origin', 'master')
    expect(evaluate(portsFor(one, [GREEN]))).toEqual({ refusals: [], nextMigration: '0004' })

    git(one, 'push', '-q', 'origin', 'HEAD:master')
    git(two, 'fetch', '-q', 'origin', 'master')
    expect(nextFree(portsFor(two, [GREEN]))).toBe('0004')
  })

  test('a number below the newest on master is refused, even a free one: the migrator would not apply it', async () => {
    const later = await leadAdding('later', '0004_later.sql')
    const earlier = await leadAdding('earlier', '0003_earlier.sql')
    git(later, 'push', '-q', 'origin', 'HEAD:master')
    git(earlier, 'fetch', '-q', 'origin', 'master')
    git(earlier, 'rebase', '-q', 'origin/master')

    expect(evaluate(portsFor(earlier, [GREEN])).refusals).toEqual([
      expect.stringContaining('0003_earlier.sql sorts before 0004_later.sql on master: rename it to 0005_'),
    ])

    git(earlier, 'mv', 'apps/server/migrations/0003_earlier.sql', 'apps/server/migrations/0005_earlier.sql')
    git(earlier, 'commit', '-q', '-am', 'take the next number')
    expect(evaluate(portsFor(earlier, [GREEN])).refusals).toEqual([])
  })

  test('the colliding branch is refused with the free number, then clears after the rename', async () => {
    const one = await leadAdding('one', '0003_one.sql')
    const two = await leadAdding('two', '0003_two.sql')
    git(one, 'push', '-q', 'origin', 'HEAD:master')
    git(two, 'fetch', '-q', 'origin', 'master')
    git(two, 'rebase', '-q', 'origin/master')

    const refused = evaluate(portsFor(two, [GREEN]))
    expect(refused.nextMigration).toBe('0004')
    expect(refused.refusals).toEqual([
      expect.stringContaining('0003_two.sql takes 0003, which master already uses: rename it to 0004_'),
    ])

    git(two, 'mv', 'apps/server/migrations/0003_two.sql', 'apps/server/migrations/0004_two.sql')
    git(two, 'commit', '-q', '-am', 'take the next number')
    expect(evaluate(portsFor(two, [GREEN])).refusals).toEqual([])
  })

  test('a branch repeating its own number is refused', async () => {
    const dir = await leadAdding('solo', '0003_a.sql')
    await commit(dir, { 'apps/server/migrations/0003_b.sql': 'select 4' }, 'again')
    git(dir, 'fetch', '-q', 'origin', 'master')
    expect(evaluate(portsFor(dir, [GREEN])).refusals).toEqual([expect.stringContaining('repeats the number 0003')])
  })
})

describe('renumberPlan', () => {
  test('a colliding migration takes the number past the highest on master', async () => {
    const one = await leadAdding('one', '0003_one.sql')
    const two = await leadAdding('two', '0003_two.sql')
    git(one, 'push', '-q', 'origin', 'HEAD:master')
    git(two, 'fetch', '-q', 'origin', 'master')
    git(two, 'rebase', '-q', 'origin/master')
    expect(renumberPlan(portsFor(two, [GREEN]))).toEqual([
      { from: 'apps/server/migrations/0003_two.sql', to: 'apps/server/migrations/0004_two.sql' },
    ])
  })

  test('the branch keeps its own order: every migration from the first refused one moves', async () => {
    const one = await leadAdding('one', '0003_one.sql')
    const two = await leadAdding('two', '0003_a.sql')
    await commit(two, { 'apps/server/migrations/0004_b.sql': 'select 4' }, 'add 0004_b.sql')
    git(one, 'push', '-q', 'origin', 'HEAD:master')
    git(two, 'fetch', '-q', 'origin', 'master')
    git(two, 'rebase', '-q', 'origin/master')
    expect(renumberPlan(portsFor(two, [GREEN]))).toEqual([
      { from: 'apps/server/migrations/0003_a.sql', to: 'apps/server/migrations/0004_a.sql' },
      { from: 'apps/server/migrations/0004_b.sql', to: 'apps/server/migrations/0005_b.sql' },
    ])
  })

  test('a number below the newest on master moves too, and free numbers move nothing', async () => {
    const later = await leadAdding('later', '0004_later.sql')
    const earlier = await leadAdding('earlier', '0003_earlier.sql')
    git(later, 'push', '-q', 'origin', 'HEAD:master')
    git(earlier, 'fetch', '-q', 'origin', 'master')
    git(earlier, 'rebase', '-q', 'origin/master')
    expect(renumberPlan(portsFor(earlier, [GREEN]))).toEqual([
      { from: 'apps/server/migrations/0003_earlier.sql', to: 'apps/server/migrations/0005_earlier.sql' },
    ])
    const fine = await leadAdding('fine', '0005_fine.sql')
    git(fine, 'fetch', '-q', 'origin', 'master')
    git(fine, 'rebase', '-q', 'origin/master')
    expect(renumberPlan(portsFor(fine, [GREEN]))).toEqual([])
  })

  test('a branch that does not contain origin/master has nothing to renumber yet', async () => {
    const one = await leadAdding('one', '0003_one.sql')
    const two = await leadAdding('two', '0003_two.sql')
    git(one, 'push', '-q', 'origin', 'HEAD:master')
    git(two, 'fetch', '-q', 'origin', 'master')
    expect(renumberPlan(portsFor(two, [GREEN]))).toEqual([])
  })
})

describe('master moved', () => {
  test('a branch that does not contain origin/master is refused until rebased', async () => {
    const one = await leadAdding('one', '0003_one.sql')
    const two = await leadAdding('two', '0004_two.sql')
    git(one, 'push', '-q', 'origin', 'HEAD:master')
    git(two, 'fetch', '-q', 'origin', 'master')
    expect(evaluate(portsFor(two, [GREEN])).refusals).toEqual([expect.stringContaining('master moved')])
    git(two, 'rebase', '-q', 'origin/master')
    expect(evaluate(portsFor(two, [GREEN])).refusals).toEqual([])
  })
})

describe('master red', () => {
  test('a merge while master is red is refused with the run, unless it fixes master', async () => {
    const dir = await leadAdding('one', '0003_one.sql')
    git(dir, 'fetch', '-q', 'origin', 'master')
    const refused = evaluate(portsFor(dir, [RED, GREEN]))
    expect(refused.refusals).toEqual([expect.stringContaining("master's last CI run is failure (https://ci/red)")])
    expect(evaluate(portsFor(dir, [RED]), { allowRed: true }).refusals).toEqual([])
  })

  test('a running master is no refusal; unreadable is; a finished run decides; cancelled is skipped', () => {
    expect(masterRed([RUNNING, GREEN])).toBeNull()
    expect(masterRed([RUNNING, RED])).toContain('failure')
    expect(masterRed(null)).toContain('cannot be read')
    expect(masterRed([])).toBeNull()
    // a red the server found flaky counts as green
    expect(masterRed([RED], undefined, () => true)).toBeNull()
    expect(masterRed([CANCELLED, GREEN])).toBeNull()
    expect(masterRed([CANCELLED, RED])).toContain('failure')
  })

  test('a failed run no runner took is passed over; one whose jobs cannot be read stays red', () => {
    const unacquired: CiRun = {
      status: 'completed',
      conclusion: 'failure',
      url: 'https://github.com/o/r/actions/runs/9',
    }
    const unread: CiRun = { ...unacquired, url: 'https://github.com/o/r/actions/runs/8' }
    const jobs: GuardPorts['jobs'] = (id) => (id === '9' ? [{ conclusion: 'cancelled', steps: [] }] : null)
    expect(masterRed([unacquired, GREEN], jobs)).toBeNull()
    expect(masterRed([unacquired, RED], jobs)).toContain('https://ci/red')
    expect(masterRed([unread, GREEN], jobs)).toContain('runs/8')
  })

  test('a running master with a green head clears; allow-red skips master only', async () => {
    const dir = await leadAdding('one', '0003_one.sql')
    git(dir, 'fetch', '-q', 'origin', 'master')
    expect(evaluate(portsFor(dir, [RUNNING], [GREEN])).refusals).toEqual([])
    expect(evaluate(portsFor(dir, [RED], [RED]), { allowRed: true }).refusals).toEqual([
      expect.stringContaining('finished failure (https://ci/red)'),
    ])
  })
})

describe('a repo with a batch', () => {
  const NOW = Date.parse('2027-01-02T10:00:00Z')
  const red = (minutes: number): CiRun => ({ ...RED, updatedAt: new Date(NOW - minutes * 60_000).toISOString() })

  async function refusals(batch: boolean, runs: CiRun[]): Promise<string[]> {
    const seed = await lead(`seed-${batch}`)
    const workflows = {
      '.github/workflows/ci.yml': 'on: push\n',
      '.github/workflows/full.yml': 'on: workflow_dispatch\n',
    }
    await commit(seed, { ...workflows, 'project.yaml': batch ? 'batch: { changes: 10 }\n' : 'name: app\n' }, 'setup')
    git(seed, 'push', '-q', 'origin', 'HEAD:master')
    const dir = await leadAdding(`batch-${batch}`, '0003_one.sql')
    git(dir, 'fetch', '-q', 'origin', 'master')
    return evaluate({ ...portsFor(dir, runs), now: () => NOW }).refusals
  }
  const REFUSED = [expect.stringContaining("master's last CI run is failure")]

  test('red for 119 minutes lands', async () => {
    expect(await refusals(true, [red(119), GREEN])).toEqual([])
  })

  test('red for 121 minutes, counted from the first red run, is refused', async () => {
    expect(await refusals(true, [red(3), red(121), GREEN])).toEqual(REFUSED)
  })

  test('without a batch a red run of a minute is refused', async () => {
    expect(await refusals(false, [red(1), GREEN])).toEqual(REFUSED)
  })

  test('where the CI workflow runs the batch, its push runs are no batch runs', async () => {
    const seed = await lead('seed-shared')
    await commit(
      seed,
      {
        '.github/workflows/ci.yml': 'on: [push, workflow_dispatch]\n',
        'project.yaml': 'batch: { workflow: ci.yml }\n',
      },
      'setup',
    )
    git(seed, 'push', '-q', 'origin', 'HEAD:master')
    const dir = await leadAdding('batch-shared', '0003_one.sql')
    git(dir, 'fetch', '-q', 'origin', 'master')
    const judged = (runs: CiRun[]) => evaluate({ ...portsFor(dir, runs), now: () => NOW }).refusals
    const full = { ...red(121), event: 'workflow_dispatch', displayTitle: `CI full run of ${'a'.repeat(40)}` }
    expect(judged([{ ...red(500), event: 'push', displayTitle: 'feat: x' }])).toEqual([])
    expect(judged([full])).toEqual(REFUSED)
  })

  test('a green or flaky run ends the streak; a red with no readable end gets no grace', () => {
    const none = () => null
    expect(masterRed([red(3), GREEN, red(500)], none, () => false, NOW)).toBeNull()
    const flaky = { ...red(500), url: 'https://ci/flaky' }
    expect(masterRed([red(3), flaky], none, (run) => run.url === flaky.url, NOW)).toBeNull()
    expect(masterRed([RED], none, () => false, NOW)).toContain('failure')
  })
})

describe('the head needs green CI', () => {
  let n = 0
  async function head(runs: CiRun[] | null): Promise<string[]> {
    const dir = await leadAdding(`head${n++}`, '0003_one.sql')
    git(dir, 'fetch', '-q', 'origin', 'master')
    return evaluate(portsFor(dir, [GREEN], runs)).refusals
  }

  test('green clears; cancelled then green clears', async () => {
    expect(await head([GREEN])).toEqual([])
    expect(await head([CANCELLED, GREEN])).toEqual([])
  })

  test('running, red, none and unreadable are refused with the reason', async () => {
    expect(await head([RUNNING])).toEqual([expect.stringContaining('still running (https://ci/running)')])
    expect(await head([RED])).toEqual([expect.stringContaining('green CI on the exact head')])
    expect(await head([])).toEqual([expect.stringContaining('CI has not run on')])
    expect(await head([CANCELLED])).toEqual([expect.stringContaining('CI has not run on')])
    expect(await head(null)).toEqual([expect.stringContaining('cannot be read')])
  })
})

test('the next free number is past master and the working tree', async () => {
  const dir = await leadAdding('one', '0009_far.sql')
  expect(nextFree(portsFor(dir, null))).toBe('0010')
})

describe('the head runs when the list misses them', () => {
  const HEAD = 'a'.repeat(40)
  const ci = (extra: Record<string, unknown> = {}) => ({
    head_sha: HEAD,
    path: '.github/workflows/ci.yml',
    status: 'completed',
    conclusion: 'success',
    html_url: 'https://github.com/o/app/actions/runs/46936293090',
    ...extra,
  })
  const ok = (out: unknown) => ({ out: JSON.stringify(out), missing: false })
  /** gh answers by endpoint: the commit list, the head's checks, then each run it links to. */
  const gh =
    (answers: {
      listed?: unknown
      checks?: unknown
      runs?: Record<string, { out: string | null; missing: boolean }>
    }) =>
    (args: string[]) => {
      // a list the caller does not answer for is one gh could not read
      if (args[0] === 'run') return answers.listed === undefined ? { out: null, missing: false } : ok(answers.listed)
      if (args[1]?.includes('/check-runs'))
        return answers.checks === undefined ? { out: null, missing: false } : ok(answers.checks)
      const id = args[1]?.split('/').pop() ?? ''
      return answers.runs?.[id] ?? { out: null, missing: true }
    }

  test('a run the commit list misses reads by id from the run the head check links to', () => {
    const read = gh({
      listed: [],
      checks: { check_runs: [{ details_url: 'https://github.com/o/app/actions/runs/46936293090/job/1' }] },
      runs: { '46936293090': ok(ci()) },
    })
    expect(headRunsOf(HEAD, read)).toEqual([
      { status: 'completed', conclusion: 'success', url: 'https://github.com/o/app/actions/runs/46936293090' },
    ])
  })

  test('a list that could not be read is answered by the run a head check links to', () => {
    const read = gh({
      checks: { check_runs: [{ details_url: 'https://github.com/o/app/actions/runs/46936293090/job/1' }] },
      runs: { '46936293090': ok(ci()) },
    })
    expect(headRunsOf(HEAD, read)).toEqual([
      { status: 'completed', conclusion: 'success', url: 'https://github.com/o/app/actions/runs/46936293090' },
    ])
  })

  test('a listed run is the answer alone: the checks are not read', () => {
    const read = gh({ listed: [{ status: 'completed', conclusion: 'success', url: 'https://ci/green' }], checks: null })
    expect(headRunsOf(HEAD, read)).toEqual([{ status: 'completed', conclusion: 'success', url: 'https://ci/green' }])
  })

  test("another workflow's run on the head, another head, and no run at all are no CI of this head", () => {
    const linked = (path: string, sha = HEAD) =>
      gh({
        listed: [],
        checks: { check_runs: [{ details_url: 'https://github.com/o/app/actions/runs/7/job/1' }] },
        runs: { '7': ok(ci({ path, head_sha: sha })) },
      })
    expect(headRunsOf(HEAD, linked('.github/workflows/other.yml'))).toEqual([])
    expect(headRunsOf(HEAD, linked('.github/workflows/ci.yml', 'b'.repeat(40)))).toEqual([])
    expect(headRunsOf(HEAD, gh({ listed: [], checks: { check_runs: [] } }))).toEqual([])
  })

  test('a read that fails is unreadable, not a head without a run; a 404 is a check of another repo', () => {
    const broken = gh({
      listed: [],
      checks: { check_runs: [{ details_url: 'https://github.com/o/app/actions/runs/7/job/1' }] },
      runs: { '7': { out: null, missing: false } },
    })
    expect(headRunsOf(HEAD, broken)).toBeNull()
    expect(headRunsOf(HEAD, gh({ listed: [], checks: undefined }))).toBeNull()
    const foreign = gh({
      listed: [],
      checks: {
        check_runs: [
          { details_url: 'https://github.com/o/app/actions/runs/7/job/1' },
          { details_url: 'https://github.com/other/app/actions/runs/8/job/1' },
        ],
      },
      runs: { '7': ok(ci({ html_url: 'https://github.com/o/app/actions/runs/7' })) },
    })
    expect(headRunsOf(HEAD, foreign)).toEqual([
      { status: 'completed', conclusion: 'success', url: 'https://github.com/o/app/actions/runs/7' },
    ])
  })
})

test('the guard shares its shared migration numbers with the migrator', () => {
  expect([...GUARD_SHARED].sort()).toEqual([...MIGRATOR_SHARED].sort())
})

describe('a rebase that brought in only disjoint files (merge-disjoint)', () => {
  /** A branch with its own file, then master gaining `theirs`, then the branch rebased onto it. */
  async function rebased(theirs: Record<string, string>): Promise<{ dir: string; proven: string }> {
    const dir = await lead('mine')
    git(dir, 'checkout', '-q', '-b', 'factory/1-1')
    await commit(dir, { 'apps/cli/src/mine.ts': 'mine' }, 'mine')
    const proven = git(dir, 'rev-parse', 'HEAD')
    const other = await lead('theirs')
    await commit(other, theirs, 'theirs')
    git(other, 'push', '-q', 'origin', 'master')
    git(dir, 'fetch', '-q', 'origin')
    git(dir, 'rebase', '-q', 'origin/master')
    return { dir, proven }
  }

  /** The proven head's CI is `proof`, every other commit's (the new base) is `base`. */
  const verdict = (dir: string, proven: string, proof: CiRun[] = [GREEN], base: CiRun[] = [RUNNING]) =>
    evaluate({ ...portsFor(dir, [GREEN]), headRuns: (sha) => (sha === proven ? proof : base) }, { proven }).refusals

  test('clears on the green CI of the head before the rebase, with master running or green', async () => {
    const { dir, proven } = await rebased({ 'apps/server/src/theirs.ts': 'theirs' })
    expect(verdict(dir, proven)).toEqual([])
    expect(verdict(dir, proven, [GREEN], [GREEN])).toEqual([])
  })

  test('refuses a proven head that was not green, and a base whose run is red, cancelled or missing', async () => {
    const { dir, proven } = await rebased({ 'apps/server/src/theirs.ts': 'theirs' })
    expect(verdict(dir, proven, [RUNNING])).toHaveLength(1)
    expect(verdict(dir, proven, [GREEN], [RED])).toHaveLength(1)
    expect(verdict(dir, proven, [GREEN], [CANCELLED])).toHaveLength(1)
    expect(verdict(dir, proven, [GREEN], [])).toHaveLength(1)
  })

  test.each([
    'packages/contract/src/capacity.ts',
    'apps/server/migrations/0003_theirs.sql',
    'bun.lock',
    'apps/cli/package.json',
    '.github/workflows/ci.yml',
    'oxfmt.config.ts',
    'apps/server/.oxlintrc.json',
    '.fallowrc.json',
    'scripts/boundaries.ts',
    'apps/console/scripts/copy.allow',
    'tests/support/state-guard.ts',
    'tests/e2e/global-setup.ts',
    'tests/e2e/fixtures.ts',
    'apps/server/test/leads/world.ts',
    '.basalt/record.txt',
  ])('refuses a rebase that brought in the shared file %s', async (path) => {
    const { dir, proven } = await rebased({ [path]: 'theirs' })
    expect(verdict(dir, proven)[0]).toContain('a shared file changed')
  })

  test('refuses a rebase that brought in a file the change touches', async () => {
    const dir = await lead('mine')
    git(dir, 'checkout', '-q', '-b', 'factory/1-1')
    await commit(dir, { 'docs/same.md': 'a\n\n\n\n\n\n\n\nb\n' }, 'seed the file')
    git(dir, 'push', '-q', 'origin', 'HEAD:master')
    await commit(dir, { 'docs/same.md': 'mine\n\n\n\n\n\n\n\nb\n' }, 'mine')
    const proven = git(dir, 'rev-parse', 'HEAD')
    const other = await lead('theirs')
    await commit(other, { 'docs/same.md': 'a\n\n\n\n\n\n\n\ntheirs\n' }, 'theirs')
    git(other, 'push', '-q', 'origin', 'master')
    git(dir, 'fetch', '-q', 'origin')
    git(dir, 'rebase', '-q', 'origin/master')
    expect(verdict(dir, proven)[0]).toContain('files the change touches: docs/same.md')
  })

  test('refuses a change that is not the one proven', async () => {
    const { dir, proven } = await rebased({ 'apps/server/src/theirs.ts': 'theirs' })
    await commit(dir, { 'apps/cli/src/mine.ts': 'edited' }, 'edit after the proof')
    expect(verdict(dir, proven)[0]).toContain('not the one')
  })
})

describe('a CI workflow that no push to master starts', () => {
  const ci = 'name: CI\non:\n  pull_request:\n  workflow_dispatch:\n'
  const deploy = 'name: Deploy\non:\n  push:\n    branches: [master]\n'
  const guard = async (workflows: Record<string, string>, runs: Record<string, CiRun[] | null>) => {
    const dir = await lead('moved')
    await commit(dir, workflows, 'workflows')
    git(dir, 'push', '-q', 'origin', 'master')
    const ports = portsFor(dir, [GREEN])
    return evaluate({ ...ports, ciRuns: (workflow) => runs[workflow] ?? null }).refusals
  }
  const files = { '.github/workflows/ci.yml': ci, '.github/workflows/deploy.yml': deploy }

  test('a red last run of the workflow a push starts refuses', async () => {
    const refusals = await guard(files, { 'ci.yml': [GREEN], 'deploy.yml': [RED] })
    expect(refusals).toEqual([expect.stringContaining('https://ci/red')])
  })

  test("the CI workflow's old red run judges nothing", async () => {
    expect(await guard(files, { 'ci.yml': [RED], 'deploy.yml': [GREEN] })).toEqual([])
  })

  test('runs that cannot be read refuse', async () => {
    expect(await guard(files, { 'ci.yml': [GREEN] })).toEqual([expect.stringContaining('cannot be read')])
  })
})
