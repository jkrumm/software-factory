import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { RepoFiles } from '../../domains/intake/ports.ts'

/** The projects' checkouts under the source root; a repo stored by its path is read there. */
export function checkoutFiles(options: { sourceRoot: string }): RepoFiles {
  return {
    async holdsAny(repo, paths) {
      const dir = isAbsolute(repo) ? repo : join(options.sourceRoot, repo)
      const found = await Promise.all(
        paths.map((path) =>
          stat(join(dir, path)).then(
            (entry) => entry.isFile(),
            () => false,
          ),
        ),
      )
      return found.includes(true)
    },
  }
}
