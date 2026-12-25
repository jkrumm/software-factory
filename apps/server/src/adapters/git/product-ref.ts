import type { PublicRef } from '@software-factory/contract/project'
import type { PublicRefs } from '../../domains/quality/product-live.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import { CannotExecute, GitTimeout, gitIn, type Run } from '../process.ts'

const FETCH_TIMEOUT_MS = 30_000

const nameOf = (ref: PublicRef): string => ('branch' in ref ? `branch ${ref.branch}` : `tag ${ref.tag}`)

/**
 * The users' ref of a repo, read from its main checkout after a fetch of origin (tags with it): a branch as the remote has
 * it, or the newest tag matching the glob by version. A fetch that fails is an error, never an answer from stale refs.
 */
export function gitPublicRefs(
  repos: { locate(repo: string): Promise<Result<string>> },
  options: { timeoutMs: number; run?: Run; git?: string },
): PublicRefs {
  return {
    async read(repo, asked, shas) {
      const located = await repos.locate(repo)
      if (!located.ok) return located
      const dir = located.value
      const git = async (args: string[], timeoutMs = options.timeoutMs) => {
        const done = await gitIn(dir, args, {
          ...(options.run ? { run: options.run } : {}),
          ...(options.git ? { git: options.git } : {}),
          timeoutMs,
          group: true,
          env: { LC_ALL: 'C' },
        })
        if (done.exitCode !== 0) {
          throw new Error(`git ${args[0]} failed (exit ${done.exitCode}): ${scrub(done.stderr ?? '').slice(0, 200)}`)
        }
        return done.stdout.trim()
      }
      try {
        await git(['fetch', '-q', '--prune', '--tags', 'origin'], FETCH_TIMEOUT_MS)
        const ref =
          'branch' in asked
            ? `refs/remotes/origin/${asked.branch}`
            : await git([
                '-c',
                'versionsort.suffix=-',
                'for-each-ref',
                '--sort=-version:refname',
                '--count=1',
                '--format=%(refname)',
                `refs/tags/${asked.tag}`,
              ])
        if (ref === '') return err(portError('unreadable', `no ${nameOf(asked)} in the repo`))
        const commit = await git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])
        const reachable = new Set((await git(['rev-list', commit])).split('\n'))
        return ok({
          ref: ref.replace(/^refs\/(remotes|tags)\//, ''),
          commit,
          holds: new Set(shas.filter((sha) => reachable.has(sha))),
        })
      } catch (error) {
        const detail = `${nameOf(asked)}: ${error instanceof Error ? error.message : String(error)}`
        if (error instanceof CannotExecute) return err(portError('gone', detail))
        return err(portError(error instanceof GitTimeout ? 'timeout' : 'unreadable', detail))
      }
    },
  }
}
