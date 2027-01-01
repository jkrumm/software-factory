import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ghPorts,
  judge,
  isOn,
  judgePull,
  landedClean,
  pullOf,
  report,
  scopeOf,
  scopeReport,
  type ProvenPorts,
  type PullRef,
  type Run,
  type ScopePorts,
} from '../ci-proven.ts'

const SHA = 'c'.repeat(40)
const PARENT = 'b'.repeat(40)
const HEAD = 'a'.repeat(40)

const green = (id: number, event = 'push'): Run => ({
  id,
  event,
  status: 'completed',
  conclusion: 'success',
  url: `https://ci/${id}`,
})
const pull: PullRef = { number: 7, headSha: HEAD, mergeSha: SHA, merged: true }

/** Everything proves: equal trees, a head containing the parent, a green pull_request run, a green master. */
function ports(over: Partial<ProvenPorts> = {}): ProvenPorts {
  return {
    branchRuns: () => [green(90), green(80)],
    pullsOf: () => [pull],
    commit: (sha) => (sha === SHA ? { tree: 'T', parents: [PARENT] } : { tree: 'T', parents: [PARENT] }),
    contains: () => true,
    runsOn: () => [green(50, 'pull_request')],
    pullRuns: () => [],
    pullRunsOf: () => [{ ...green(40, 'pull_request'), headSha: HEAD }],
    change: () => 'the change',
    commitsOf: () => [],
    history: () => [],
    sleep: () => {},
    entries: () => null,
    pullFiles: () => [],
    jobsOf: () => [
      { name: 'static', conclusion: 'success' },
      { name: 'unit (1/3)', conclusion: 'success' },
      { name: 'warm', conclusion: 'skipped' },
    ],
    ...over,
  }
}

const MATRIX = [
  'static',
  ...[1, 2, 3].map((n) => `unit (${n}/3)`),
  ...[1, 2, 3].map((n) => `scenarios (${n}/3)`),
  ...[1, 2, 3, 4, 5, 6].map((n) => `e2e (${n}/6)`),
]

const BASE_SHA = 'f'.repeat(40)
const PLAN = ['docs/plan/throughput/tp-row.yaml', 'docs/plan/throughput/plan.md']

/** A green master whose newest run is green on BASE_SHA; the change since it is PLAN, and the commit contains it. */
function scopePorts(over: Partial<ScopePorts> = {}): ScopePorts {
  return {
    branchRuns: () => [{ ...green(90), headSha: BASE_SHA }, green(80)],
    contains: () => true,
    changed: () => PLAN,
    ...over,
  }
}

