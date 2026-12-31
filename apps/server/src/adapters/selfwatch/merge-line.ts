import { readdirSync, readlinkSync } from 'node:fs'
import { lstat, readdir, readFile, readlink, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  CI_WAITS_SUFFIX,
  entryAskedAt,
  MERGE_LOCK_SUFFIX,
  MERGE_QUEUE_SUFFIX,
  QUEUE_ENTRY,
} from '@software-factory/contract'
import type {
  MergeLine,
  MergeLines,
  MergeStanding,
  MergeStandings,
  MergeWindowHolder,
  MergeWindowProjects,
} from '../../domains/improve/ports.ts'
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
  /** the project of the window it holds or stands in line for */
  project?: string
  /** when it asked (its entry's name) or took the window (its lock's time) */
  at?: Date
}

async function entriesOf(path: string): Promise<string[]> {
  try {
    return await readdir(path)
  } catch (error) {
    if (missing(error)) return []
    throw error
  }
}

/** The suffix of a project's deploy lock (`apps/cli/src/deploy-lock.ts`); the merge window's ends in it too. */
const DEPLOY_LOCK_SUFFIX = '.lock'

/** The callers that hold a project's window under `dir`, or its deploy lock: what each such symlink names. */
async function callersHolding(dir: string, suffix = MERGE_LOCK_SUFFIX): Promise<Caller[]> {
  const locks = (await entriesOf(dir)).filter(
    (name) => name.endsWith(suffix) && (suffix === MERGE_LOCK_SUFFIX || !name.endsWith(MERGE_LOCK_SUFFIX)),
  )
  const callers = await Promise.all(
    locks.map(async (name): Promise<Caller[]> => {
      try {
        const [, pid, start] = /^([0-9]+)(?:@(.+))?$/.exec(await readlink(join(dir, name))) ?? []
        if (!pid) return []
        const at = (await lstat(join(dir, name))).mtime
        return [{ pid: Number(pid), start, project: name.slice(0, -suffix.length), at }]
      } catch (error) {
        // released since the directory was listed
        if (missing(error)) return []
        throw error
      }
    }),
  )
  return callers.flat()
}

/** Every lock under `dir` with the caller it names; empty where there is none. */
function lockMarksOf(dir: string): string {
  // what could not be read is its own mark, never the mark of no lock
  const unread = (error: unknown) => (missing(error) ? '' : `unreadable ${(error as NodeJS.ErrnoException).code}`)
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(DEPLOY_LOCK_SUFFIX))
      .sort()
      .map((name) => {
        try {
          return `${name}=${readlinkSync(join(dir, name))}`
        } catch (error) {
          return unread(error)
        }
      })
      .join()
  } catch (error) {
    return unread(error)
  }
}

/**
 * The callers with an entry in any project's line under `dir`, or with `suffix` its CI waits, which are written alike;
 * a directory that is not there holds none.
 */
