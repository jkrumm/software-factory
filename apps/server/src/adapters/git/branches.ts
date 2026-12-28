import * as z from 'zod'
import type { BranchCleaning, LeadBranches } from '../../domains/leads/ports.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { githubReader } from '../github/reader.ts'
import { gitIn as runGit, type Run } from '../process.ts'
import { forgetWorktree } from '../worktree-record.ts'
import { type GitProbe, originDefaultOf, refOnBase, shippedHolds } from './worktrees.ts'

const FETCH_TIMEOUT_MS = 90_000
const PUSH_TIMEOUT_MS = 60_000
const NOT_MERGED = 'its commits are not on origin/master and no merged PR or shipped commit'

const Pulls = z.array(
  z.looseObject({
    merged_at: z.string().nullish(),
    head: z.looseObject({ sha: z.string().regex(/^[0-9a-f]{40,64}$/) }).nullish(),
  }),
)

export interface GitBranchesOptions {
  /** `FACTORY_GITHUB_TOKEN`; without it the merged pull request is not asked */
  token: string | null
  /** the API base (`FACTORY_GITHUB_API_URL`) */
  apiUrl: string
  run?: Run
  fetch?: typeof fetch
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Takes away the branches a closed Issue's leads left, local and on origin. It asks the remote first; a failed fetch
 * leaves the old copy of origin's branches, so the delete on origin is leased to the commit that was judged, and one that
 * moved since stays. It never touches a branch that a worktree has checked out, and never a branch of another number.
 * Nothing here throws: a failure on a branch keeps that branch and says why.
 */
export function gitBranches(options: GitBranchesOptions): LeadBranches {
  const { api, read, slugOf } = githubReader(options)
  const withRun = options.run ? { run: options.run } : {}

  async function raw(repo: string, args: string[], timeoutMs?: number): Promise<{ exitCode: number; stdout: string }> {
    try {
      return await runGit(repo, args, { ...withRun, ...(timeoutMs ? { timeoutMs } : {}) })
    } catch {
      return { exitCode: -1, stdout: '' }
    }
  }
  const git: GitProbe = async (repo, ...args) => {
    const done = await raw(repo, args)
    return done.exitCode === 0 ? done.stdout.trim() : undefined
  }

  async function checkedOut(repo: string): Promise<Map<string, string>> {
    const listing = (await git(repo, 'worktree', 'list', '--porcelain')) ?? ''
    const found = new Map<string, string>()
    for (const block of listing.split('\n\n')) {
      const lines = block.split('\n')
      const path = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length)
      const branch = lines.find((line) => line.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length)
      if (path && branch) found.set(branch, path)
    }
    return found
  }

  /** Whether a merged pull request of the branch held all of every tip: a commit pushed after the merge is on none. */
  async function mergedPull(repo: string, branch: string, tips: string[]): Promise<boolean> {
    const slug = await slugOf(repo)
    if (!slug.ok) return false
    const head = encodeURIComponent(`${slug.value.split('/')[0]}:${branch}`)
    const pulls = await read(`${api}/repos/${slug.value}/pulls?head=${head}&state=all`, Pulls)
    if (!pulls.ok) return false
    for (const pull of pulls.value) {
      const merged = pull.merged_at ? pull.head?.sha : undefined
      // a head git does not have fails the ancestry check, and keeps the branch
      if (
        merged &&
        (await every(tips, async (tip) => (await git(repo, 'merge-base', '--is-ancestor', tip, merged)) === ''))
      ) {
        return true
      }
    }
    return false
  }

  async function every(tips: string[], holds: (tip: string) => Promise<boolean>): Promise<boolean> {
    for (const tip of tips) if (!(await holds(tip))) return false
    return true
  }

  async function clean(input: Parameters<LeadBranches['clean']>[0]): Promise<Result<BranchCleaning>> {
    const { repo, issue, closed, shipped } = input
    await raw(repo, ['fetch', '-q', '--prune', 'origin'], FETCH_TIMEOUT_MS)

    const listing = await raw(repo, [
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      'refs/heads/factory/',
      'refs/remotes/origin/factory/',
    ])
    if (listing.exitCode !== 0) return err(portError('gone', `git for-each-ref failed in ${repo}`))
    const own = new RegExp(`^(refs/heads/|refs/remotes/origin/)(factory/${escaped(String(issue))}-\\d+)$`)
    /** the commit each copy was at; origin's as the last fetch left it */
    const refs = new Map<string, { head?: string; origin?: string }>()
    for (const line of listing.stdout.split('\n')) {
      const [ref = '', sha = ''] = line.trim().split(' ')
      const [, where, name] = own.exec(ref) ?? []
      if (!where || !name) continue
      const copy = where === 'refs/heads/' ? { head: sha } : { origin: sha }
      refs.set(name, { ...refs.get(name), ...copy })
    }

    const base = await originDefaultOf(git, repo)
    // a record of a removed tree would keep its branch checked out
    for (const [name, path] of await checkedOut(repo)) if (refs.has(name)) await forgetWorktree(repo, path, withRun)
    const trees = await checkedOut(repo)
    const result: BranchCleaning = { deleted: [], kept: [] }
    for (const [name, copies] of [...refs].sort(([a], [b]) => a.localeCompare(b))) {
      const keep = (why: string) => result.kept.push({ branch: name, why })
      const tree = trees.get(name)
      if (tree) {
        keep(`checked out in the worktree ${tree}`)
        continue
      }
      const tips = [copies.head ? `refs/heads/${name}` : undefined, copies.origin].filter((tip) => tip !== undefined)
      const settled =
        closed === 'dropped' ||
        closed === 'cancelled' ||
        (base !== undefined &&
          (await every(
            tips,
            async (tip) =>
              (await refOnBase(git, repo, tip, base)) || (await shippedHolds(git, repo, tip, base, shipped)),
          ))) ||
        (await mergedPull(repo, name, tips))
      if (!settled) {
        keep(NOT_MERGED)
        continue
      }
      // local first: git refuses a branch a worktree uses, also one the listing above missed (a stopped rebase)
      if (copies.head && (await git(repo, 'branch', '-D', name)) === undefined) {
        keep('git branch -D failed')
        continue
      }
      if (copies.origin) {
        const lease = `--force-with-lease=refs/heads/${name}:${copies.origin}`
        const pushed = await raw(repo, ['push', lease, 'origin', `:refs/heads/${name}`], PUSH_TIMEOUT_MS)
        if (pushed.exitCode !== 0) {
          // the empty old value: only a branch that is still gone is put back
          const restored = !copies.head || (await git(repo, 'update-ref', `refs/heads/${name}`, copies.head, '')) === ''
          keep(`git push origin --delete failed${restored ? '' : `; the local branch was at ${copies.head}`}`)
          continue
        }
      }
      result.deleted.push(name)
    }
    return ok(result)
  }

  return { clean }
}
