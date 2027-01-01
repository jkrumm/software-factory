import { expect, test } from 'bun:test'
import {
  METHOD_FIELDS,
  allowedMethod,
  releaseSubject,
  isPlaceholderSubject,
  ciRunsReadById,
  ciWorkflowAmong,
  lastJudgedRun,
  makefileIn,
  nextGreens,
  probeGuard,
  readChecks,
  redRun,
  redRunOnBase,
  baseRunWorkflows,
  runsOnPush,
  redRunWords,
  batchWorkflowOf,
  isFlaky,
  verdictArgs,
  neverRan,
  type BranchRun,
  workflowNameOf,
  reviewDecisionOf,
  runIdIn,
  runIdsIn,
  scanGuard,
  testedShaOf,
} from '../src/landing.ts'

test('the CI workflow of a repo that names none: ci.yml, else the one workflow file it holds', () => {
  expect(ciWorkflowAmong([])).toBe('ci.yml')
  expect(ciWorkflowAmong(['check.yml'])).toBe('check.yml')
  expect(ciWorkflowAmong(['check.yml', 'README.md'])).toBe('check.yml')
  expect(ciWorkflowAmong(['check.yml', 'ci.yml'])).toBe('ci.yml')
  expect(ciWorkflowAmong(['check.yml', 'release.yml'])).toBe('ci.yml')
  expect(ciWorkflowAmong(['check.yml'], 'build.yml')).toBe('build.yml')
})

const row = (bucket: string, name = bucket) => ({ name, bucket })

test('CI by bucket: a failed or cancelled check is red, all skipped is no CI, green needs one pass', () => {
  expect(readChecks([])).toEqual({ state: 'none', failed: [] })
  expect(readChecks([row('skipping'), row('skipping')]).state).toBe('none')
  expect(readChecks([row('pass', 'a'), row('fail', 'b'), row('pending', 'c')])).toEqual({ state: 'red', failed: ['b'] })
  expect(readChecks([row('cancel', 'x')])).toEqual({ state: 'red', failed: ['x'] })
  expect(readChecks([row('pass'), row('pending')]).state).toBe('pending')
  expect(readChecks([row('pass'), row('skipping')]).state).toBe('green')
})

test('a green streak counts consecutive green readings only', () => {
  expect(nextGreens(1, readChecks([row('pass')]))).toBe(2)
  expect(nextGreens(1, readChecks([row('pending')]))).toBe(0)
})

test('the merge method is squash, else rebase, else merge', () => {
  expect(METHOD_FIELDS).toBe('squashMergeAllowed,rebaseMergeAllowed,mergeCommitAllowed')
  expect(allowedMethod({ squashMergeAllowed: true, rebaseMergeAllowed: true })).toBe('squash')
  expect(allowedMethod({ squashMergeAllowed: false, rebaseMergeAllowed: true, mergeCommitAllowed: true })).toBe(
    'rebase',
  )
  expect(allowedMethod({ mergeCommitAllowed: true })).toBe('merge')
  expect(allowedMethod({})).toBeUndefined()
  expect(allowedMethod(null)).toBeUndefined()
})

test('a branch is red when its newest judged run is not a success; cancelled, skipped and running runs judge nothing', () => {
  const done = (conclusion: string) => ({ status: 'completed', conclusion })
  expect(redRun([])).toBeUndefined()
  expect(redRun([{ status: 'in_progress' }, done('success')])).toBeUndefined()
  expect(redRun<BranchRun>([{ status: 'in_progress' }, done('failure')])?.conclusion).toBe('failure')
  expect(redRun([done('cancelled'), done('failure')])?.conclusion).toBe('failure')
  expect(redRun([done('cancelled'), done('success')])).toBeUndefined()
  expect(lastJudgedRun([done('skipped'), done('success')])?.conclusion).toBe('success')
})

test('a run never ran when every open job was cancelled before its first step', () => {
  const unacquired = { conclusion: 'cancelled', steps: [] }
  expect(neverRan([unacquired])).toBe(true)
  expect(neverRan([{ conclusion: 'success', steps: [{}] }, { conclusion: 'skipped' }, unacquired])).toBe(true)
  expect(neverRan([{ conclusion: 'cancelled', steps: [{}] }])).toBe(false)
  expect(neverRan([{ conclusion: 'failure', steps: [] }, unacquired])).toBe(false)
  expect(neverRan([])).toBe(false)
  expect(neverRan(null)).toBe(false)
})