describe('judge', () => {
  test('a green run needs every one of the 13 jobs', () => {
    expect(MATRIX).toHaveLength(13)
    const jobs = MATRIX.map((name) => ({ name, conclusion: 'success' }))
    expect(judge({ ports: ports({ jobsOf: () => jobs }), sha: SHA })).toMatchObject({ stands: true })
    for (const missed of MATRIX) {
      const skipped = jobs.map((job) => (job.name === missed ? { ...job, conclusion: 'skipped' } : job))
      expect(judge({ ports: ports({ jobsOf: () => skipped }), sha: SHA })).toMatchObject({ stands: false })
    }
  })

  test('equal trees with a green head run stand on that run', () => {
    expect(judge({ ports: ports(), sha: SHA })).toEqual({
      stands: true,
      run: green(50, 'pull_request'),
      head: HEAD,
      pull: 7,
    })
  })

  test('another tree runs the full gate', () => {
    const verdict = judge({
      ports: ports({ commit: (sha) => ({ tree: sha === SHA ? 'T1' : 'T2', parents: [PARENT] }) }),
      sha: SHA,
    })
    expect(verdict).toMatchObject({ stands: false, reason: expect.stringContaining('tree') })
  })

  test('a head with no green pull_request run runs the full gate', () => {
    const none = [
      { ...green(50, 'pull_request'), conclusion: 'failure' },
      { ...green(51, 'push') },
      { id: 52, event: 'pull_request', status: 'in_progress' },
    ]
    expect(judge({ ports: ports({ runsOn: () => none }), sha: SHA })).toMatchObject({ stands: false })
    expect(judge({ ports: ports({ runsOn: () => [] }), sha: SHA })).toMatchObject({ stands: false })
  })

  test('a head whose own run never finished stands on a green run of another commit with the same tree', () => {
    const other = { ...green(60, 'pull_request'), headSha: 'e'.repeat(40), tree: 'T' }
    const cancelled = [{ ...green(50, 'pull_request'), conclusion: 'cancelled' }]
    expect(judge({ ports: ports({ runsOn: () => cancelled, pullRuns: () => [other] }), sha: SHA })).toEqual({
      stands: true,
      run: other,
      head: other.headSha,
      pull: 7,
    })
  })

  test('a red, missing or other-tree run of another commit runs the full gate, as does a red run of the head', () => {
    const other = { ...green(60, 'pull_request'), headSha: 'e'.repeat(40), tree: 'T' }
    const red = { ...other, id: 61, conclusion: 'failure' }
    for (const recent of [[red, other], [], [{ ...other, tree: 'T2' }]]) {
      const verdict = judge({ ports: ports({ runsOn: () => [], pullRuns: () => recent }), sha: SHA })
      expect(verdict).toMatchObject({ stands: false })
    }
    const own = [{ ...green(50, 'pull_request'), conclusion: 'failure' }]
    const verdict = judge({ ports: ports({ runsOn: () => own, pullRuns: () => [other] }), sha: SHA })
    expect(verdict).toMatchObject({ stands: false })
  })

  test('a green run that skipped its matrix (a plan-folder run) proves nothing, the warm job aside', () => {
    const skipped = [
      { name: 'static', conclusion: 'success' },
      { name: 'unit (1/3)', conclusion: 'skipped' },
    ]
    expect(judge({ ports: ports({ jobsOf: () => skipped }), sha: SHA })).toMatchObject({
      stands: false,
      reason: expect.stringContaining('unit (1/3)'),
    })
    expect(judge({ ports: ports({ jobsOf: () => null }), sha: SHA })).toMatchObject({ stands: false })
  })

  test('no merged pull request runs the full gate', () => {
    expect(judge({ ports: ports({ pullsOf: () => [] }), sha: SHA })).toMatchObject({ stands: false })
    expect(judge({ ports: ports({ pullsOf: () => [{ ...pull, merged: false }] }), sha: SHA })).toMatchObject({
      stands: false,
    })
    expect(judge({ ports: ports({ pullsOf: () => [{ ...pull, mergeSha: 'd'.repeat(40) }] }), sha: SHA })).toMatchObject(
      { stands: false },
    )
    expect(judge({ ports: ports({ pullsOf: () => [pull, { ...pull, number: 8 }] }), sha: SHA })).toMatchObject({
      stands: false,
    })
  })

  test('a head that lacks the first parent runs the full gate', () => {
    expect(judge({ ports: ports({ contains: () => false }), sha: SHA })).toMatchObject({ stands: false })
  })

  test('a red master runs the full gate, a cancelled or running run does not make it red', () => {
    const red: Run = { id: 91, status: 'completed', conclusion: 'failure', url: 'https://ci/91' }
    const verdict = judge({ ports: ports({ branchRuns: () => [red, green(80)] }), sha: SHA })
    expect(verdict).toMatchObject({ stands: false, reason: expect.stringContaining('failure') })
    const noise: Run[] = [
      { id: 93, status: 'in_progress' },
      { id: 92, status: 'completed', conclusion: 'cancelled' },
      green(80),
    ]
    expect(judge({ ports: ports({ branchRuns: () => noise }), sha: SHA })).toMatchObject({ stands: true })
  })

  test('a lookup that failed runs the full gate and never throws', () => {
    const failed: (keyof ProvenPorts)[] = ['branchRuns', 'pullsOf', 'commit', 'contains', 'runsOn']
    expect(judge({ ports: ports({ runsOn: () => [], pullRuns: () => null }), sha: SHA })).toMatchObject({
      stands: false,
    })
    for (const name of failed) {
      const verdict = judge({ ports: ports({ [name]: () => null }), sha: SHA })
      expect(verdict).toMatchObject({ stands: false })
    }
  })
})

