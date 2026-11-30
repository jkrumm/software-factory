import { readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { MERGE_QUEUE_SUFFIX, QUEUE_ENTRY } from '@software-factory/contract'
import type { MergeLine } from '../../domains/improve/ports.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { parseLsofCwd } from '../planning/processes.ts'
import { runProcess } from '../process.ts'

const LSOF_TIMEOUT_MS = 10_000

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

/** The pids with an entry in any project's line under `dir`; a directory that is not there holds none. */
async function pidsInLine(dir: string): Promise<number[]> {
  const entriesOf = async (path: string) => {
    try {
      return await readdir(path)
    } catch (error) {
      if (missing(error)) return []
      throw error
    }
  }
  const lines = (await entriesOf(dir)).filter((name) => name.endsWith(MERGE_QUEUE_SUFFIX))
  const entries = await Promise.all(lines.map((line) => entriesOf(join(dir, line))))
  return entries.flat().flatMap((name) => {
    const pid = Number(QUEUE_ENTRY.exec(name)?.[2])
    return pid > 0 ? [pid] : []
  })
}

/**
 * The merge window's line as the lead's own `factory land` left it: an entry per call, held from its asking until it gave
 * the window back, naming a pid. The call runs in the lead's worktree, so a waiter is the lead's when `lsof` puts its
 * directory there. A dead waiter's entry (nobody behind it removed it yet) has no directory and counts for nobody.
 */
export function hostMergeLine(options: { dir: string; lsofBin: string }): MergeLine {
  return {
    async waiting(worktree): Promise<Result<boolean, PortError>> {
      try {
        const pids = await pidsInLine(options.dir)
        if (pids.length === 0) return ok(false)
        const out = await runProcess(
          [options.lsofBin, '-nP', '-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')],
          LSOF_TIMEOUT_MS,
          { group: true },
        )
        // lsof exits 1 when one of the pids is gone, and still lists the rest
        if (out.timedOut) return err(portError('timeout', 'lsof did not answer in time'))
        // lsof prints resolved paths
        const root = await realpath(worktree).catch(() => worktree)
        const cwds = [...parseLsofCwd(out.stdout).values()]
        return ok(cwds.some((cwd) => cwd === root || cwd.startsWith(`${root}/`)))
      } catch (error) {
        return err(portError('unreadable', `the merge line could not be read: ${String(error)}`))
      }
    },
  }
}