test('a check links to the run it belongs to, and a run is the CI of the head only by its workflow file and sha', () => {
  expect(runIdIn('https://github.com/o/app/actions/runs/46936293090/job/1')).toBe('46936293090')
  expect(runIdIn('https://vercel.com/o/app')).toBeUndefined()
  expect(runIdIn(undefined)).toBeUndefined()
  expect(
    runIdsIn([
      'https://github.com/o/app/actions/runs/4/job/1',
      'https://github.com/o/app/actions/runs/4/job/2',
      'https://vercel.com/o/app',
    ]),
  ).toEqual(['4'])
  const run = {
    head_sha: 'abc',
    path: '.github/workflows/ci.yml',
    status: 'completed',
    conclusion: 'success',
    html_url: 'https://github.com/o/app/actions/runs/4',
  }
  expect(ciRunsReadById([run], 'abc', 'ci.yml')).toEqual([
    { status: 'completed', conclusion: 'success', url: 'https://github.com/o/app/actions/runs/4' },
  ])
  expect(ciRunsReadById([run], 'def', 'ci.yml')).toEqual([])
  expect(ciRunsReadById([{ ...run, path: '.github/workflows/other.yml' }], 'abc', 'ci.yml')).toEqual([])
  expect(ciRunsReadById([null, undefined], 'abc', 'ci.yml')).toEqual([])
})

test('make reads GNUmakefile, then makefile, then Makefile', () => {
  const has =
    (...names: string[]) =>
    (name: string) =>
      names.includes(name)
  expect(makefileIn(has('Makefile', 'GNUmakefile'))).toBe('GNUmakefile')
  expect(makefileIn(has('Makefile', 'makefile'))).toBe('makefile')
  expect(makefileIn(has('Makefile'))).toBe('Makefile')
  expect(makefileIn(has())).toBeUndefined()
})

test('the guard scan finds a rule, an include that may hold one, or none', () => {
  expect(scanGuard('check:\n\ttrue\nmerge-guard:\n\t@true\n')).toBe('rule')
  expect(scanGuard('ci merge-guard: check\n')).toBe('rule')
  expect(scanGuard('MERGE_GUARD := 1\ncheck:\n')).toBe('none')
  expect(scanGuard('check:\n\t@echo merge-guard is not a target\n')).toBe('none')
  expect(scanGuard('include mk/guard.mk\n')).toBe('included')
  expect(scanGuard('-include mk/guard.mk\n')).toBe('included')
  expect(scanGuard('sinclude mk/guard.mk\n')).toBe('included')
})

test("make -n's answer: exit 0 has it, only the absent target's message is none, anything else is broken", () => {
  expect(probeGuard({ exitCode: 0, output: '' })).toBe('has')
  expect(probeGuard({ exitCode: 2, output: "make: *** No rule to make target 'merge-guard'.  Stop." })).toBe('none')
  expect(probeGuard({ exitCode: 2, output: "make: *** No rule to make target `merge-guard'.  Stop." })).toBe('none')
  expect(
    probeGuard({
      exitCode: 2,
      output: "make: *** No rule to make target 'merge-guard.stamp', needed by 'merge-guard'.  Stop.",
    }),
  ).toBe('broken')
  expect(probeGuard({ exitCode: 2, output: 'ci.mk: No such file or directory' })).toBe('broken')
})

test('reviewDecisionOf: the forge decision wins; with none, an approval of someone but the author counts', () => {
  const author = { login: 'lead' }
  const review = (login: string, state: string) => ({ author: { login }, state })
  expect(reviewDecisionOf({ reviewDecision: 'APPROVED' })).toBe('approved')
  expect(reviewDecisionOf({ reviewDecision: 'REVIEW_REQUIRED', reviews: [review('x', 'APPROVED')] })).toBe(
    'review_required',
  )
  expect(reviewDecisionOf({ reviewDecision: 'CHANGES_REQUESTED' })).toBe('changes_requested')
  expect(reviewDecisionOf({ reviewDecision: '', author, reviews: [review('x', 'APPROVED')] })).toBe('approved')
  expect(reviewDecisionOf({ reviewDecision: null, author, reviews: [review('lead', 'APPROVED')] })).toBe('none')
  expect(reviewDecisionOf({ author, reviews: [review('x', 'APPROVED'), review('y', 'CHANGES_REQUESTED')] })).toBe(
    'changes_requested',
  )
  expect(reviewDecisionOf({})).toBe('none')
})

