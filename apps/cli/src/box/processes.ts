import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The processes of one run in a box: ending all of them, and what they cost. */

/** In the environment of every process of a run: how one that left the run's process group is still found. */
export const RUN_MARK = 'FACTORY_BOX_RUN'

const POLL_MS = 50
/** How long a killed process may take to be gone: one stuck in the kernel is not waited for. */
const GONE_MS = 2_000

/** A process of the run outside its group (a database that made a session of its own); `/proc` only, so none is found on macOS. */
function strays(mark: string): number[] {
  let names: string[]
  try {
    names = readdirSync('/proc')
  } catch {
    return []
  }
  return names
    .filter((name) => /^\d+$/.test(name))
    .flatMap((name) => {
      try {
        const marked = readFileSync(`/proc/${name}/environ`, 'utf8').split('\0').includes(`${RUN_MARK}=${mark}`)
        return marked ? [Number(name)] : []
      } catch {
        return []
      }
    })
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
export async function endProcesses(run: { mark: string; group: number; graceMs: number }): Promise<void> {
  const all = (name: 'SIGTERM' | 'SIGKILL'): void => {
    signal(-run.group, name)
    for (const pid of strays(run.mark)) signal(pid, name)
  }
  const goneWithin = async (ms: number): Promise<boolean> => {
    const until = Date.now() + ms
    while (signal(-run.group, 0) || strays(run.mark).length > 0) {
      if (Date.now() >= until) return false
      await Bun.sleep(POLL_MS)
    }
    return true
  }
  if (await goneWithin(0)) return
  all('SIGTERM')
  if (await goneWithin(run.graceMs)) return
  all('SIGKILL')
  await goneWithin(GONE_MS)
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
