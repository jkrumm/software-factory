import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { RepoFiles } from '../../domains/intake/ports.ts'
import { directoryThere } from '../git/directory-there.ts'

/** The projects' main checkouts: the one a project names, else its directory under the source root. */
export function checkoutFiles(options: { sourceRoot: string }): RepoFiles {
  return {
    async holdsAny(project, paths) {
      const dir = project.checkout ?? join(options.sourceRoot, project.repo)
      if (!(await directoryThere(dir))) return null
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