test('a red run counts only when its workflow is on the default branch, or it has no workflow name', async () => {
  expect(workflowNameOf('.github/workflows/ci.yml', 'name: build\non: push\n')).toBe('build')
  expect(workflowNameOf('.github/workflows/ci.yml', 'on: push\n')).toBe('.github/workflows/ci.yml')
  expect(workflowNameOf('.github/workflows/x.yml', ': : not yaml [')).toBe('.github/workflows/x.yml')
  expect(workflowNameOf('.github/workflows/n.yml', 'name: 123\n')).toBe('.github/workflows/n.yml')
  const live = new Set(['build'])
  const run = (conclusion: string, workflowName?: string) => ({ status: 'completed', conclusion, workflowName })
  const red = (runs: ReturnType<typeof run>[]) => redRunOnBase({ runs, liveNames: live, jobsOf: async () => null })
  expect(await red([run('failure', 'retired'), run('success', 'build')])).toBeUndefined()
  expect(await red([run('failure', 'build')])).toEqual(run('failure', 'build'))
  expect(await red([run('failure')])).toEqual(run('failure'))
  expect(await red([run('failure', '')])).toEqual(run('failure', ''))
})

test('a red run that never ran is passed over for the run before it', async () => {
  const run = (id: number, conclusion: string) => ({
    status: 'completed',
    conclusion,
    url: `https://github.com/o/r/actions/runs/${id}`,
  })
  const jobsOf = async (id: string) => [{ conclusion: 'cancelled', steps: id === '3' ? [{}] : [] }]
  const passed: string[] = []
  const red = (runs: ReturnType<typeof run>[]) =>
    redRunOnBase({ runs, liveNames: new Set(), jobsOf, passed: (r) => passed.push(r.url ?? '') })
  expect(await red([run(1, 'failure'), run(2, 'success')])).toBeUndefined()
  expect(passed).toEqual(['https://github.com/o/r/actions/runs/1'])
  expect((await red([run(1, 'failure'), run(3, 'failure')]))?.url).toBe(run(3, 'failure').url)
})

test('a subject that names no change is one with no type and under ten characters', () => {
  expect(isPlaceholderSubject('x')).toBe(true)
  expect(isPlaceholderSubject('wip')).toBe(true)
  expect(isPlaceholderSubject('fix: y')).toBe(false)
  expect(isPlaceholderSubject('feat(cli): a long subject')).toBe(false)
  expect(isPlaceholderSubject('Dependabot pull requests are open')).toBe(false)
})

test('a squash is named by the typed subject that releases the most', () => {
  expect(releaseSubject(['A title', 'chore: a', 'fix(x): b', 'feat: c'])).toBe('feat: c')
  expect(releaseSubject(['feat: c', 'refactor(x)!: d'])).toBe('refactor(x)!: d')
  expect(releaseSubject(['docs: e', 'perf: f'])).toBe('perf: f')
  expect(releaseSubject(['Dependabot pull requests are open', 'chore: a'])).toBe('chore: a')
  expect(releaseSubject(['Dependabot pull requests are open'])).toBeUndefined()
})

test('a branch is judged by its CI workflow alone, where that file is on it, and the words name what was read', () => {
  const onPush = new Map([
    ['ci.yml', 'on: [push, pull_request]'],
    ['security.yml', 'on: push'],
  ])
  expect(baseRunWorkflows(onPush, 'ci.yml', 'master')).toEqual(['ci.yml'])
  expect(baseRunWorkflows(new Map([['security.yml', 'on: push']]), 'ci.yml', 'master')).toEqual([undefined])
  const red = { conclusion: 'failure', workflowName: 'Security' }
  expect(redRunWords(red, 'ci.yml')).toBe('last finished run of ci.yml is failure')
  expect(redRunWords(red, undefined)).toBe('last finished run of Security is failure')
  expect(redRunWords({ conclusion: 'failure' }, undefined)).toBe('last finished run is failure')
})

test('a CI workflow no push to the branch starts leaves the judgment to the workflows a push does start', () => {
  const texts = new Map([
    ['ci.yml', 'on:\n  pull_request:\n  workflow_dispatch:\n'],
    ['deploy.yml', "on:\n  push:\n    branches: [master]\n    paths-ignore: ['docs/**']\n"],
    ['nightly.yml', "on:\n  schedule:\n    - cron: '0 1 * * *'\n"],
    ['release.yml', "on:\n  push:\n    tags: ['v*']\n"],
  ])
  expect(baseRunWorkflows(texts, 'ci.yml', 'master')).toEqual(['deploy.yml'])
  // nothing runs on a push there: the CI workflow's runs are all there is
  expect(baseRunWorkflows(texts, 'ci.yml', 'v1')).toEqual(['ci.yml'])
})

