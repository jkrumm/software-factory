import { readdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { MERGE_QUEUE_SUFFIX, QUEUE_ENTRY } from '@software-factory/contract'
import type { MergeLine } from '../../domains/improve/ports.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { parseLsofCwd } from '../planning/processes.ts'
import { childEnv, runProcess } from '../process.ts'

/** the hang guard of one `ps` or `lsof` */
const TOOL_TIMEOUT_MS = 10_000

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

/** A caller an entry names: its pid and, as its text `<pid>@<start>` says it, when that process started. */
interface Caller {
  pid: number
  start: string | undefined
}

/** The callers with an entry in any project's line under `dir`; a directory that is not there holds none. */
async function callersInLine(dir: string): Promise<Caller[]> {
  const entriesOf = async (path: string) => {
    try {
      return await readdir(path)
    } catch (error) {
      if (missing(error)) return []
      throw error
    }
  }
  const lines = (await entriesOf(dir)).filter((name) => name.endsWith(MERGE_QUEUE_SUFFIX))
  const callerOf = async (path: string, name: string): Promise<Caller[]> => {
    const pid = Number(QUEUE_ENTRY.exec(name)?.[2])
    if (!(pid > 0)) return []
    try {
      const text = await readFile(path, 'utf8')
      return [{ pid, start: /^[0-9]+@(.+)$/.exec(text)?.[1] }]
    } catch (error) {
      // the call left the line since the directory was listed
      if (missing(error)) return []
      throw error
    }
  }
  const callers = await Promise.all(
    lines.map(async (line) => {
      const names = await entriesOf(join(dir, line))
      return Promise.all(names.map((name) => callerOf(join(dir, line, name), name)))
    }),
  )
  return callers.flat(2)
}

/**
 * When each live pid of `pids` started, as the CLI wrote it into its entry (`startTimeOf`, `apps/cli/src/pid-lock.ts`):
 * `ps -o lstart=` in the C locale and the host's zone, single spaces. Null when `ps` did not answer.
 */
async function startTimes(psBin: string, pids: readonly number[]): Promise<Map<number, string> | null> {
  const { TZ: _serversZone, ...env } = childEnv({ LC_ALL: 'C' })
  const out = await runProcess([psBin, '-o', 'pid=,lstart=', '-p', pids.join(',')], TOOL_TIMEOUT_MS, { env })
  if (out.timedOut) return null
  return new Map(
    out.stdout.split('\n').flatMap((line) => {
      const [pid, ...start] = line.trim().split(/\s+/)
      return start.length > 0 ? [[Number(pid), start.join(' ')] as const] : []
    }),
  )
}

/**
 * The merge window's line as the lead's own `factory land` left it: an entry per call, held from its asking until it gave
 * the window back, naming a pid. The call runs in the lead's worktree, so a waiter is the lead's when `lsof` puts its
 * directory there. An entry counts only while its caller lives, by the lock's own rule: a dead one that nobody behind it
 * removed yet, or whose pid the system has since given to another process (another start time), counts for nobody.
 */
export function hostMergeLine(options: { dir: string; lsofBin: string; psBin: string }): MergeLine {
  return {
    async waiting(worktree): Promise<Result<boolean, PortError>> {
      try {
        const callers = await callersInLine(options.dir)
        if (callers.length === 0) return ok(false)
        const starts = await startTimes(
          options.psBin,
          callers.map((caller) => caller.pid),
        )
        if (!starts) return err(portError('timeout', 'ps did not answer in time'))
        const pids = callers.flatMap(({ pid, start }) => {
          const now = starts.get(pid)
          return now !== undefined && (start === undefined || start === now) ? [pid] : []
        })
        if (pids.length === 0) return ok(false)
        const out = await runProcess(
          [options.lsofBin, '-nP', '-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')],
          TOOL_TIMEOUT_MS,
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
