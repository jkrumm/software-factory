import { COMMIT_SHA, GREEN_BRANCH } from '@software-factory/contract'
import type { GreenBranch } from '../../domains/quality/batch.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { gitIn } from '../process.ts'

const FETCH_TIMEOUT_MS = 90_000
const PUSH_TIMEOUT_MS = 60_000
const MAX_PROBLEM_CHARS = 200
const REF = `refs/heads/${GREEN_BRANCH}`

/**
 * The branch `green` on origin, moved by git from the server's checkout of the repo and never by a workflow, whose token
 * may not move a branch over a change of `.github/workflows`. The push is never forced, so origin refuses a move back.
 */
export function gitGreen(options: { locate(repo: string): Promise<Result<string>> }): GreenBranch {
  return {
    async move({ repo, branch, sha }) {
      if (!COMMIT_SHA.test(sha)) return err(portError('refused', 'not a whole commit id'))
      const located = await options.locate(repo)
      if (!located.ok) return located
      const git = (args: string[], timeoutMs?: number) =>
        gitIn(located.value, args, { group: true, ...(timeoutMs ? { timeoutMs } : {}) })
      const failed = (what: string, done: { stderr?: string; exitCode: number }) =>
        portError('unreadable', `${what} failed: ${done.stderr?.trim().slice(-MAX_PROBLEM_CHARS) || done.exitCode}`)
      /** true, false, or an error where git could not say */
      const holds = async (older: string, newer: string) => {
        const done = await git(['merge-base', '--is-ancestor', older, newer])
        return done.exitCode > 1 ? err(failed('git merge-base', done)) : ok(done.exitCode === 0)
      }

      try {
        const fetched = await git(['fetch', '--quiet', '--no-tags', 'origin', branch], FETCH_TIMEOUT_MS)
        if (fetched.exitCode !== 0) return err(failed(`git fetch ${branch}`, fetched))
        const landed = await holds(sha, 'FETCH_HEAD')
        if (!landed.ok) return landed
        if (!landed.value) return err(portError('refused', `${sha.slice(0, 10)} is not on ${branch}`))

        const listed = await git(['ls-remote', 'origin', REF], FETCH_TIMEOUT_MS)
        if (listed.exitCode !== 0) return err(failed('git ls-remote', listed))
        const current = listed.stdout.split(/\s/)[0] ?? ''
        if (current === sha) return ok('there')
        if (current) {
          // a commit git does not have here is on no branch it fetched: the push below then refuses
          const further = await holds(sha, current)
          if (further.ok && further.value) return ok('ahead')
        }

        const pushed = await git(['push', '--quiet', '--no-verify', 'origin', `${sha}:${REF}`], PUSH_TIMEOUT_MS)
        if (pushed.exitCode === 0) return ok('moved')
        return err({ ...failed(`git push of ${GREEN_BRANCH}`, pushed), kind: 'refused' })
      } catch (error) {
        return err(portError('unreadable', error instanceof Error ? error.message : String(error)))
      }
    },
  }
}
