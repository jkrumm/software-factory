import { EXIT_TIMEOUT, withStderr } from '../../process.ts'
import type { Checkout, FixEntry } from '../../../domains/hygiene/hygiene-model.ts'
import { forgetWorktree } from '../../worktree-record.ts'
import { exec, type Tools } from '../git.ts'
import { leadBranchIssue } from '../../../kernel/ids.ts'
import { closedUnmergedAt, scanStale, type StaleBranch } from '../probes/stale.ts'

const GIT_TIMEOUT_MS = 60_000

/** The first line of a git failure, flattened. */
const firstLine = (text: string): string =>
  text
    .split('\n')
    .find((line) => line.trim())
    ?.trim()
    .slice(0, 160) ?? 'no output'

/** Output git prints for a branch that is gone already: deleting it again is done, not a failure. */
const GONE = /remote ref does not exist|unable to delete .*remote ref does not exist/i

/** Whether origin no longer holds the branch: a lease refuses the delete of a branch already gone, and that is done. */
async function goneOnOrigin(tools: Tools, path: string, name: string): Promise<boolean> {
  const result = await exec(
    withStderr([tools.git, 'ls-remote', '--heads', 'origin', `refs/heads/${name}`]),
    GIT_TIMEOUT_MS,
    path,
  )
  return result.exitCode === 0 && result.stdout.trim() === ''
}

/** The flagged branches the fix may delete: merged, or the head of a pull request closed unmerged (a lead's branch never is). */
async function deletableBranches(tools: Tools, path: string, branches: StaleBranch[]): Promise<StaleBranch[]> {
  const out: StaleBranch[] = []
  for (const branch of branches) {
    if (branch.why === 'merged') out.push(branch)
    else if (!leadBranchIssue(branch.name) && (await closedUnmergedAt(tools, path, branch.name, branch.tip)))
      out.push(branch)
  }
  return out
}

/**
 * The scripted fix of the `stale` probe: it deletes what the probe calls merged or closed with its pull request, and nothing
 * else. A remote branch merged into the default branch loses nothing (its content is in the default, through the merge or squash
 * that closed its pull request), and a branch at the head of a pull request closed unmerged loses nothing either (GitHub keeps
 * that head under `refs/pull/N/head`). A worktree whose head is in the default branch and
 * that nobody touched for two days loses nothing either, and `git worktree remove` without `--force` still refuses one with
 * changes or a lock. A branch or worktree that is only untouched is a decision, not a script's. Idempotent: a branch that is
 * gone already counts as deleted.
 */
export async function fixStale(tools: Tools, checkout: Checkout, keys: ReadonlySet<string>): Promise<FixEntry[]> {
  const scan = await scanStale(tools, checkout.path)
  if (typeof scan === 'string') return []
  const entries: FixEntry[] = []

  if (keys.has('stale:branches')) {
    const deletable = await deletableBranches(tools, checkout.path, scan.branches)
    if (deletable.length) {
      let deleted = 0
      const refused: string[] = []
      for (const branch of deletable) {
        const result = await exec(
          withStderr([
            tools.git,
            'push',
            '-q',
            `--force-with-lease=refs/heads/${branch.name}:${branch.tip}`,
            'origin',
            `:refs/heads/${branch.name}`,
          ]),
          GIT_TIMEOUT_MS,
          checkout.path,
        )
        if (
          result.exitCode === 0 ||
          GONE.test(result.stdout) ||
          (await goneOnOrigin(tools, checkout.path, branch.name))
        )
          deleted++
        else {
          refused.push(
            `${branch.name}: ${result.exitCode === EXIT_TIMEOUT ? 'did not finish' : firstLine(result.stdout)}`,
          )
        }
      }
      entries.push(
        refused.length
          ? {
              key: 'stale:branches',
              outcome: 'failed',
              detail: `deleted ${deleted} of ${deletable.length} remote branches; ${refused.length} refused`,
              output: refused.slice(0, 8),
            }
          : {
              key: 'stale:branches',
              outcome: 'fixed',
              detail: `deleted ${deleted} remote branch${deleted === 1 ? '' : 'es'}`,
            },
      )
    }
  }

  if (keys.has('stale:worktrees')) {
    const targets = scan.worktrees.filter(({ why }) => why === 'prunable' || why === 'merged')
    if (targets.length) {
      let removed = 0
      const refused: string[] = []
      for (const { worktree, why } of targets) {
        if (why === 'prunable') {
          await forgetWorktree(checkout.path, worktree.path, { git: tools.git })
          removed++
          continue
        }
        const result = await exec(
          withStderr([tools.git, 'worktree', 'remove', worktree.path]),
          GIT_TIMEOUT_MS,
          checkout.path,
        )
        if (result.exitCode === 0) removed++
        else refused.push(`${worktree.path.split('/').slice(-2).join('/')}: ${firstLine(result.stdout)}`)
      }
      entries.push(
        refused.length
          ? {
              key: 'stale:worktrees',
              outcome: 'failed',
              detail: `removed ${removed} of ${targets.length} leftover worktrees; ${refused.length} refused`,
              output: refused.slice(0, 8),
            }
          : {
              key: 'stale:worktrees',
              outcome: 'fixed',
              detail: `removed ${removed} leftover worktree${removed === 1 ? '' : 's'}`,
            },
      )
    }
  }
  return entries
}
