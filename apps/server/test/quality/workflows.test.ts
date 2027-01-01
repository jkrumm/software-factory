import { expect, test } from 'bun:test'
import {
  citedRunIds,
  isStaticCheck,
  namesWorkflow,
  proveWorkflows,
  runIdsOf,
  handStartedWorkflows,
  supersededWorkflows,
  type WorkflowRun,
  workflowFiles,
} from '../../src/domains/quality/workflows.ts'

const FLOW = '.github/workflows/demo-apps.yml'
const HEAD = 'a'.repeat(40)
const run = (conclusion: string | null, extra: Partial<WorkflowRun> = {}): WorkflowRun => ({
  path: FLOW,
  status: conclusion ? 'completed' : 'in_progress',
  conclusion,
  sha: HEAD,
  ...extra,
})

test('workflowFiles keeps only files directly under .github/workflows', () => {
  expect(
    workflowFiles([
      '.github/workflows/ci.yml',
      '.github/workflows/x.yaml',
      '.github/workflows/sub/y.yml',
      '.github/actions/z.yml',
      'src/ci.yml',
    ]),
  ).toEqual(['.github/workflows/ci.yml', '.github/workflows/x.yaml'])
})

test('a line names a workflow by its file or its stem as a word, never as part of another name', () => {
  expect(namesWorkflow('demo-apps renders it', FLOW)).toBe(true)
  expect(namesWorkflow('the run of demo-apps.yml is green.', FLOW)).toBe(true)
  expect(namesWorkflow('Demo-Apps passed', FLOW)).toBe(true)
  expect(namesWorkflow('my-demo-apps and demo-apps-2', FLOW)).toBe(false)
  expect(namesWorkflow('the demo renders', FLOW)).toBe(false)
  expect(namesWorkflow('a planted breach in demo-apps/src fails the lint', FLOW)).toBe(false)
})

test('a workflow is superseded only where the shipped commit push run was cancelled and no run ended another way', () => {
  const superseded = (runs: WorkflowRun[]) =>
    supersededWorkflows({ workflows: [FLOW], runs, heads: [HEAD, 'b'.repeat(40)], shipped: HEAD })
  expect(superseded([run('cancelled', { event: 'push' }), run('skipped')])).toEqual([FLOW])
  for (const runs of [
    [],
    [run('cancelled'), run('failure')],
    [run('cancelled'), run('success', { sha: 'b'.repeat(40) })],
    [run('cancelled'), run(null)],
    [run('cancelled', { sha: 'b'.repeat(40) })],
    [run('cancelled', { event: 'pull_request' })],
  ]) {
    expect(superseded(runs)).toEqual([])
  }
})

test('a workflow is proven by a later hand start only where no other event ran it on the heads and none is green', () => {
  const byHand = (runs: WorkflowRun[]) => handStartedWorkflows({ workflows: [FLOW], runs, heads: [HEAD] })
  const dispatch = { event: 'workflow_dispatch' }
  for (const runs of [[], [run('skipped', { event: 'push' })], [run('failure', dispatch)]])
    expect(byHand(runs)).toEqual([FLOW])
  for (const runs of [
    [run('success', dispatch)],
    [run('failure', { event: 'push' })],
    [run('cancelled', { event: 'pull_request' })],
    [run('failure')],
  ])
    expect(byHand(runs)).toEqual([])
})

const stated = {
  statements: [
    { status: 'met' as const, text: 'demo-apps is green' },
    { status: 'met' as const, text: 'docs written' },
  ],
}

test('a met line on a workflow with no successful run of it on the head is not met, named in unproven', () => {
  const proven = proveWorkflows({
    acceptance: stated,
    workflows: [FLOW],
    runs: [run('cancelled'), run(null)],
    heads: [HEAD],
  })
  expect(proven.unproven).toEqual([1])
  expect(proven.statements[0]?.status).toBe('not_met')
  expect(proven.statements[0]?.text).toContain('cancelled 1, in_progress 1')
  expect(proven.statements[0]?.text).toEndWith('stated met: demo-apps is green')
  expect(proven.statements[1]).toEqual(stated.statements[1])
})

test('no run at all, or a run of another workflow or another commit, is no proof', () => {
  for (const runs of [
    [],
    [run('success', { path: '.github/workflows/ci.yml' })],
    [run('success', { sha: 'b'.repeat(40) })],
  ]) {
    const proven = proveWorkflows({ acceptance: stated, workflows: [FLOW], runs, heads: [HEAD] })
    expect(proven.unproven).toEqual([1])
  }
  expect(
    proveWorkflows({ acceptance: stated, workflows: [FLOW], runs: [], heads: [HEAD] }).statements[0]?.text,
  ).toContain('none ran')
})

