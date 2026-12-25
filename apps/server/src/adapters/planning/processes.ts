import type { ProcInfo } from '../../domains/capacity/leadcost.ts'
import { runProcess } from '../process.ts'
import type { TextRunner } from './process.ts'
import type { PsRow } from './ps.ts'

const SESSION_AT = /(?:^|\s)FACTORY_SESSION=/g
// in the environment the value is followed by the next `NAME=value` word or the line's end
const SESSION_VALUE = /^(lead-\d+-\d+)(?=\s+[A-Za-z_][A-Za-z0-9_]*=|\s*$)/

/** The lead session of a `ps -E` text: the last `FACTORY_SESSION=`, as the environment follows the arguments. */
export function sessionOf(text: string): string | null {
  const last = [...text.matchAll(SESSION_AT)].at(-1)
  return last ? (SESSION_VALUE.exec(text.slice(last.index + last[0].length))?.[1] ?? null) : null
}

/** The working directories of `lsof -nP -a -d cwd -Fpn`: a `p<pid>` line, then the `n<path>` of that process. */
export function parseLsofCwd(output: string): Map<number, string> {
  const cwds = new Map<number, string>()
  let pid: number | null = null
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      const n = Number(line.slice(1))
      pid = Number.isInteger(n) && n > 0 ? n : null
    } else if (line.startsWith('n') && pid !== null && line.length > 1) {
      cwds.set(pid, line.slice(1))
    }
  }
  return cwds
}

/** The process table joined with each process's directory and, when `top` could be read, its physical footprint (null for a process top did not list). */
export const joinProcesses = (
  rows: readonly PsRow[],
  cwds: ReadonlyMap<number, string>,
  footprints: ReadonlyMap<number, number> | null = null,
): ProcInfo[] =>
  rows.map((row) => ({
    pid: row.pid,
    ppid: row.ppid,
    rssKib: row.rssKib,
    footprintKib: footprints?.get(row.pid) ?? null,
    cwd: cwds.get(row.pid) ?? null,
  }))

/** The working directory of every process `lsof` can see; null when it timed out or failed outright. */
export async function readCwds(lsofBin: string, timeoutMs: number): Promise<Map<number, string> | null> {
  try {
    const out = await runProcess([lsofBin, '-nP', '-a', '-d', 'cwd', '-Fpn'], timeoutMs, { group: true })
    // lsof exits 1 when it could not look at some process but still lists the rest
    if (out.timedOut || (out.exitCode !== 0 && out.stdout.trim() === '')) return null
    return parseLsofCwd(out.stdout)
  } catch {
    return null
  }
}

/**
 * `readCwds` through a metered runner, shared while it runs: the lead costs and the class snapshot of one host pass both
 * ask at the pass's start and read one `lsof`; a later call (the next pass) reads afresh.
 */
export function sharedCwds(options: {
  runner: TextRunner
  lsofBin: string
  timeoutMs?: number
}): () => Promise<Map<number, string> | null> {
  let running: Promise<Map<number, string> | null> | null = null
  return () => {
    if (running) return running
    const cwds = options.runner
      .run([options.lsofBin, '-nP', '-a', '-d', 'cwd', '-Fpn'], {
        timeoutMs: options.timeoutMs ?? 10_000,
        partial: true,
      })
      .then((text) => (text === null ? null : parseLsofCwd(text)))
      .finally(() => {
        running = null
      })
    running = cwds
    return cwds
  }
}

export interface ProcessTableOptions {
  /** the rows of the host's one `ps` (cached by `hostWatch`: no second `ps` per tick) */
  rows: () => Promise<PsRow[] | null>
  /** the physical footprint of every process in KiB; null (or not given) leaves every footprint unknown */
  footprints?: () => Promise<ReadonlyMap<number, number> | null>
  lsofBin: string
  /** the directories, when another reader shares them (`sharedCwds`); else one `lsof` of its own */
  cwds?: () => Promise<Map<number, string> | null>
  timeoutMs?: number
}

export interface ProcessTable {
  /** null when `ps` or `lsof` could not answer; never an error */
  read(): Promise<ProcInfo[] | null>
}

export function processTable(options: ProcessTableOptions): ProcessTable {
  const timeoutMs = options.timeoutMs ?? 10_000

  return {
    async read() {
      // all three asked at once: a shared reader started by another caller of the same pass is joined, not repeated
      const [rows, cwds, footprints] = await Promise.all([
        options.rows(),
        options.cwds ? options.cwds() : readCwds(options.lsofBin, timeoutMs),
        options.footprints ? options.footprints().catch(() => null) : null,
      ])
      if (rows === null) return null
      return cwds === null ? null : joinProcesses(rows, cwds, footprints)
    },
  }
}