async function callersInLine(dir: string, suffix = MERGE_QUEUE_SUFFIX): Promise<Caller[]> {
  const lines = (await entriesOf(dir)).filter((name) => name.endsWith(suffix))
  const callerOf = async (path: string, name: string): Promise<Caller[]> => {
    const [, asked, pidText] = QUEUE_ENTRY.exec(name) ?? []
    const pid = Number(pidText)
    if (!(pid > 0)) return []
    try {
      const text = await readFile(path, 'utf8')
      const project = basename(dirname(path)).slice(0, -suffix.length)
      return [{ pid, start: /^[0-9]+@(.+)$/.exec(text)?.[1], project, at: new Date(entryAskedAt(asked ?? '')) }]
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
 * the window back, naming a pid, and the lock naming the one call that holds the window. The call runs in the lead's
 * worktree, so it is the lead's when `lsof` puts its directory there. An entry or lock counts only while its caller lives,
 * by the lock's own rule: a dead one that nobody behind it removed yet, or whose pid the system has since given to another
 * process (another start time), counts for nobody.
 */
export function hostMergeLine(options: { dir: string; lsofBin: string; psBin: string }): MergeLine &
  MergeLines &
  MergeWindowHolder &
  MergeWindowProjects &
  MergeStanding &
  MergeStandings & {
    /** whether a live caller holds the project's deploy lock (`factory deploy-lock`), for the Watch */
    deploying(project: string): Promise<Result<boolean, PortError>>
  } {
  /** The callers that still live: the pid runs, and it is the process that wrote the entry. */
  async function alive<C extends Caller>(callers: readonly C[]): Promise<Result<C[], PortError>> {
    if (callers.length === 0) return ok([])
    const starts = await startTimes(
      options.psBin,
      callers.map((caller) => caller.pid),
    )
    if (!starts) return err(portError('timeout', 'ps did not answer in time'))
    return ok(
      callers.filter(({ pid, start }) => {
        const now = starts.get(pid)
        return now !== undefined && (start === undefined || start === now)
      }),
    )
  }

  /** The callers that still live and run in or below one of `worktrees`. */
  async function livingIn<C extends Caller>(
    read: (dir: string) => Promise<C[]>,
    worktrees: readonly string[],
  ): Promise<Result<(C & { worktree: string })[], PortError>> {
    try {
      const living = await alive(await read(options.dir))
      if (!living.ok) return living
      const pids = living.value.map((caller) => caller.pid)
      if (pids.length === 0) return ok([])
      const out = await runProcess(
        [options.lsofBin, '-nP', '-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')],
        TOOL_TIMEOUT_MS,
        { group: true },
      )
      // lsof exits 1 when one of the pids is gone, and still lists the rest
      if (out.timedOut) return err(portError('timeout', 'lsof did not answer in time'))
      // lsof prints resolved paths
      const roots = await Promise.all(worktrees.map((path) => realpath(path).catch(() => path)))
      const cwds = parseLsofCwd(out.stdout)
      return ok(
        living.value.flatMap((caller) => {
          const cwd = cwds.get(caller.pid)
          const found = roots.findIndex((root) => cwd !== undefined && (cwd === root || cwd.startsWith(`${root}/`)))
          const worktree = worktrees[found]
          return worktree === undefined ? [] : [{ ...caller, worktree }]
        }),
      )
    } catch (error) {
      return err(portError('unreadable', `the merge line could not be read: ${String(error)}`))
    }
  }
  const anyIn = async (read: (dir: string) => Promise<Caller[]>, worktrees: readonly string[]) => {
    const found = await livingIn(read, worktrees)
    return found.ok ? ok(found.value.length > 0) : found
  }
  const earliest = (callers: readonly Caller[]): Date | null =>
    callers.flatMap((caller) => caller.at ?? []).sort((a, b) => a.getTime() - b.getTime())[0] ?? null
  return {
    lockMarks: () => lockMarksOf(options.dir),
    waiting: (worktree) => anyIn(callersInLine, [worktree]),
    holding: (worktrees) => anyIn(callersHolding, worktrees),
    standing: async (worktree) => {
      const [line, lock] = await Promise.all([
        livingIn(callersInLine, [worktree]),
        livingIn(callersHolding, [worktree]),
      ])
      if (!line.ok) return line
      if (!lock.ok) return lock
      return ok({ askedAt: earliest(line.value), heldSince: earliest(lock.value) })
    },
    standings: async (worktrees) => {
      const asked = async (dir: string) => {
        const [line, held, deploys, ci] = await Promise.all([
          callersInLine(dir),
          callersHolding(dir),
          callersHolding(dir, DEPLOY_LOCK_SUFFIX),
          callersInLine(dir, CI_WAITS_SUFFIX),
        ])
        return [
          ...line.map((caller) => ({ ...caller, as: 'askedAt' as const })),
          ...held.map((caller) => ({ ...caller, as: 'heldSince' as const })),
          ...deploys.map((caller) => ({ ...caller, as: 'deployingSince' as const })),
          ...ci.map((caller) => ({ ...caller, as: 'ciSince' as const })),
        ]
      }
      const found = await livingIn(asked, worktrees)
      if (!found.ok) return found
      return ok(
        new Map(
          worktrees.map((worktree) => {
            const mine = found.value.filter((caller) => caller.worktree === worktree)
            const since = (as: (typeof mine)[number]['as']) => earliest(mine.filter((caller) => caller.as === as))
            const standing = {
              askedAt: since('askedAt'),
              heldSince: since('heldSince'),
              deployingSince: since('deployingSince'),
              ciSince: since('ciSince'),
            }
            return [worktree, standing]
          }),
        ),
      )
    },
    lines: async () => {
      try {
        const [line, held] = await Promise.all([callersInLine(options.dir), callersHolding(options.dir)])
        const living = await alive([
          ...line.map((caller) => ({ ...caller, holds: false })),
          ...held.map((caller) => ({ ...caller, holds: true })),
        ])
        if (!living.ok) return living
        const projects = [...new Set(living.value.flatMap((caller) => caller.project ?? []))].sort()
        return ok(
          projects.map((project) => {
            const own = living.value.filter((caller) => caller.project === project)
            const holder = own.find((caller) => caller.holds)
            // the holder keeps its entry until it gives the window back: it does not stand in line
            const waiting = own.filter((caller) => !caller.holds && caller.pid !== holder?.pid)
            // the holder's entry in the line is its ask: its wait counts until the window is given back
            const askedAt = own.find((caller) => !caller.holds && caller.pid === holder?.pid)?.at
            return {
              project,
              holder: holder?.at ? { pid: holder.pid, since: holder.at, askedAt: askedAt ?? null } : null,
              inLine: waiting.length,
              oldestAt: earliest(waiting),
            }
          }),
        )
      } catch (error) {
        return err(portError('unreadable', `the merge lines could not be read: ${String(error)}`))
      }
    },
    deploying: async (project) => {
      try {
        const held = await callersHolding(options.dir, DEPLOY_LOCK_SUFFIX)
        const living = await alive(held.filter((caller) => caller.project === project))
        return living.ok ? ok(living.value.length > 0) : living
      } catch (error) {
        return err(portError('unreadable', `the deploy locks could not be read: ${String(error)}`))
      }
    },
    heldProjects: async () => {
      try {
        const living = await alive(await callersHolding(options.dir))
        if (!living.ok) return living
        return ok(new Set(living.value.flatMap((caller) => (caller.project === undefined ? [] : [caller.project]))))
      } catch (error) {
        return err(portError('unreadable', `the merge windows could not be read: ${String(error)}`))
      }
    },
  }
}

/**
 * `lines` kept for `keepMs`: a read of them starts a `ps`, and the admission looks and the reads of the queue come seconds
 * apart. A failed read is not kept.
 */
export function keptLines(source: MergeLines, clock: { now(): Date }, keepMs: number): MergeLines {
  let kept: { at: number; lines: ReturnType<MergeLines['lines']> } | null = null
  return {
    lines: async () => {
      const at = clock.now().getTime()
      if (kept && at - kept.at < keepMs) return kept.lines
      const lines = source.lines()
      kept = { at, lines }
      const read = await lines
      if (!read.ok) kept = null
      return read
    },
  }
}
