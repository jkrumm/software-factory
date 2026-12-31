/**
 * The MacBook as a step host (issue 4024). Its dotfiles `runner-mode status --json` (schema 2, dotfiles docs/macbook.md
 * "Status contract") says whether it serves and how many steps it takes at once; the steps run in its colima `steps` VM. The
 * probe reads that word first, and the VM's own figures only while the host serves.
 */
import { BOX_DIR_LABEL, BOX_LABEL, MACBOOK_MODES, type MacbookMode } from '@software-factory/contract'
import { helperEnv, type RunProcess } from '../intake/process.ts'
import { TRIM_STAMP, viaSh } from './trim.ts'
import type { MacbookControl } from '../../domains/capacity/ports.ts'
import { type MacReading, NATIVE_STEPS, type RemoteOffer } from '../../kernel/step-hosts.ts'

/** The two readings of the kernel's CPU counters a second apart that a probe's `cpuBusyPct` is made of. */
export const CPU_COMMAND = 'head -1 /proc/stat; sleep 1; head -1 /proc/stat'

/**
 * The lines that say what each step container and warm box holds: `cid <container> <slot id>` and `box <container>
 * <worktree>` from docker (run where the docker CLI and the home of the boxes are).
 */
export const holdsLines = (stepLabel: string): readonly string[] => [
  `docker ps --no-trunc --filter label=${stepLabel} --format 'cid {{.ID}} {{.Label "${stepLabel}"}}'`,
  `docker ps --no-trunc --filter label=${BOX_LABEL} --format '{{.ID}} {{.Label "${BOX_DIR_LABEL}"}}' | while read -r cid dir; do echo "box $cid $(cat "$HOME/$dir.run/worktree")"; done`,
]

/**
 * The line that reads each step cgroup's memory and file cache, run where the cgroups are (the steps VM on a MacBook).
 * No single quote: the MacBook's copy runs inside `sh -c '...'`.
 */
export const CGROUP_COMMAND = `for d in /sys/fs/cgroup/factory-steps.slice/* /sys/fs/cgroup/*/factory-steps.slice/*; do [ ! -f "$d/memory.current" ] || echo "mem \${d##*/} $(cat "$d/memory.current") $(grep -E "^(in)?active_file " "$d/memory.stat" | tr "\\n" " ")"; done`

/** What the MacBook runs for the factory's probe: `--probe` records `factoryLastSeen`. */
export const STATUS_COMMAND = '~/.local/bin/runner-mode status --json --probe'

/** The same status for a reader of the screen: it leaves `factoryLastSeen`, the probe's own mark, as it is. */
const READ_COMMAND = '~/.local/bin/runner-mode status --json'

/** `runner-mode on|auto|off`; `off` ends at the next 06:00 by the CLI's own rule. */
const modeCommand = (mode: MacbookMode): string => `~/.local/bin/runner-mode ${mode}`

