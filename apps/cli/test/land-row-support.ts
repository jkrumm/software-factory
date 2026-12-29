import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PlanRowView } from '@software-factory/contract'
import { BRANCH, git, state, work } from './land-support.ts'

/** The row fixtures of land-row.test.ts and the ship read in land-resolved.test.ts: no server import here. */
export const OPEN = 'docs/plan/demo/a.yaml'
export const DONE = 'docs/plan/demo/done/a.yaml'
export const MOVE = 'docs: move row a to done'

const view = (over: Partial<PlanRowView>): PlanRowView => ({
  key: 'a',
  title: 'A row',
  short: 'A row',
  kind: null,
  state: 'open',
  issue: 'issue_7',
  reason: null,
  outcome: null,
  closed: null,
  target: 'app',
  after: [],
  what: null,
  plan: 'demo',
  path: OPEN,
  error: null,
  ...over,
})

/** Master holds the row file, the branch sits on it, and the server's plan names it as `over` says. */
export async function row(over: Partial<PlanRowView> = {}): Promise<void> {
  await git(work, 'checkout', '--quiet', 'master')
  await git(work, 'pull', '--quiet', 'origin', 'master')
  await mkdir(join(work, 'docs/plan/demo'), { recursive: true })
  await writeFile(join(work, OPEN), 'title: A row\nfacts:\n  why: because\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '--quiet', '-m', 'docs(plan): the row')
  await git(work, 'push', '--quiet', 'origin', 'master')
  await git(work, 'checkout', '--quiet', BRANCH)
  await git(work, 'rebase', '--quiet', 'master')
  await git(work, 'push', '--quiet', '--force', 'origin', 'HEAD')
  const plan = { project: 'app', sha: null, error: null, warnings: [], pruned: 0, chunks: {}, rows: [view(over)] }
  await writeFile(join(state, 'plan-show'), JSON.stringify(plan))
}

export const moves = async (range: string) =>
  (await git(work, 'log', '--format=%s', range)).split('\n').filter((subject) => subject === MOVE)
