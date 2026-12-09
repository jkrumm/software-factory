import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import type { DeployedCommit } from '../../domains/improve/throughput-review.ts'
import { CannotExecute, GitTimeout, gitIn } from '../process.ts'

/** The most commits one read lists: the packet carries 50, so a longer history is cut at the newest. */
const MOST_COMMITS = 50

const COMMIT = '\u001e'
const FIELD = '\u001f'

/**
 * The commits the factory deployed after `since`, newest first, with the paths each changed: the history of `ref` (the commit the
 * server runs, `FACTORY_VERSION`; HEAD of the main checkout when the server is a dev build) in the factory's own checkout. A deploy
 * rolls the main checkout's HEAD forward, so the commits between two deploys are what the later one brought.
 */
export function gitDeploys(options: {
  /** the factory's main checkout */
  locate(): Promise<Result<string, PortError>>
  ref: string
  timeoutMs: number
}) {
  const ref = /^[0-9a-f]{7,40}$/.test(options.ref) ? options.ref : 'HEAD'
  return async (since: Date): Promise<Result<DeployedCommit[], PortError>> => {
    const dir = await options.locate()
    if (!dir.ok) return dir
    try {
      const log = await gitIn(
        dir.value,
        [
          'log',
          ref,
          `--since=${since.toISOString()}`,
          `-n${MOST_COMMITS}`,
          '--name-only',
          `--format=${COMMIT}%H${FIELD}%cI`,
        ],
        { timeoutMs: options.timeoutMs, group: true, env: { LC_ALL: 'C' } },
      )
      if (log.exitCode !== 0)
        return err(portError('gone', `git log ${ref} in the factory checkout exited ${log.exitCode}`))
      return ok(
        log.stdout
          .split(COMMIT)
          .filter((block) => block.trim() !== '')
          .flatMap((block) => {
            const [head = '', ...rest] = block.split('\n')
            const [commit, at] = head.split(FIELD)
            if (!commit || !at) return []
            return [{ commit, at: new Date(at), paths: rest.map((path) => path.trim()).filter((path) => path !== '') }]
          }),
      )
    } catch (error) {
      if (error instanceof GitTimeout) return err(portError('timeout', 'git log in the factory checkout timed out'))
      if (error instanceof CannotExecute) return err(portError('gone', error.message))
      throw error
    }
  }
}