describe('judgePull', () => {
  const event = { number: 7, base: PARENT, ref: 'master', head: HEAD, toDefault: true, own: true }
  const earlier = { ...green(60, 'pull_request'), headSha: 'e'.repeat(40), tree: 'T' }
  const onPull = (over: Partial<ProvenPorts> = {}) =>
    judgePull({ ports: ports({ pullRuns: () => [earlier], ...over }), pull: event })
  /** Run 61 stood on an earlier one: it skipped the matrix. */
  const stood = { ...earlier, id: 61 }
  const jobsOf = (id: number) => [{ name: 'unit (1/3)', conclusion: id === 61 ? 'skipped' : 'success' }]

  test('a head with the tree of a green whole run, on top of the base tip, stands on it', () => {
    const asked: string[] = []
    const verdict = onPull({
      contains: (head, ancestor) => {
        asked.push(head, ancestor)
        return true
      },
    })
    expect(verdict).toEqual({ stands: true, run: earlier, head: earlier.headSha, pull: 7 })
    expect(asked).toEqual([HEAD, 'master'])
  })

  test('behind the base, another tree, a red newest run or a failed lookup runs everything', () => {
    const red = { ...earlier, id: 62, conclusion: 'failure' }
    for (const over of [
      { contains: () => false },
      { contains: () => null },
      { commit: () => null },
      { commit: () => ({ tree: 'T2', parents: [] }) },
      { pullRuns: () => null },
      { pullRuns: () => [red, earlier] },
      { jobsOf: () => null },
      {
        jobsOf: () => {
          throw new Error('gh is gone')
        },
      },
    ])
      expect(onPull(over)).toMatchObject({ stands: false })
  })

  test('a run that itself stood is passed over for the whole run behind it, and alone proves nothing', () => {
    expect(onPull({ pullRuns: () => [stood, earlier], jobsOf })).toMatchObject({ stands: true, run: earlier })
    expect(onPull({ pullRuns: () => [stood], jobsOf })).toMatchObject({ stands: false })
  })

  test('a push whose head stood on an earlier run stands on that run', () => {
    const own = { ...green(61, 'pull_request') }
    const verdict = judge({ ports: ports({ runsOn: () => [own], pullRuns: () => [stood, earlier], jobsOf }), sha: SHA })
    expect(verdict).toMatchObject({ stands: true, run: earlier })
  })
})

