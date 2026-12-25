import type { MainCheckouts } from '../../domains/leads/ports.ts'
import type { Clock } from '../../kernel/clock.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { CannotExecute, GitTimeout, type Run } from '../process.ts'
import { readMainCheckout } from './git.ts'

/**
 * The main checkout of a repo the factory may look at (inside the allowed roots); one it may not is no finding. A good
 * read answers for `keepMs` (the steward looks every few seconds, a checkout rarely moves); a failed one is never kept.
 */
export function gitMainCheckouts(
  repos: { locate(repo: string): Promise<Result<string>> },
  clock: Clock,
  options: { keepMs: number; run?: Run; git?: string },
): MainCheckouts {
  const kept = new Map<string, { at: number; value: Awaited<ReturnType<typeof readMainCheckout>> }>()
  return {
    async look(repo) {
      const at = clock.now().getTime()
      const last = kept.get(repo)
      if (last && at - last.at < options.keepMs) return ok(last.value)
      const located = await repos.locate(repo)
      if (!located.ok) return ok(null)
      return readMainCheckout(located.value, options).then(
        (value) => {
          kept.set(repo, { at, value })
          return ok(value)
        },
        (error: unknown) => err(failure(error)),
      )
    },
  }
}

const failure = (error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error)
  if (error instanceof CannotExecute) return portError('gone', detail)
  return portError(error instanceof GitTimeout ? 'timeout' : 'unreadable', detail)
}