test('a successful run on any head, or a line that is not met or names no workflow of the ship, stands', () => {
  const heads = [HEAD, 'b'.repeat(40)]
  expect(
    proveWorkflows({ acceptance: stated, workflows: [FLOW], runs: [run('success', { sha: 'b'.repeat(40) })], heads }),
  ).toBe(stated)
  const notMet = { statements: [{ status: 'not_met' as const, text: 'demo-apps never ran' }] }
  expect(proveWorkflows({ acceptance: notMet, workflows: [FLOW], runs: [], heads: [HEAD] })).toBe(notMet)
  expect(proveWorkflows({ acceptance: stated, workflows: ['.github/workflows/ci.yml'], runs: [], heads: [HEAD] })).toBe(
    stated,
  )
})

test('a static check of a workflow file needs no run, a line that claims the run still does', () => {
  const publish = '.github/workflows/publish.yml'
  const statics = [
    'actionlint exit 0 on publish.yml',
    'rg finds every uses: line of publish.yml pinned to a SHA',
    'the SHA pins in publish.yml are on master',
    'publish.yml parses and the file reads as intended',
    'actionlint passes on publish.yml',
  ]
  for (const text of statics) {
    expect(isStaticCheck(text, [publish])).toBe(true)
    const acceptance = { statements: [{ status: 'met' as const, text }] }
    expect(proveWorkflows({ acceptance, workflows: [publish], runs: [], heads: [HEAD] })).toBe(acceptance)
  }
  for (const text of [
    'actionlint passes and publish.yml ran green on the head',
    'publish.yml is green',
    'the run of publish.yml succeeded, grep shows its log',
    'publish.yml renders it',
    'publish.yml passed on the head; actionlint exit 0',
    'the publish workflow passed, lint clean',
    'publish.yml deploys the image; the diff is clean',
  ]) {
    expect(isStaticCheck(text, [publish])).toBe(false)
    const proven = proveWorkflows({
      acceptance: { statements: [{ status: 'met' as const, text }] },
      workflows: [publish],
      runs: [],
      heads: [HEAD],
    })
    expect(proven.unproven).toEqual([1])
  }
  expect(isStaticCheck('actionlint on run.yml exit 0', ['.github/workflows/run.yml'])).toBe(true)
})

test('runs that could not be read, or a ship touching no workflow, change nothing', () => {
  expect(proveWorkflows({ acceptance: stated, workflows: [FLOW], runs: null, heads: [HEAD] })).toBe(stated)
  expect(proveWorkflows({ acceptance: stated, workflows: [], runs: [], heads: [HEAD] })).toBe(stated)
})

test('an unproven line keeps the lines unstated and is cut at 500 characters', () => {
  const long = { statements: [{ status: 'met' as const, text: `demo-apps ${'x'.repeat(600)}` }], unstated: [3] }
  const proven = proveWorkflows({ acceptance: long, workflows: [FLOW], runs: [], heads: [HEAD] })
  expect(proven.unstated).toEqual([3])
  expect(proven.statements[0]?.text.length).toBe(500)
})

test('a line saying the workflow does not run is proven by no run of the named event on the head', () => {
  const lines = [
    'A push starts no demo-apps job',
    'Live on f6eb6a68 (deployed, make version = merge sha, make verify ok): no push run of demo-apps for the merge sha; demo-apps runs only on schedule and dispatch.',
    'demo-apps.yml does not run on a push',
    'no run of demo-apps.yml for the merge sha, actionlint passes',
  ]
  for (const text of lines) {
    const acceptance = { statements: [{ status: 'met' as const, text }] }
    const prove = (runs: WorkflowRun[]) => proveWorkflows({ acceptance, workflows: [FLOW], runs, heads: [HEAD] })
    expect(prove([])).toBe(acceptance)
    expect(prove([run('skipped', { event: 'push' })])).toBe(acceptance)
    const ran = prove([run('success', { event: 'push' })])
    expect(ran.unproven).toEqual([1])
    expect(ran.statements[0]?.text).toStartWith('a run of ')
  }
  const onPush = { statements: [{ status: 'met' as const, text: 'A push starts no demo-apps job' }] }
  expect(
    proveWorkflows({
      acceptance: onPush,
      workflows: [FLOW],
      runs: [run('success', { event: 'schedule' })],
      heads: [HEAD],
    }),
  ).toBe(onPush)
})