describe('the paths no scenario reads', () => {
  const pull = { base: BASE_SHA, head: HEAD, toDefault: true, own: true }
  const scope = (paths: string[], into = pull) =>
    scopeOf({ ports: scopePorts({ changed: () => paths }), sha: SHA, pull: into })

  test('a pull request inside the allow-list skips the scenarios, any other path runs them', () => {
    const inside = ['apps/console/src/a.tsx', 'tests/e2e/work.e2e.ts', 'docs/operations.md', 'docs/guide/index.md']
    expect(scope(inside)).toMatchObject({ only: '', scenarios: 'skip' })
    expect(scopeReport(scope(inside)).output).toBe('only=\nscenarios=skip\n')
    for (const path of ['docs/plan.md', 'docs/project.md', 'apps/server/test/support/x.ts', 'templates/read.yaml'])
      expect(scope([...inside, path]).scenarios).toBeUndefined()
    const long = Array.from({ length: 300 }, (_, i) => `apps/console/${i}.ts`)
    expect(scope(long).scenarios).toBeUndefined()
    expect(scope([]).scenarios).toBeUndefined()
  })

  test('a pull request into another branch runs them: no run vouches for what that branch holds', () => {
    expect(scope(['apps/console/src/a.tsx'], { ...pull, toDefault: false }).scenarios).toBeUndefined()
  })

  test('a push never skips them', () => {
    const changed = () => ['apps/console/src/a.tsx']
    expect(scopeOf({ ports: scopePorts({ changed }), sha: SHA }).scenarios).toBeUndefined()
  })

  // scans: apps packages
  test('the code imports from docs only the two files the list leaves in', async () => {
    const root = join(import.meta.dir, '..', '..')
    const found =
      await Bun.$`git -C ${root} grep -ohE "from '(\.\./)+docs/[^']+'" -- apps packages ':!apps/console'`.text()
    const files = new Set(
      found
        .trim()
        .split('\n')
        .map((line) => line.replace(/^.*docs\//, 'docs/').slice(0, -1)),
    )
    expect([...files].sort()).toEqual(['docs/plan.md', 'docs/project.md'])
  })
})

describe('judge on a batch member', () => {
  const TOP_HEAD = 'e'.repeat(40)
  const MERGED = 'd'.repeat(40)
  const top = { ...green(60, 'pull_request'), headSha: TOP_HEAD, tree: 'TOP' }
  const arrived = [
    { sha: MERGED, tree: 'TOP' },
    { sha: SHA, tree: 'T' },
    { sha: PARENT, tree: 'P' },
  ]
  /** The top's head: the member's commit as it was stacked, under the top's own. */
  const stacked = [
    { sha: TOP_HEAD, tree: 'TOP' },
    { sha: HEAD, tree: 'T' },
  ]
  /** A member of tree T: its own run was cancelled, the top's head carries T, and master has the top's tree. */
  const member = (over: Partial<ProvenPorts> = {}) =>
    ports({
      runsOn: () => [{ ...green(50, 'pull_request'), conclusion: 'cancelled' }],
      pullRuns: () => [top],
      commitsOf: (head) => (head === TOP_HEAD ? stacked : []),
      history: () => arrived,
      ...over,
    })

  test('a member below a green, merged top stands on the run of the top', () => {
    const verdict = judge({ ports: member(), sha: SHA })
    expect(verdict).toEqual({ stands: true, run: top, head: TOP_HEAD, pull: 7, top: MERGED })
    expect(report(verdict).summary).toContain('batch member')
    expect(report(verdict).summary).toContain('https://ci/60')
  })

  test('a member waits for a top that is still on its way', () => {
    let asked = 0
    const history = () => (++asked < 3 ? arrived.slice(1) : arrived)
    expect(judge({ ports: member({ history }), sha: SHA })).toMatchObject({ stands: true })
  })

  test('a top that never reaches master runs the full gate after 3 minutes', () => {
    let waited = 0
    const verdict = judge({
      ports: member({ history: () => arrived.slice(1), sleep: (ms) => (waited += ms) }),
      sha: SHA,
    })
    expect(verdict).toMatchObject({ stands: false, reason: expect.stringContaining('did not reach') })
    expect(waited).toBe(180_000)
  })

  test("the top's tree at or before the commit is no later commit", () => {
    const before = [{ sha: SHA, tree: 'T' }, ...arrived.filter((commit) => commit.sha !== SHA)]
    expect(judge({ ports: member({ history: () => before }), sha: SHA })).toMatchObject({ stands: false })
  })

  test('a red, cancelled or plan-only run on the head that carries the tree does not stand', () => {
    for (const conclusion of ['failure', 'cancelled'])
      expect(judge({ ports: member({ pullRuns: () => [{ ...top, conclusion }] }), sha: SHA })).toMatchObject({
        stands: false,
      })
    const jobsOf = () => [{ name: 'unit (1/3)', conclusion: 'skipped' }]
    expect(judge({ ports: member({ jobsOf }), sha: SHA })).toMatchObject({ stands: false })
  })

  test('the same head with a newer red run does not stand on its older green one', () => {
    const pullRuns = () => [{ ...top, id: 61, conclusion: 'failure' }, top]
    expect(judge({ ports: member({ pullRuns }), sha: SHA })).toMatchObject({ stands: false })
  })

  test('a head built after the land, which holds the commit itself, does not stand', () => {
    const commitsOf = () => [...stacked, { sha: SHA, tree: 'T' }]
    expect(judge({ ports: member({ commitsOf }), sha: SHA })).toMatchObject({ stands: false })
  })

  /** Trees as entries: `N` is `T` plus one plan row master took; `TOP2` is the top's head plus the same. */
  const entry = (path: string, sha: string, type = 'blob') => ({
    path,
    sha,
    type,
    mode: type === 'tree' ? '040000' : '100644',
  })
  const trees: Record<string, ReturnType<typeof entry>[]> = {}
  for (const [root, code, plan] of [
    ['T', 'c1', 'p1'],
    ['N', 'c1', 'p2'],
    ['TOP', 'c3', 'p1'],
    ['TOP2', 'c3', 'p2'],
    ['CODE', 'c2', 'p2'],
  ] as const) {
    trees[root] = [entry('src', code, 'tree'), entry('docs', `docs-${plan}`, 'tree')]
    trees[`docs-${plan}`] = [entry('plan', plan, 'tree')]
  }
  trees.p1 = []
  trees.p2 = [entry('row.yaml', 'r')]
  /** Plan files moved master under the batch: the member merged as `N`, the top as `TOP2`. */
  const moved = (over: Partial<ProvenPorts> = {}, pushed = 'N') =>
    member({
      commit: (sha) => ({ tree: sha === PARENT ? 'P' : pushed, parents: [PARENT] }),
      entries: (sha) => trees[sha] ?? null,
      history: () => [
        { sha: MERGED, tree: 'TOP2' },
        { sha: SHA, tree: pushed },
      ],
      ...over,
    })

  test('a member merged after a plan move stands on the top of its batch', () => {
    expect(judge({ ports: moved(), sha: SHA })).toEqual({
      stands: true,
      run: top,
      head: TOP_HEAD,
      pull: 7,
      top: MERGED,
    })
  })

  test('a move outside the plan folder, or of a plan file the pull request changes itself, runs the full gate', () => {
    expect(judge({ ports: moved({}, 'CODE'), sha: SHA })).toMatchObject({ stands: false })
    const pullFiles = () => ['docs/plan/row.yaml']
    expect(judge({ ports: moved({ pullFiles }), sha: SHA })).toMatchObject({ stands: false })
    expect(judge({ ports: moved({ pullFiles: () => null }), sha: SHA })).toMatchObject({ stands: false })
    expect(judge({ ports: moved({ entries: () => null }), sha: SHA })).toMatchObject({ stands: false })
  })

  test('a red master runs the full gate', () => {
    const red = { ...green(91), conclusion: 'failure' }
    expect(judge({ ports: member({ branchRuns: () => [red] }), sha: SHA })).toMatchObject({ stands: false })
  })

  test('a failed lookup runs the full gate', () => {
    for (const over of [{ commitsOf: () => null }, { history: () => null }, { jobsOf: () => null }])
      expect(judge({ ports: member(over), sha: SHA })).toMatchObject({ stands: false })
  })
})

describe('ghPorts', () => {
  const path = process.env.PATH
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ci-proven-'))
    process.env.PATH = `${dir}:${path}`
  })
  afterEach(() => {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  })

  test('an answer of more than 1 MiB is read', () => {
    const run = {
      id: 60,
      event: 'pull_request',
      status: 'completed',
      conclusion: 'success',
      html_url: 'https://ci/60',
      head_sha: HEAD,
      head_commit: { tree_id: 'T' },
      head_repository: { full_name: 'o/r', description: 'dropped by the filter' },
    }
    // a kept field carries the size, so the answer is over 1 MiB with the filter too
    const runs = Array.from({ length: 100 }, () => ({ ...run, html_url: 'x'.repeat(20_000) }))
    const answer = join(dir, 'answer.json')
    writeFileSync(answer, JSON.stringify({ workflow_runs: runs }))
    // the stub runs the --jq filter it is given, as gh does, and fails a call without one
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = --jq ] && exec jq -c "$2" '${answer}'; shift; done
exit 1
`,
    )
    chmodSync(join(dir, 'gh'), 0o755)
    expect(ghPorts({ repo: 'o/r', ref: 'master', runId: 1 }).pullRuns()?.[99]).toMatchObject({ id: 60, tree: 'T' })
  })

  test('the changed paths of a comparison are its files and their old paths', () => {
    const compare = {
      status: 'ahead',
      files: [
        { filename: 'docs/plan/x/a.yaml', previous_filename: undefined },
        { filename: 'docs/plan/x/b.yaml', previous_filename: 'apps/cli/src/b.ts' },
      ],
    }
    const answer = join(dir, 'compare.json')
    writeFileSync(answer, JSON.stringify(compare))
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = --jq ] && exec jq -c "$2" '${answer}'; shift; done
exit 1
`,
    )
    chmodSync(join(dir, 'gh'), 0o755)
    expect(ghPorts({ repo: 'o/r', ref: 'master', runId: 1 }).changed(BASE_SHA, HEAD)).toEqual([
      'docs/plan/x/a.yaml',
      'docs/plan/x/b.yaml',
      'apps/cli/src/b.ts',
    ])
  })

  test('a spawn that failed runs the full gate and names the cause', () => {
    process.env.PATH = dir
    const verdict = judge({ ports: ghPorts({ repo: 'o/r', ref: 'master', runId: 1 }), sha: SHA })
    expect(verdict).toMatchObject({ stands: false, reason: expect.stringContaining('Executable not found') })
  })
})

