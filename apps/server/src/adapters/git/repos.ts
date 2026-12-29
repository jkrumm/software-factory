import { realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, sep } from 'node:path'
import type { Repos } from '../../domains/leads/ports.ts'
import { err, ok, portError } from '../../kernel/result.ts'

const withSeparator = (path: string): string => (path.endsWith(sep) ? path : `${path}${sep}`)

async function realDirectory(path: string): Promise<string | undefined> {
  try {
    const real = await realpath(path)
    return (await stat(real)).isDirectory() ? real : undefined
  } catch {
    return undefined
  }
}

/**
 * The trust boundary (`AGENTS.md`): the token can start Claude Code with `--dangerously-skip-permissions`, so a repo is a
 * directory strictly inside an allowed root, after `realpath` on both sides, so neither `..` nor a link leads out. A
 * repo is a path or a name found directly under a root; the root itself is never a repo.
 *
 * `allow` admits single repos outside the roots (`FACTORY_REPO_ALLOW`): each entry is one repo's directory, matched by
 * `realpath` like a root, so the repo itself and its worktrees are in and its siblings are not. A bare name matches an
 * entry's directory name. A name may go on into its repo (`home/repos/some-service`, a member of a home project); where
 * it lands is held to the same boundary.
 */
export function rootedRepos(roots: readonly string[], allow: readonly string[] = []): Repos {
  return {
    async locate(repo) {
      const [head, ...rest] = repo.split('/')
      const candidates = isAbsolute(repo)
        ? [repo]
        : [
            ...roots.map((root) => join(root, repo)),
            ...allow.filter((entry) => basename(entry) === head).map((entry) => join(entry, ...rest)),
          ]
      for (const candidate of candidates) {
        const real = await realDirectory(candidate)
        if (!real) continue
        for (const root of roots) {
          const realRoot = await realpath(root).catch(() => undefined)
          if (realRoot && real.startsWith(withSeparator(realRoot)) && real !== realRoot) return ok(real)
        }
        for (const entry of allow) {
          const realEntry = await realpath(entry).catch(() => undefined)
          if (realEntry && (real === realEntry || real.startsWith(withSeparator(realEntry)))) return ok(real)
        }
      }
      return err(
        portError(
          'refused',
          `repo ${repo} is not a directory inside the allowed roots (FACTORY_REPO_ROOTS, FACTORY_REPO_ALLOW)`,
        ),
      )
    },
  }
}

/**
 * Whether a located repo is admitted by `allow` alone: inside an allowed repo and strictly inside no root. A repo under a
 * root is the owner's own; one that only the allowlist admits belongs to somebody else's organisation.
 */
export function allowOnly(roots: readonly string[], allow: readonly string[]): (real: string) => Promise<boolean> {
  return async (real) => {
    for (const root of roots) {
      const realRoot = await realpath(root).catch(() => undefined)
      if (realRoot && real.startsWith(withSeparator(realRoot)) && real !== realRoot) return false
    }
    for (const entry of allow) {
      const realEntry = await realpath(entry).catch(() => undefined)
      if (realEntry && (real === realEntry || real.startsWith(withSeparator(realEntry)))) return true
    }
    return false
  }
}
