import { dlopen, FFIType, ptr } from 'bun:ffi'

/**
 * The memory a process holds as macOS counts it (`phys_footprint`): its dirty pages, compressed and swapped ones included.
 * A runaway whose pages the host compressed or swapped keeps a small resident size, so `ps rss` does not see it.
 */
export type FootprintReader = (pid: number) => number | null

/** `proc_pid_rusage`'s `RUSAGE_INFO_V0` (`sys/resource.h`): a 16-byte uuid, then 64-bit figures; `ri_phys_footprint` is the eighth. */
const RUSAGE_INFO_V0 = 0
const FOOTPRINT_OFFSET = 72
/** Room for the 96 bytes of version 0, with a margin. */
const INFO_BYTES = 256

/** Reads one process's footprint in bytes, null for one that is gone; null as a whole where the host has no such reading. */
export function footprintReader(): FootprintReader | null {
  if (process.platform !== 'darwin') return null
  try {
    const { symbols } = dlopen('/usr/lib/libproc.dylib', {
      proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    })
    const info = new Uint8Array(INFO_BYTES)
    const view = new DataView(info.buffer)
    return (pid) =>
      symbols.proc_pid_rusage(pid, RUSAGE_INFO_V0, ptr(info)) === 0
        ? Number(view.getBigUint64(FOOTPRINT_OFFSET, true))
        : null
  } catch {
    return null
  }
}

/** The summed footprint of these processes in MiB; one that cannot be read counts nothing. */
export function footprintMibOf(pids: readonly number[], read: FootprintReader): number {
  return Math.round(pids.reduce((sum, pid) => sum + (read(pid) ?? 0), 0) / (1024 * 1024))
}