describe('scopeOf', () => {
  test('plan-folder files alone since a green run run the static job alone', () => {
    expect(scopeOf({ ports: scopePorts(), sha: SHA })).toEqual({
      only: 'static',
      reason: expect.stringContaining(BASE_SHA.slice(0, 7)),
    })
  })

  test('one file outside docs/plan, Markdown included, runs the full matrix', () => {
    for (const path of ['apps/cli/src/land.ts', 'docs/operations.md', 'docs/plan.yaml']) {
      const changed = [...PLAN, path]
      expect(scopeOf({ ports: scopePorts({ changed: () => changed }), sha: SHA })).toMatchObject({ only: '' })
    }
  })

  test('a change that moves a code file out of docs/plan runs the full matrix', () => {
    const renamed = ['docs/plan/x/plan.md', 'apps/cli/src/x.ts']
    expect(scopeOf({ ports: scopePorts({ changed: () => renamed }), sha: SHA })).toMatchObject({ only: '' })
  })

  test('no change, or 300 paths or more (a list the API may have cut), runs the full matrix', () => {
    expect(scopeOf({ ports: scopePorts({ changed: () => [] }), sha: SHA })).toMatchObject({ only: '' })
    const long = Array.from({ length: 300 }, (_, i) => `docs/plan/x/row-${i}.yaml`)
    expect(scopeOf({ ports: scopePorts({ changed: () => long }), sha: SHA })).toMatchObject({ only: '' })
  })

  test('a red last run, or a newest run still running, runs the full matrix', () => {
    const red = { ...green(90), conclusion: 'failure', headSha: BASE_SHA }
    expect(scopeOf({ ports: scopePorts({ branchRuns: () => [red, green(80)] }), sha: SHA })).toMatchObject({ only: '' })
    const running = [
      { id: 93, status: 'in_progress' },
      { ...green(90), headSha: BASE_SHA },
    ]
    expect(scopeOf({ ports: scopePorts({ branchRuns: () => running }), sha: SHA })).toMatchObject({ only: '' })
  })

  test('cancelled runs are no judgment: the newest judged green run is the base', () => {
    const runs = [
      { id: 92, status: 'completed', conclusion: 'cancelled' },
      { ...green(90), headSha: BASE_SHA },
    ]
    expect(scopeOf({ ports: scopePorts({ branchRuns: () => runs }), sha: SHA })).toMatchObject({ only: 'static' })
  })

  test('no green run to name a base, or a base the commit does not contain, runs the full matrix', () => {
    expect(scopeOf({ ports: scopePorts({ branchRuns: () => [] }), sha: SHA })).toMatchObject({ only: '' })
    expect(scopeOf({ ports: scopePorts({ contains: () => false }), sha: SHA })).toMatchObject({ only: '' })
    const unnamed = [green(90), green(80)]
    expect(scopeOf({ ports: scopePorts({ branchRuns: () => unnamed }), sha: SHA })).toMatchObject({ only: '' })
  })

  test('a lookup that failed runs the full matrix and never throws', () => {
    expect(scopeOf({ ports: scopePorts({ branchRuns: () => null }), sha: SHA })).toMatchObject({ only: '' })
    expect(scopeOf({ ports: scopePorts({ contains: () => null }), sha: SHA })).toMatchObject({ only: '' })
    expect(scopeOf({ ports: scopePorts({ changed: () => null }), sha: SHA })).toMatchObject({ only: '' })
    expect(
      scopeOf({
        ports: scopePorts({
          changed: () => {
            throw new Error('gh is gone')
          },
        }),
        sha: SHA,
      }),
    ).toMatchObject({ only: '', reason: expect.stringContaining('gh is gone') })
  })

  test('a pull request takes the diff against its merge base, not the branch runs', () => {
    const pull = { base: BASE_SHA, head: HEAD }
    expect(scopeOf({ ports: scopePorts({ branchRuns: () => null }), sha: SHA, pull })).toMatchObject({ only: 'static' })
    expect(
      scopeOf({
        ports: scopePorts({ changed: () => ['docs/plan/x/a.yaml', 'packages/contract/src/y.ts'] }),
        sha: SHA,
        pull,
      }),
    ).toMatchObject({ only: '' })
    expect(scopeOf({ ports: scopePorts({ changed: () => null }), sha: SHA, pull })).toMatchObject({ only: '' })
  })
})

