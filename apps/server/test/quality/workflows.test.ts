import { expect, test } from 'bun:test'
import {
  isStaticCheck,
  namesWorkflow,
  proveWorkflows,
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