/** The status as the probe uses it: the contract's keys it reads; a key added later is ignored. */
export interface RunnerStatus {
  /** null: the status names none the factory knows */
  mode: MacbookMode | null
  state: 'serving' | 'blocked' | 'off'
  reasons: readonly string[]
  vm: { running: boolean; cpus: number; memoryGiB: number; docker: string | null }
  offered: number
  why: string | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The docker endpoint goes into a shell line inside single quotes: only the contract's own form is taken. */
const DOCKER_ENDPOINT = /^unix:\/\/[A-Za-z0-9@._/-]{1,280}$/

/**
 * The status from the command's output, or what it was refused for: not the contract's schema 2, or a figure the probe
 * needs is missing. The words name a field and never what it held. The status is one line (`jq -c`) and what ssh says
 * beside it follows: a shared connection that refuses one more session is warned about on stderr, and the call then
 * connects by itself and ends 0.
 */
export function readRunnerStatus(stdout: string): RunnerStatus | string {
  if (stdout.trim() === '') return 'empty answer'
  let json: unknown
  try {
    json = JSON.parse(stdout.split('\n').find((line) => line.startsWith('{')) ?? '')
  } catch {
    return 'not JSON'
  }
  if (!isRecord(json) || json.schema !== 2) return 'refused schema'
  const { state, reasons, vm, slots } = json
  if (state !== 'serving' && state !== 'blocked' && state !== 'off') return 'refused state'
  if (!isRecord(vm)) return 'refused vm'
  if (!isRecord(slots)) return 'refused slots'
  const { cpus, memoryGiB, running, docker } = vm
  const { offered, why } = slots
  if (typeof cpus !== 'number' || !(cpus > 0)) return 'refused vm.cpus'
  if (typeof memoryGiB !== 'number' || !(memoryGiB > 0)) return 'refused vm.memoryGiB'
  if (typeof offered !== 'number' || !Number.isInteger(offered) || offered < 0) return 'refused slots.offered'
  return {
    mode: MACBOOK_MODES.find((m) => m === json.mode) ?? null,
    state,
    reasons: Array.isArray(reasons) ? reasons.filter((r): r is string => typeof r === 'string') : [],
    vm: {
      running: running === true,
      cpus,
      memoryGiB,
      docker: typeof docker === 'string' && DOCKER_ENDPOINT.test(docker) ? docker : null,
    },
    offered,
    why: typeof why === 'string' ? why : null,
  }
}

/** `readRunnerStatus` for a caller that asks only whether there is a status. */
export function parseRunnerStatus(stdout: string): RunnerStatus | null {
  const read = readRunnerStatus(stdout)
  return typeof read === 'string' ? null : read
}

/**
 * What the host offers by its status: it serves while its state says so, with the VM running and its socket named, and
 * takes no more steps than `slots.offered`. Anything else is a host that serves nothing, with the status's own words.
 */
export function offerOf(status: RunnerStatus): RemoteOffer {
  if (status.state !== 'serving')
    return {
      serving: false,
      offered: 0,
      why: `${status.state}${status.reasons.length > 0 ? ` (${status.reasons.join(', ')})` : ''}`,
      reasons: status.reasons,
    }
  if (!status.vm.running || status.vm.docker === null)
    return { serving: false, offered: 0, why: 'the steps VM is not running', reasons: [...status.reasons, 'vm-down'] }
  return {
    serving: true,
    offered: status.offered,
    // `in-use`: somebody is at its keyboard
    native: NATIVE_STEPS[status.why === 'idle' ? 'idle' : 'in-use'],
    why: `offers ${status.offered}${status.why ? `, ${status.why}` : ''}`,
    reasons: status.reasons.length === 0 && status.offered === 0 && status.why ? [status.why] : status.reasons,
  }
}

/**
 * The Mac's own cores and load, and its busy share between two of its samples a second apart (`top`'s first says nothing).
 * No sudo, and no `2>/dev/null`: a command that fails leaves its line without the figure, which reads as not read.
 */
const MAC_LINES = [
  'echo "mac $(sysctl -n hw.ncpu) $(sysctl -n vm.loadavg)"',
  'echo "mac-cpu $(top -l 2 -n 0 -s 1 | grep "^CPU usage" | tail -1)"',
  // the Mac's own data volume, in KiB blocks: the steps VM's disk file and the step folder lie on it
  'echo "mac-disk $(df -Pk /System/Volumes/Data | tail -1)"',
]

/** The Mac's figures from those lines; null when one is missing. */
export function parseMacReading(stdout: string): MacReading | null {
  const figure = (pattern: RegExp): number => Number(pattern.exec(stdout)?.[1])
  const cores = figure(/^mac (\d+) \{/m)
  const load1 = figure(/^mac \d+ \{ (\d+(?:\.\d+)?) /m)
  const idlePct = figure(/^mac-cpu CPU usage: .* (\d+(?:\.\d+)?)% idle/m)
  if (!(cores > 0) || !Number.isFinite(load1) || !Number.isFinite(idlePct)) return null
  return { cores, load1, cpuBusyPct: Math.round((100 - idlePct) * 10) / 10 }
}

/** The free bytes of the Mac's data volume from its `mac-disk` line; null when it was not read. */
export function parseMacDisk(stdout: string): number | null {
  const free = /^mac-disk \S+ +\d+ +\d+ +(\d+) /m.exec(stdout)?.[1]
  return free === undefined ? null : Number(free) * 1024
}

/** When the last whole trim of the host ran, from the `trimmed` line; 'never': no stamp there; undefined: not read. */
export function parseTrimmed(stdout: string): number | 'never' | undefined {
  const said = /^trimmed (\d+|never)$/m.exec(stdout)?.[1]
  return said === undefined ? undefined : said === 'never' ? said : Number(said) * 1000
}

/**
 * The readings of a serving MacBook, in the lines `parseProbe` reads (POSIX sh: the login shell is zsh). The VM's own cores, load
 * and memory come through `colima ssh`; there is no production inside the VM, so the pressure line is the Mac's: its kernel's
 * memory pressure level, 100 % at critical (4) and 0 % below it, which trips the placement's pressure check. A busy laptop sits
 * at warning (2) all day, so warning alone would keep every step away. The disk is the VM's docker disk. What runs on macOS
 * beside the VM shows in none of that: the Mac's own cores, load and busy share are lines of their own (`MAC_LINES`).
 */
export function runnerScript(input: { docker: string; root: string; stepLabel: string; startedLabel: string }): string {
  return [
    'cd "$HOME" || exit 1',
    `export DOCKER_HOST='${input.docker}'`,
    `colima ssh -p steps -- sh -c 'nproc; cat /proc/loadavg; grep -E "^(MemTotal|MemAvailable|SwapTotal|SwapFree):" /proc/meminfo; ${CPU_COMMAND}; ${CGROUP_COMMAND}' 2>/dev/null || exit 1`,
    // docker's own disk inside the VM: images, module volumes and build cache fill it, never the Mac's volume
    `colima ssh -p steps -- df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2 { printf "%d %d\\n", $2 * 1024, ($2 - $4) * 1024 }'`,
    'if [ "$(sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null)" = 4 ]; then p=100.00; else p=0.00; fi',
    'echo "psi-memory some avg10=$p"',
    'echo "psi-io some avg10=0.00"',
    ...MAC_LINES,
    // the stamp a whole trim leaves (`trim.ts`), so a restart of the server forgets no trim that was put off
    `if [ -e ${input.root}/${TRIM_STAMP} ]; then echo "trimmed $(stat -f %m ${input.root}/${TRIM_STAMP})"; else echo "trimmed never"; fi`,
    `echo "copies $(ls -d ${input.root}/*/[0-9]* 2>/dev/null | tr '\\n' ' ')"`,
    `docker ps --filter label=${input.stepLabel} --format 'step {{.Label "${input.stepLabel}"}} {{.Label "${input.startedLabel}"}}' || exit 1`,
    ...holdsLines(input.stepLabel),
  ].join('\n')
}

const CONTROL_TIMEOUT_MS = 10_000

/** The mode of the MacBook over the probe's ssh: a command that hangs is stopped and reads as no answer. */
export function sshMacbookControl(input: { target: string; run: RunProcess }): MacbookControl {
  const ssh = (command: string) =>
    input.run(
      ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', input.target, viaSh(command)],
      CONTROL_TIMEOUT_MS,
      helperEnv(),
      { expectedFailure: true },
    )
  return {
    async read() {
      const said = await ssh(READ_COMMAND)
      const status = said.exit === 0 ? parseRunnerStatus(said.stdout) : null
      if (status === null) return null
      // the screen shows what placement would take: a serving status with its VM down offers nothing
      const offer = offerOf(status)
      return {
        mode: status.mode,
        state: status.state === 'serving' && !offer.serving ? 'blocked' : status.state,
        offered: offer.offered,
        reasons: offer.reasons ?? [],
      }
    },
    async set(mode) {
      return (await ssh(modeCommand(mode))).exit === 0
    },
  }
}