describe('pullOf and scopeReport', () => {
  test('a pull request event names its base and head; any other event names none', () => {
    const path = join(tmpdir(), `pull-event-${process.pid}.json`)
    writeFileSync(path, JSON.stringify({ pull_request: { base: { sha: BASE_SHA }, head: { sha: HEAD } } }))
    try {
      expect(pullOf(path)).toBeNull()
      const named = { number: 7, base: { sha: BASE_SHA, ref: 'master' }, head: { sha: HEAD } }
      const repository = { default_branch: 'master' }
      writeFileSync(path, JSON.stringify({ pull_request: named, repository }))
      const read = { number: 7, base: BASE_SHA, ref: 'master', head: HEAD }
      expect(pullOf(path)).toEqual({ ...read, toDefault: true, own: false })
      writeFileSync(path, JSON.stringify({ pull_request: named, repository: { default_branch: 'main' } }))
      expect(pullOf(path)).toEqual({ ...read, toDefault: false, own: false })
      // the owner's pull request from a branch of the repo, and from nowhere else
      const mine = { default_branch: 'master', full_name: 'o/r', owner: { login: 'o' } }
      const ownOf = (repo: string, login: string) => {
        const from = { ...named, head: { sha: HEAD, repo: { full_name: repo } }, user: { login } }
        writeFileSync(path, JSON.stringify({ pull_request: from, repository: mine }))
        return pullOf(path)?.own
      }
      expect([ownOf('o/r', 'o'), ownOf('fork/r', 'o'), ownOf('o/r', 'dependabot[bot]')]).toEqual([true, false, false])
    } finally {
      rmSync(path, { force: true })
    }
    expect(pullOf(undefined)).toBeNull()
    expect(pullOf(join(tmpdir(), 'no-such-event.json'))).toBeNull()
  })

  test('the output names static alone or nothing', () => {
    expect(scopeReport({ only: 'static', reason: 'x' }).output).toBe('only=static\n')
    expect(scopeReport({ only: '', reason: 'x' })).toEqual({ output: 'only=\n', summary: 'The full matrix runs: x.\n' })
  })
})