test('which pushes start a workflow', () => {
  const push = (filter: string) => `on:\n  push:\n    ${filter}\n`
  expect(runsOnPush('on:\n  push:\n', 'master')).toBe(true)
  expect(runsOnPush('on: pull_request', 'master')).toBe(false)
  expect(runsOnPush(push("branches: ['**', '!master']"), 'master')).toBe(false)
  expect(runsOnPush(push("branches: ['release/*']"), 'release/1')).toBe(true)
  expect(runsOnPush(push("branches: ['release/*']"), 'release/1/a')).toBe(false)
  expect(runsOnPush(push('branches-ignore: [master]'), 'master')).toBe(false)
  expect(runsOnPush('on: [', 'master')).toBe(true)
})

test('the commit a run tested: a started run names it in its title, and no other event is asked', () => {
  const [tip, sha] = ['f'.repeat(40), 'a'.repeat(40)]
  const title = `CI full run of ${sha}`
  expect(testedShaOf({ event: 'workflow_dispatch', head_sha: tip, display_title: title })).toBe(sha)
  expect(testedShaOf({ event: 'workflow_dispatch', head_sha: tip, display_title: 'nightly' })).toBe(tip)
  expect(testedShaOf({ event: 'workflow_dispatch', head_sha: tip, display_title: `${title} x` })).toBe(tip)
  // the title of a pull request is its author's text
  expect(testedShaOf({ event: 'pull_request', head_sha: tip, display_title: title })).toBe(tip)
})

test('a branch of a repo with a batch is judged by full.yml, where that file is on it', () => {
  const texts = new Map([
    ['ci.yml', 'on: [push, pull_request]'],
    ['full.yml', 'on: workflow_dispatch'],
  ])
  expect(baseRunWorkflows(texts, 'ci.yml', 'master', 'full.yml')).toEqual(['full.yml'])
  expect(baseRunWorkflows(texts, 'ci.yml', 'master')).toEqual(['ci.yml'])
  expect(baseRunWorkflows(new Map([['ci.yml', 'on: push']]), 'ci.yml', 'master', 'full.yml')).toEqual(['ci.yml'])
  // the CI workflow itself may run the batch
  expect(baseRunWorkflows(texts, 'ci.yml', 'master', 'ci.yml')).toEqual(['ci.yml'])
  // a workflow a push starts still counts where the CI workflow is not started by one
  const moved = new Map([...texts, ['ci.yml', 'on: pull_request'], ['deploy.yml', 'on: push']])
  expect(baseRunWorkflows(moved, 'ci.yml', 'master', 'full.yml')).toEqual(['full.yml', 'deploy.yml'])
  expect(batchWorkflowOf('batch:\n  changes: 5\n')).toBe('full.yml')
  expect(batchWorkflowOf('batch:\n  workflow: apple.yml\n')).toBe('apple.yml')
  expect(batchWorkflowOf('name: app\n')).toBeUndefined()
})

test('a red full run that was flaky counts as green; a verdict that is none leaves it red', async () => {
  const sha = 'a'.repeat(40)
  const run = {
    status: 'completed',
    conclusion: 'failure',
    url: 'https://github.com/o/app/actions/runs/7',
    event: 'workflow_dispatch',
    headSha: 'f'.repeat(40),
    displayTitle: `CI full run of ${sha}`,
  }
  expect(verdictArgs(run)).toEqual(['read', 'batch-verdict', '--slug', 'o/app', '--sha', sha, '--format', 'json'])
  expect(verdictArgs({ ...run, url: undefined })).toBeUndefined()
  expect(isFlaky('{"state":"flaky","words":""}')).toBe(true)
  expect(isFlaky('{"state":"pending","words":""}')).toBe(false)
  expect(isFlaky('not found')).toBeUndefined()
  const judged = (flaky: boolean) =>
    redRunOnBase({
      runs: [run],
      liveNames: new Set(),
      jobsOf: async () => null,
      cleared: async () => flaky,
    })
  expect(await judged(true)).toBeUndefined()
  expect(await judged(false)).toBe(run)
})
