import { basename } from 'node:path'
import type { ProcessKiller, ReaperProcesses } from '../../domains/leads/ports.ts'
import type { ReaperProc } from '../../domains/leads/reaper.ts'
import { runProcess } from '../process.ts'
import { readCwds } from './processes.ts'

const LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/
const ARGS_LINE = /^\s*(\d+)\s+(\S.*?)\s*$/

/** A lead's session id as the environment writes it: `lead-<issue>-<attempt>`. */
const LEAD_SESSION = /^lead-\d+-\d+$/
/** A team member's session id: `team-<name>`. It counts as a session only to refuse a lead id beside it. */
const TEAM_SESSION = /^team-[a-z][a-z0-9-]*$/
/** A `FACTORY_SESSION=` word of the environment: its value runs to the next `NAME=` word or the line's end. */
const SESSION_WORD = /(?:^|\s)FACTORY_SESSION=(\S+)(?=\s+[A-Za-z_][A-Za-z0-9_]*=|\s*$)/g

/**
 * The lead session of a process's environment: the one lead id that its `FACTORY_SESSION=` words name, or none. A quote in
 * another variable's value is no word of the environment, so it hides nothing. Two different ids, before or after the real
 * one, say the process is not one lead's; a team member's id among them counts too, so a lead id quoted beside a real team
 * member leaves no session.
 */
function environmentSession(environment: string): string | null {
  const ids = new Set<string>()
  for (const match of environment.matchAll(SESSION_WORD)) {
    const value = match[1] ?? ''
    if (LEAD_SESSION.test(value) || TEAM_SESSION.test(value)) ids.add(value)
  }
  if (ids.size !== 1) return null
  const [only] = ids
  return only !== undefined && LEAD_SESSION.test(only) ? only : null
}

/** `ps` elapsed time, `[[dd-]hh:]mm:ss`, in seconds; null when it is not one. */
export function parseEtime(text: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim())
  if (!match) return null
  const [, days, hours, minutes, seconds] = match
  return Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds)
}

/** `ps -ww -Ao pid=,command=`: per pid the command line without the environment. */
function parseArgsPs(output: string): Map<number, string> {
  const args = new Map<number, string>()
  for (const line of output.split('\n')) {
    const match = ARGS_LINE.exec(line)
    if (match) args.set(Number(match[1]), match[2] ?? '')
  }
  return args
}

/** What `-E` appended to `args`; empty when the line does not start with that text. */
function environmentOf(command: string, args: string | undefined): string {
  if (args === undefined || !command.startsWith(args)) return ''
  const rest = command.slice(args.length)
  return /^\s/.test(rest) ? rest : ''
}

/**
 * The rows of `ps -Eww -Ao pid=,ppid=,etime=,command=` (macOS `-E` appends the environment of the user's own processes to
 * the command), with `argsOutput` the same processes without it: the reaper kills by the session, so it is read only from
 * what follows the arguments, never from an argument that quotes it. Only the pid, parent, age, the executable's basename and the value of `FACTORY_SESSION` are kept, the
 * command line itself is dropped here. A line that does not parse is skipped.
 */
export function parseSessionPs(output: string, argsOutput: string): Omit<ReaperProc, 'cwd'>[] {
  const args = parseArgsPs(argsOutput)
  const rows: Omit<ReaperProc, 'cwd'>[] = []
  for (const line of output.split('\n')) {
    const match = LINE.exec(line)
    const ageS = parseEtime(match?.[3] ?? '')
    if (!match || ageS === null) continue
    const command = match[4] ?? ''
    // the first word: a path with spaces is cut there, which is enough to name the program
    const comm = basename(command.split(/\s+/)[0] ?? '')
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      ageS,
      comm: comm === '' ? '?' : comm,
      session: environmentSession(environmentOf(command, args.get(Number(match[1])))),
    })
  }
  return rows
}

export interface ReaperProcessesOptions {
  psBin: string
  lsofBin: string
  timeoutMs?: number
}

/** The process table with each process's lead session and directory; null when `ps` or `lsof` could not answer. */
export function reaperProcesses(options: ReaperProcessesOptions): ReaperProcesses {
  const timeoutMs = options.timeoutMs ?? 10_000
  return {
    async read() {
      try {
        const ps = (...args: string[]) => runProcess([options.psBin, ...args], timeoutMs, { group: true })
        const [out, args] = await Promise.all([
          ps('-Eww', '-Ao', 'pid=,ppid=,etime=,command='),
          ps('-ww', '-Ao', 'pid=,command='),
        ])
        if (out.timedOut || out.exitCode !== 0 || args.timedOut || args.exitCode !== 0) return null
        const rows = parseSessionPs(out.stdout, args.stdout)
        if (rows.length === 0) return null
        const cwds = await readCwds(options.lsofBin, timeoutMs)
        if (cwds === null) return null
        return rows.map((row) => ({ ...row, cwd: cwds.get(row.pid) ?? null }))
      } catch {
        return null
      }
    },
  }
}

/** Slack for the two readings of a process's age being taken a moment apart. */
const AGE_SLACK_S = 5

/**
 * `process.kill` for a pid the decision named, after one more look at that pid: it must still exist and be at least as old
 * as when it was read (a reused pid is younger). Every failure is "not signalled", never an error.
 */
export function processKiller(options: { psBin: string; timeoutMs?: number }): ProcessKiller {
  return {
    async signal(target, signal) {
      try {
        const out = await runProcess(
          [options.psBin, '-o', 'etime=', '-p', String(target.pid)],
          options.timeoutMs ?? 10_000,
          {
            group: true,
          },
        )
        const ageS = parseEtime(out.stdout)
        if (out.timedOut || ageS === null || ageS + AGE_SLACK_S < target.ageS) return false
        process.kill(target.pid, signal)
        return true
      } catch {
        return false
      }
    },
  }
}