describe('report', () => {
  test('a standing run is the output and the summary names the head run', () => {
    const verdict = judge({ ports: ports(), sha: SHA })
    const { output, summary } = report(verdict)
    expect(output).toBe('run=50\n')
    expect(summary).toContain('https://ci/50')
    expect(summary).toContain(HEAD)
  })

  test('the full gate leaves the output empty and says why', () => {
    const { output, summary } = report(judge({ ports: ports({ pullsOf: () => [] }), sha: SHA }))
    expect(output).toBe('run=\n')
    expect(summary).toStartWith('Full gate:')
  })
})

describe('landedClean', () => {
  const tested = { ...green(40, 'pull_request'), headSha: 'e'.repeat(40) }
  const clean = (over: Partial<ProvenPorts> = {}) =>
    landedClean({
      ports: ports({
        runsOn: () => [],
        pullsOf: () => [{ ...pull, headRef: 'factory/7-1' }],
        pullRunsOf: () => [tested],
        ...over,
      }),
      sha: SHA,
    })

  test('a merged head with no run of its own, on a branch whose newest judged run is green, runs static alone', () => {
    expect(clean()).toMatchObject({ only: 'static' })
    const cancelled = { ...green(51, 'pull_request'), conclusion: 'cancelled' }
    expect(clean({ runsOn: () => [cancelled], pullRunsOf: () => [cancelled, tested] })).toMatchObject({
      only: 'static',
    })
  })

  test('a red run of the head or of the branch, another tree, a red master or an unread lookup is no clean rebase', () => {
    const red = { ...green(51, 'pull_request'), conclusion: 'failure' }
    expect(clean({ runsOn: () => [red] })).toBeNull()
    expect(clean({ runsOn: () => null })).toBeNull()
    expect(clean({ pullRunsOf: () => [red, tested] })).toBeNull()
    expect(clean({ pullRunsOf: () => null })).toBeNull()
    // the green run tested another change than the one the commit made, or it cannot be read
    expect(clean({ change: (_, head) => (head === SHA ? 'merged' : 'tested earlier') })).toBeNull()
    expect(clean({ change: () => null })).toBeNull()
    expect(clean({ commit: (sha) => ({ tree: sha, parents: [PARENT] }) })).toBeNull()
    expect(clean({ branchRuns: () => [{ ...green(90), conclusion: 'failure' }] })).toBeNull()
    expect(clean({ pullsOf: () => [] })).toBeNull()
  })
})

test('CI_FULL_ON_PR counts as set unless it is empty or says no', () => {
  expect(['1', 'true', 'on'].map(isOn)).toEqual([true, true, true])
  expect([undefined, '', '0', 'false', 'off'].map(isOn)).toEqual([false, false, false, false, false])
})
