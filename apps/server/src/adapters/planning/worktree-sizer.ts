import { mibOfDu } from '../../domains/capacity/disk.ts'
import type { WorktreeSizer } from '../../domains/capacity/ports.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import { CannotExecute, EXIT_TIMEOUT, runProcess } from '../process.ts'

/** A worktree with a build output is some GiB over many files: `du` reads it in seconds, and past this it is left for the next try. */
const DU_TIMEOUT_MS = 90_000

/**
 * What a worktree takes on disk, by `du -sk`. APFS clones (a build output copied from the target seed) are counted in full by
 * `du`, so the figure is above what the volume really loses: a fit that errs towards refusing, never towards filling the disk.
 */
export function duSizer(options: { du?: string } = {}): WorktreeSizer {
  const du = options.du ?? 'du'
  return {
    async sizeMib(path) {
      try {
        const out = await runProcess([du, '-sk', path], DU_TIMEOUT_MS)
        if (out.exitCode === EXIT_TIMEOUT)
          return err(portError('timeout', `du took longer than ${DU_TIMEOUT_MS / 1000} s`))
        if (out.exitCode !== 0) return err(portError('unreadable', `du exited ${out.exitCode}`))
        const mib = mibOfDu(out.stdout)
        return mib === null ? err(portError('unreadable', 'du printed no size')) : ok(mib)
      } catch (error) {
        return err(portError(error instanceof CannotExecute ? 'gone' : 'unreadable', String(error)))
      }
    },
  }
}
