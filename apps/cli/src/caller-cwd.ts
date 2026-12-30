import { realpathSync } from 'node:fs'

/** The directory the caller runs in, symlinks resolved: the form the server matches a step or a merge window to a lead's worktree by. */
export function callerCwd(): string | undefined {
  try {
    return realpathSync(process.cwd())
  } catch {
    return undefined
  }
}
