import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ghPorts, judge, report, type ProvenPorts, type PullRef, type Run } from '../ci-proven.ts'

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
    ...over,
  }
}

describe('judge', () => {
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

  test('a spawn that failed runs the full gate and names the cause', () => {
    process.env.PATH = dir
    const verdict = judge({ ports: ghPorts({ repo: 'o/r', ref: 'master', runId: 1 }), sha: SHA })
    expect(verdict).toMatchObject({ stands: false, reason: expect.stringContaining('Executable not found') })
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
