import { collect } from './collect.ts'
import { hookMain, type SaveWork } from './hook.ts'
import { snapshot } from './remote-step.ts'

/** `factory hook save`: the hook's own steps, with the save between reading its input and recording the line. */
export const saveHookMain = (env: Record<string, string | undefined>, stdin?: () => Promise<string>): Promise<number> =>
  hookMain(['save'], env, stdin, undefined, undefined, saveWork)

/** Under the hook's own limit of 60 s. */
const GIT_TIMEOUT_MS = 30_000

/**
 * A remote lead's turn end (`factory hook save`): the whole worktree, uncommitted and untracked files as `.gitignore`
 * leaves them, as one commit on `refs/factory/saves/<issue>-<attempt>` of the attempt's out repo. Neither the branch nor
 * the index is touched, and the push stays on the host, so it works while the mini is away. The answer goes into the
 * `saved` line: the commit, or why there is none. The next turn end tries again.
 */
const saveWork: SaveWork = async (input) => {
  const { env } = input
  if (!input.root) return { failed: 'the hook names no project directory' }
  const git = (cwd: string, ...args: string[]) =>
    collect(['git', '-C', cwd, ...args], { timeoutMs: GIT_TIMEOUT_MS, env })
  const top = await git(input.root, 'rev-parse', '--show-toplevel')
  if (top.code !== 0) return { failed: 'the project directory is no git worktree' }
  const root = top.stdout.trim()
  const shot = await snapshot({ root, carry: [], env })
  if ('failed' in shot) return { failed: shot.failed.slice(0, 300) }
  const ref = `refs/factory/saves/${input.attempt}`
  const pushed = await git(root, 'push', '-q', '--no-verify', 'origin', `+${shot.sha}:${ref}`)
  if (pushed.code !== 0) return { failed: `git push failed: ${pushed.stderr.trim().split('\n').at(-1)}`.slice(0, 300) }
  return { sha: shot.sha }
}
