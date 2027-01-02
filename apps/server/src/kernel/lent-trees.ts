import { basename } from 'node:path'

/**
 * Trees of a project that lie outside its directory: throwaway checkouts the server made itself and runs a step in. The
 * slot calls know a step's project by the caller's directory alone, so without this such a run belongs to no project and
 * never leaves the mini. Held in this process, which is the one those calls reach.
 */
export function lentTrees() {
  const repos = new Map<string, string>()
  return {
    /** `tree` counts as inside `repo` until the returned call. */
    lend(tree: string, repo: string): () => void {
      repos.set(tree, repo)
      return () => void repos.delete(tree)
    },
    /** A caller's directory as the slot calls read it: a lent tree's root stands as a directory of its repo. */
    place(cwd: string): string {
      const repo = repos.get(cwd)
      return repo === undefined ? cwd : `${repo}/.lent/${basename(cwd)}`
    },
  }
}

export type LentTrees = ReturnType<typeof lentTrees>