test('a named event is read in its inflected forms, and a green check beside an absence claims no run', () => {
  for (const [text, event] of [
    ['no scheduled demo-apps run for the merge sha', 'workflow_dispatch'],
    ['no dispatched demo-apps run for the merge sha', 'push'],
    ['no push run of demo-apps.yml for merge sha f6eb6a68; check green', 'schedule'],
    ['no push run of demo-apps; the nightly lint is green', 'schedule'],
  ] as const) {
    const acceptance = { statements: [{ status: 'met' as const, text }] }
    for (const runs of [[run('success', { event })], []])
      expect(proveWorkflows({ acceptance, workflows: [FLOW], runs, heads: [HEAD] })).toBe(acceptance)
  }
})

test('a "no run" phrase about outcomes, or beside a success claim of the workflow, still needs a successful run', () => {
  for (const text of [
    'no run of demo-apps failed',
    'no demo-apps run was red',
    'demo-apps never ran green',
    'no push run of demo-apps; the dispatched demo-apps run is green',
    'no push run of demo-apps, the dispatched run is green',
    'no push run of demo-apps; the run is green',
    'no push run of demo-apps; the demo-apps run for the merge sha, which is green',
  ]) {
    const acceptance = { statements: [{ status: 'met' as const, text }] }
    expect(proveWorkflows({ acceptance, workflows: [FLOW], runs: [], heads: [HEAD] }).unproven).toEqual([1])
  }
})

test('a met line naming a run GitHub could not be asked for is stated, not judged; a proof note keeps 500 characters', () => {
  const RUN = 53146181589
  const acceptance = { statements: [{ status: 'met' as const, text: `demo-apps is green, run ${RUN}` }] }
  expect(proveWorkflows({ acceptance, workflows: [FLOW], runs: [], heads: [HEAD], unread: [RUN] })).toBe(acceptance)
  const long = { statements: [{ status: 'met' as const, text: `demo-apps ${'x'.repeat(474)} run ${RUN}` }] }
  const proven = proveWorkflows({
    acceptance: long,
    workflows: [FLOW],
    runs: [run('success', { id: RUN, event: 'pull_request', sha: 'c'.repeat(40) })],
    heads: [HEAD],
  })
  expect(proven.statements[0]?.text.length).toBe(500)
  expect(proven.statements[0]?.text).toContain(`proof: run ${RUN}`)
})

test('runIdsOf reads run-id-sized numbers; citedRunIds keeps the met lines about a workflow of the ship', () => {
  expect(runIdsOf('ran as runs 53146181589 and 53146278193, 8 files')).toEqual([53146181589, 53146278193])
  expect(
    citedRunIds(
      [
        { status: 'met', text: 'demo-apps renders it, run 53146181589' },
        { status: 'met', text: 'docs written, see 53146278193' },
        { status: 'not_met', text: 'demo-apps, run 53146000000' },
      ],
      [FLOW],
    ),
  ).toEqual([53146181589])
})

test('a met line cites its run by id: a successful pull_request, schedule or dispatch run of the workflow proves it', () => {
  const RUN = 53146181589
  const text = `demo-apps renders the change; run ${RUN} is green on a temporary branch`
  const acceptance = { statements: [{ status: 'met' as const, text }] }
  const prove = (runs: WorkflowRun[]) => proveWorkflows({ acceptance, workflows: [FLOW], runs, heads: [HEAD] })
  for (const event of ['pull_request', 'schedule', 'workflow_dispatch']) {
    const proven = prove([run('success', { id: RUN, event, sha: 'c'.repeat(40) })])
    expect(proven.unproven).toBeUndefined()
    expect(proven.statements[0]).toEqual({
      status: 'met',
      text: `${text} [proof: run ${RUN}, a ${event} run of demo-apps.yml that succeeded; its triggers cannot fire on the shipped head]`,
    })
  }
  for (const runs of [
    [run('success', { id: RUN, event: 'push', sha: 'c'.repeat(40) })],
    [run('failure', { id: RUN, event: 'pull_request', sha: 'c'.repeat(40) })],
    [run('success', { id: 1, event: 'pull_request', sha: 'c'.repeat(40) })],
    [run('success', { id: RUN, event: 'pull_request', path: '.github/workflows/ci.yml', sha: 'c'.repeat(40) })],
    [run(null, { id: RUN, event: 'pull_request', sha: 'c'.repeat(40) })],
    [run('success', { event: 'pull_request', sha: 'c'.repeat(40) })],
  ]) {
    expect(prove(runs).unproven).toEqual([1])
  }
})
