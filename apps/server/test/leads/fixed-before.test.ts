import { describe, expect, test } from 'bun:test'
import { githubFixedBefore } from '../../src/adapters/github/fixed-before.ts'
import { fixedSection, fixRefs } from '../../src/domains/leads/fixed.ts'

const RUN = 'https://github.com/example/app/actions/runs/100'

describe('fixRefs', () => {
  test('a linked run, and a pull or commit only where the text says it fixed it', () => {
    const refs = fixRefs([
      `${RUN}/job/7 at 23e9d0a4a0553831108d24ca7bad74413da119f9. Close this issue with the fix.`,
      'The red run is fixed on master by #2431; the root cause is fixed in PR #2384 (commit 440dc70d7).',
      'Repaired by commit 440dc70d7. Seen on PR 2436, head 5e808d639. Not fixed by #12.',
    ])
    expect(refs.runs).toEqual([{ slug: 'example/app', id: 100 }])
    expect(refs.pulls).toEqual([2431, 2384])
    expect(refs.commits).toEqual(['440dc70d7'])
  })

  test('a finding that names neither has nothing to look up', () => {
    expect(fixRefs(['The test failed once on head 5e808d639 (PR #2436).'])).toEqual({
      runs: [],
      pulls: [],
      commits: [],
    })
  })
})

/** a GitHub with one workflow: run 100 red on `e2e`, then the listed runs with that job's conclusion */
function github(later: readonly { id: number; e2e: string }[], seen: string[] = []) {
  const run = (id: number, conclusion: string) => ({
    id,
    workflow_id: 5,
    event: 'workflow_dispatch',
    status: 'completed',
    head_branch: 'master',
    head_sha: `${id}`.padStart(40, 'a'),
    conclusion,
  })
  const answer = (path: string): unknown => {
    if (path === '') return { default_branch: 'master' }
    if (path === '/actions/runs/100') return run(100, 'failure')
    const jobs = /^\/actions\/runs\/(\d+)\/jobs/.exec(path)
    if (jobs) {
      const id = Number(jobs[1])
      const conclusion = id === 100 ? 'failure' : later.find((r) => r.id === id)?.e2e
      return { jobs: [{ name: 'e2e', head_sha: 'a'.repeat(40), status: 'completed', conclusion }] }
    }
    if (path.startsWith('/actions/workflows/5/runs'))
      return { workflow_runs: [...later.map((r) => run(r.id, 'success')), run(100, 'failure')] }
    if (path === '/pulls/9')
      return { merged_at: '2026-01-01T00:00:00Z', merge_commit_sha: 'b'.repeat(40), base: { ref: 'master' } }
    if (path === `/compare/${'c'.repeat(9)}...master?per_page=1`) return { status: 'identical' }
    return undefined
  }
  return githubFixedBefore({
    token: 't',
    apiUrl: 'https://api.test',
    run: async () => ({ exitCode: 0, stdout: 'git@github.com:example/app.git\n', stderr: '' }),
    fetch: (async (url: string) => {
      const path = url.replace('https://api.test/repos/example/app', '')
      seen.push(path)
      const body = answer(path)
      return body === undefined ? new Response('', { status: 404 }) : Response.json(body)
    }) as unknown as typeof fetch,
    log: () => {},
  })
}

const refs = { runs: [{ slug: 'example/app', id: 100 }], pulls: [], commits: [] }

describe('githubFixedBefore', () => {
  test('a newer run of the same workflow with the same job green is proof, and the brief says it', async () => {
    const found = await github([{ id: 200, e2e: 'success' }]).look('.', refs)
    expect(found).toMatchObject([{ kind: 'green', greenUrl: 'https://github.com/example/app/actions/runs/200' }])
    expect(fixedSection(found)).toContain('actions/runs/200')
  })

  test('the newest verdict speaks: red again is no proof, a skipped job says nothing', async () => {
    expect(
      await github([
        { id: 300, e2e: 'failure' },
        { id: 200, e2e: 'success' },
      ]).look('.', refs),
    ).toEqual([])
    expect(
      await github([
        { id: 300, e2e: 'skipped' },
        { id: 200, e2e: 'success' },
      ]).look('.', refs),
    ).toHaveLength(1)
    expect(await github([]).look('.', refs)).toEqual([])
  })

  test('a merged pull request is proof; a number that is none, and another repo, are not', async () => {
    const seen: string[] = []
    const gh = github([], seen)
    expect(await gh.look('.', { runs: [], pulls: [9, 10], commits: [] })).toMatchObject([{ kind: 'pull', number: 9 }])
    expect(await gh.look('.', { runs: [{ slug: 'other/repo', id: 100 }], pulls: [], commits: [] })).toEqual([])
    expect(seen).not.toContain('/actions/runs/100')
    expect(await gh.look('.', { runs: [], pulls: [], commits: ['c'.repeat(9), 'd'.repeat(9)] })).toMatchObject([
      { kind: 'commit', sha: 'c'.repeat(9) },
    ])
  })
})
