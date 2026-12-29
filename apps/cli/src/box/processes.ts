import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The processes of one run in a box: ending all of them, and what they cost. */

/** In the environment of every process of a run: how one that left the run's process group is still found. */
export const RUN_MARK = 'FACTORY_BOX_RUN'

const POLL_MS = 50
/** How long a killed process may take to be gone: one stuck in the kernel is not waited for. */
const GONE_MS = 2_000
/** How long a live process's environment may read empty before it is taken as having none: an `execve` is over in that time. */
const EXEC_MS = 500

/** Alive with memory of its own, so not a zombie or a kernel thread: an empty environment of such a process may be an `execve`'s. */
function hasMemory(stat: string): boolean {
  // `pid (name) state ...`: the name may hold spaces and brackets; vsize is field 23
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  return fields[0] !== 'Z' && Number(fields[20]) > 0
}

/**
 * The processes of the run outside its group (a database that made a session of its own), and those that cannot be told
 * yet: Linux reads `environ` empty while a process is inside `execve`. `/proc` only, so none is found on macOS.
 */
function scan(proc: string, mark: string): { marked: number[]; unread: number[] } {
  const found: { marked: number[]; unread: number[] } = { marked: [], unread: [] }
  let names: string[]
  try {
    names = readdirSync(proc)
  } catch {
    return found
  }
  for (const name of names.filter((entry) => /^\d+$/.test(entry))) {
    try {
      const environ = readFileSync(join(proc, name, 'environ'), 'utf8')
      if (environ.split('\0').includes(`${RUN_MARK}=${mark}`)) found.marked.push(Number(name))
      else if (environ === '' && hasMemory(readFileSync(join(proc, name, 'stat'), 'utf8')))
        found.unread.push(Number(name))
    } catch {
      // gone since the listing, or another user's
    }
  }
  return found
}

function signal(pid: number, name: 'SIGTERM' | 'SIGKILL' | 0): boolean {
  try {
    process.kill(pid, name)
    return true
  } catch {
    return false
  }
}

/** Ends the run's group and its strays: TERM, KILL after `graceMs`. Resolves once none is left. */
export async function endProcesses(run: {
  mark: string
  group: number
  graceMs: number
  proc?: string
}): Promise<void> {
  /** when each process was first seen with an empty environment */
  const unreadSince = new Map<number, number>()
  /** One look: the run's strays, and whether nothing of it can still be there. */
  const look = (): { strays: number[]; gone: boolean } => {
    const { marked, unread } = scan(run.proc ?? '/proc', run.mark)
    const now = Date.now()
    let mayBeInExec = false
    for (const pid of unread) {
      const since = unreadSince.get(pid) ?? now
      unreadSince.set(pid, since)
      if (now - since < EXEC_MS) mayBeInExec = true
    }
    return { strays: marked, gone: !signal(-run.group, 0) && marked.length === 0 && !mayBeInExec }
  }
  /** Sends `name` to the group, and to each stray as it is first seen; true once nothing is left. */
  const endedWithin = async (name: 'SIGTERM' | 'SIGKILL', ms: number): Promise<boolean> => {
    signal(-run.group, name)
    const sent = new Set<number>()
    const until = Date.now() + ms
    for (;;) {
      const { strays, gone } = look()
      if (gone) return true
      for (const pid of strays.filter((stray) => !sent.has(stray))) {
        sent.add(pid)
        signal(pid, name)
      }
      if (Date.now() >= until) return false
      await Bun.sleep(POLL_MS)
    }
  }
  if (look().gone) return
  if (await endedWithin('SIGTERM', run.graceMs)) return
  await endedWithin('SIGKILL', GONE_MS)
}

export interface Cost {
  cpuSeconds: number | null
  peakRssMib: number | null
  /** the memory ceiling killed a process */
  outOfMemory: boolean
}

const SAMPLE_MS = 1_000

/** One figure of a cgroup file of `name value` lines; null where there is none. */
function figure(cgroup: string, file: string, name: string): number | null {
  try {
    const line = readFileSync(join(cgroup, file), 'utf8')
      .split('\n')
      .find((text) => text.startsWith(`${name} `))
    return line === undefined ? null : Number(line.slice(name.length + 1))
  } catch {
    return null
  }
}

/**
 * What runs between now and `stop` cost, by the container's cgroup: its CPU time, and the peak of its anonymous memory
 * (the RSS the mini measures, not the page cache). Null outside a container: only the host's root cgroup has no `oom_kill`.
 */
export function costMeter(cgroup: string): { stop(): Cost | null } {
  const kills = figure(cgroup, 'memory.events', 'oom_kill')
  if (kills === null) return { stop: () => null }
  const cpu = figure(cgroup, 'cpu.stat', 'usage_usec')
  let peak: number | null = null
  const sample = (): void => {
    const now = figure(cgroup, 'memory.stat', 'anon')
    if (now !== null) peak = Math.max(peak ?? 0, now)
  }
  sample()
  const timer = setInterval(sample, SAMPLE_MS)
  return {
    stop: () => {
      clearInterval(timer)
      sample()
      const spent = figure(cgroup, 'cpu.stat', 'usage_usec')
      return {
        cpuSeconds: cpu === null || spent === null ? null : Math.max(0, spent - cpu) / 1e6,
        peakRssMib: peak === null ? null : Math.round(peak / 1024 / 1024),
        outOfMemory: (figure(cgroup, 'memory.events', 'oom_kill') ?? 0) > kills,
      }
    },
  }
}
