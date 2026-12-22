import { dlopen, FFIType, ptr } from 'bun:ffi'
import { cpus } from 'node:os'

/** The kernel's CPU counters a child process is not needed for. */
export interface CpuCounters {
  /** the CPU all cores have been busy since the boot (user, nice, system, interrupt), ms; null when unread */
  busyMs(): number | null
  /** per pid the CPU of its ended and reaped children since it started, ms; a process that cannot be read is absent */
  childCpuMs(pids: Iterable<number>): Map<number, number>
}

const RUSAGE_INFO_V4 = 4
/** `struct rusage_info_v4` in 64-bit words (`<sys/resource.h>`): the two ended-children times */
const CHILD_USER = 12
const CHILD_SYSTEM = 13
const WORDS = 40

function busyMs(): number | null {
  const cores = cpus()
  if (cores.length === 0) return null
  return cores.reduce((sum, { times }) => sum + times.user + times.nice + times.sys + times.irq, 0)
}

/** `proc_pid_rusage` over FFI, a system call per process; absent off macOS. Its times are mach ticks. */
function childReader(): CpuCounters['childCpuMs'] {
  if (process.platform !== 'darwin') return () => new Map()
  const lib = dlopen('/usr/lib/libSystem.B.dylib', {
    proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    mach_timebase_info: { args: [FFIType.ptr], returns: FFIType.i32 },
  })
  const timebase = new Uint32Array(2)
  lib.symbols.mach_timebase_info(ptr(timebase))
  const msPerTick = (timebase[0] ?? 1) / (timebase[1] ?? 1) / 1e6
  const buffer = new BigUint64Array(WORDS)
  return (pids) => {
    const found = new Map<number, number>()
    for (const pid of pids) {
      if (lib.symbols.proc_pid_rusage(pid, RUSAGE_INFO_V4, ptr(buffer)) !== 0) continue
      const ticks = Number(buffer[CHILD_USER]) + Number(buffer[CHILD_SYSTEM])
      found.set(pid, Math.round(ticks * msPerTick))
    }
    return found
  }
}

export function cpuCounters(): CpuCounters {
  return { busyMs, childCpuMs: childReader() }
}
