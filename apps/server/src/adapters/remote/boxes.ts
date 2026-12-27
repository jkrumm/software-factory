/**
 * The end of the warm boxes on a step host (plan `of`; `apps/cli/src/box/host.ts` starts them). One ssh lists them, one
 * removes those that are over: the worktree on the mini is gone, 30 idle minutes passed, or the host's memory line
 * tripped. Over the disk line (`BOX_DISK_PCT`) the others go too, least recently used first and one at a time, until the
 * disk is back under it, and no further once `BOX_DISK_MISSES` ended in a row did not lower it. A box with a run (or being set up) is never touched, and the removal looks again before it
 * removes. `BUSY_FUNCTION` is the retention's (`trim.ts`), which asks it too.
 */
import { BOX_DIR_LABEL, BOX_LABEL, FLUSH_ON_EXIT, STEP_COPY_LABEL, stepGitEnv } from '@software-factory/contract'
import { BOX_DISK_MISSES, BOX_DISK_PCT, BOX_IDLE_MINUTES, BOX_SETTLE_MINUTES } from '../../domains/capacity/remote.ts'
import type { StepHostKind } from '../../kernel/step-hosts.ts'
import { helperEnv, type RunProcess, runHelper } from '../intake/process.ts'
import { BUSY_FUNCTION, shq, viaSh } from './trim.ts'

const TIMEOUT_MS = 120_000
/** How often a host's boxes are looked at. */
const EVERY_MS = 60_000
/** `quiet <dir> <minutes>`: neither a caller nor the end of a run in that long. */
const QUIET_FUNCTION =
  'quiet() { [ -z "$(find "$1".run/used "$1".run/state/runs/*/end.json -mmin -"$2" 2>/dev/null)" ]; }'
/** `used <dir>`: when the last caller came or run ended, epoch seconds (GNU stat, else BSD). */
const USED_FUNCTION =
  'used() { for f in "$1".run/used "$1".run/state/runs/*/end.json; do [ ! -e "$f" ] || stat -c %Y "$f" 2>/dev/null || stat -f %m "$f"; done | sort -n | tail -1; }'
/** Says `disk <percent>` of the disk the boxes are on; a runner-mode host's is its step VM's. */
const diskLine = (kind: StepHostKind): string =>
  `echo "disk $(${kind === 'runner-mode' ? 'colima ssh -p steps -- df -Pk /var/lib/docker 2>/dev/null' : 'df -Pk .'} | awk 'NR==2 { sub("%", "", $5); print $5 }')"`

export interface Box {
  /** the checkout, relative to the remote user's home: `<root>/<project>/box-<hash>` */
  dir: string
  /** the worktree on the mini it was made for; '' when the host has no word of it */
  worktree: string
  /** no container has it: what a restarted docker or a lost host left */
  left: boolean
  busy: boolean
  /** nothing for `BOX_SETTLE_MINUTES`: no caller is between opening it and running in it */
  settled: boolean
  /** nothing for `BOX_IDLE_MINUTES` */
  idle: boolean
  /** when it was last used, epoch seconds; 0: the box has no word of it */
  usedAt: number
}

export interface BoxListing {
  /** production's memory stall (the Mac's pressure level), percent; null: not read */
  memoryPressure: number | null
  /** how full the disk the boxes are on is, percent; null: not read */
  diskPct: number | null
  boxes: Box[]
}

/** The script that says what a host has. A runner-mode host (the MacBook) reads its own memory level and the VM's disk. */
export function listScript(input: { root: string; kind: StepHostKind }): string {
  const runner = input.kind === 'runner-mode'
  return [
    'cd "$HOME" || exit 1',
    BUSY_FUNCTION,
    QUIET_FUNCTION,
    USED_FUNCTION,
    runner
      ? 'if [ "$(sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null)" = 4 ]; then echo "memory 100"; else echo "memory 0"; fi'
      : `echo "memory $(awk '/^some/ { sub("avg10=", "", $2); print $2 }' /sys/fs/cgroup/system.slice/memory.pressure 2>/dev/null)"`,
    diskLine(input.kind),
    'one() {',
    '  b=0; busy "$1" "$2" && b=1',
    `  s=0; quiet "$1" ${BOX_SETTLE_MINUTES} && s=1`,
    `  i=0; quiet "$1" ${BOX_IDLE_MINUTES} && i=1`,
    '  u=$(used "$1")',
    `  echo "box $1 $2 $b $s $i \${u:-0} $(cat "$1.run/worktree" 2>/dev/null)"`,
    '}',
    `have=$(docker ps -a --filter label=${BOX_LABEL} --format '{{.Label "${BOX_DIR_LABEL}"}} {{.State}}') || exit 1`,
    `printf '%s\\n' "$have" | while read -r dir state; do [ -z "$dir" ] || one "$dir" "$state"; done`,
    `for run in ${input.root}/*/box-*.run; do`,
    '  [ -d "$run" ] || continue',
    `  dir=\${run%.run}`,
    `  printf '%s\\n' "$have" | grep -q "^$dir " || one "$dir" none`,
    'done',
  ].join('\n')
}

export function parseBoxes(stdout: string): BoxListing {
  const lines = stdout.split('\n')
  const figure = (key: string): number | null => {
    const value = lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1)
    return value === undefined || value.trim() === '' || Number.isNaN(Number(value)) ? null : Number(value)
  }
  const boxes = lines.flatMap((line) => {
    const match = /^box ([A-Za-z0-9._/~-]+\/box-[0-9a-f]+) (\S+) ([01]) ([01]) ([01]) (\d+) ?(.*)$/.exec(line)
    if (match === null) return []
    const [, dir = '', state, busy, settled, idle, used, worktree = ''] = match
    const flags = { left: state === 'none', busy: busy === '1', settled: settled === '1', idle: idle === '1' }
    return [{ dir, worktree, ...flags, usedAt: Number(used) }]
  })
  return { memoryPressure: figure('memory'), diskPct: figure('disk'), boxes }
}

export type BoxOver = 'its worktree is gone' | 'no container has it' | 'memory pressure' | 'the disk line' | 'idle'

/** Why a box ends now, or null: one with a run never does. */
export function overOf(box: Box, host: { memory: boolean; worktreeExists: (path: string) => boolean }): BoxOver | null {
  if (box.busy) return null
  if (box.worktree !== '' && !host.worktreeExists(box.worktree)) return 'its worktree is gone'
  if (!box.settled) return null
  if (box.left) return 'no container has it'
  if (host.memory) return 'memory pressure'
  return box.idle ? 'idle' : null
}

/** The boxes the disk line may end, in the order it ends them: every settled one without a run, least recently used first. */
const diskQueue = (boxes: readonly Box[]): Box[] =>
  boxes.filter((box) => !box.busy && box.settled).sort((a, b) => a.usedAt - b.usedAt)

/**
 * Removes the boxes: container, checkout, run directory and `node_modules` volume. It looks again first, and says how
 * full the disk is after.
 */
export function endScript(ending: readonly { dir: string; why: BoxOver }[], kind: StepHostKind): string {
  return [
    'cd "$HOME" || exit 1',
    FLUSH_ON_EXIT,
    BUSY_FUNCTION,
    QUIET_FUNCTION,
    'end() {',
    `  dir=$1; name=factory-\${dir##*/}; copy=\${dir#*/}`,
    `  state=none; [ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" != true ] || state=running`,
    '  busy "$dir" "$state" && return 0',
    // a worktree that is gone stays gone; every other reason is off once a caller has come back
    `  [ "$2" = gone ] || quiet "$dir" ${BOX_SETTLE_MINUTES} || return 0`,
    '  sync',
    '  docker rm -f "$name" "$name-install" >/dev/null 2>&1',
    `  for volume in $(docker volume ls -q --filter label=${STEP_COPY_LABEL}="$copy"); do docker volume rm "$volume" >/dev/null 2>&1; done`,
    '  rm -rf "$dir" "$dir.run" "$dir.lock"',
    `  ${stepGitEnv(`"\${dir%/*}.git"`)} git -C "\${dir%/*}.git" worktree prune 2>/dev/null`,
    '  [ -e "$dir" ] || echo "ended $dir"',
    '}',
    ...ending.map(({ dir, why }) => `end ${shq(dir)} ${why === 'its worktree is gone' ? 'gone' : 'idle'}`),
    diskLine(kind),
  ].join('\n')
}

export interface BoxReaper {
  /** one look at the host's boxes; at most one a minute, and never two at once */
  tend(): Promise<void>
}

export function boxReaper(input: {
  /** the host's name, on every line */
  name: string
  target: string
  root: string
  kind: StepHostKind
  /** the docker endpoint on the host, as the probe read it */
  docker: () => string | null | undefined
  /** the memory stall past which the host is under pressure */
  memoryLine: () => Promise<number>
  worktreeExists: (path: string) => boolean
  /** a box ended, which is the design */
  log: (line: string) => void
  /** the host did not do what it was asked */
  warn: (line: string) => void
  run?: RunProcess
  now?: () => Date
}): BoxReaper {
  const run = input.run ?? runHelper
  const now = input.now ?? (() => new Date())
  const ssh = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', input.target]
  const ask = (script: string) => {
    const docker = input.docker()
    const words = docker ? `export DOCKER_HOST=${shq(docker)}\n${script}` : script
    // an offline MacBook is the expected case
    return run([...ssh, viaSh(words)], TIMEOUT_MS, helperEnv(), { expectedFailure: input.kind === 'runner-mode' })
  }
  let asked = 0
  let running = false
  /** over the disk line: the lowest reading since it went over, and the boxes ended for it that did not lower it */
  let over: { low: number; misses: number } | null = null
  const log = (line: string) => input.log(`${input.name}: ${line}`)
  const warn = (line: string) => input.warn(`${input.name}: ${line}`)
  /** Ends the boxes; answers the ones that went and how full the disk is after (null: not read). */
  const end = async (ending: readonly { dir: string; why: BoxOver }[]) => {
    const done = await ask(endScript(ending, input.kind))
    const said = done.stdout.split('\n')
    const gone = ending.filter(({ dir }) => said.includes(`ended ${dir}`))
    for (const { dir, why } of gone) log(`box ${dir} ended: ${why}`)
    if (done.exit !== 0) warn(`ending boxes failed (exit ${done.exit ?? 'timeout'})`)
    return { gone, diskPct: done.exit === 0 ? parseBoxes(done.stdout).diskPct : null }
  }
  const look = async (): Promise<void> => {
    const listed = await ask(listScript(input))
    if (listed.exit !== 0) return
    const found = parseBoxes(listed.stdout)
    const line = BOX_DISK_PCT[input.kind]
    if (found.diskPct !== null && found.diskPct <= line) over = null
    if (found.boxes.length === 0) return
    const memory = found.memoryPressure !== null && found.memoryPressure > (await input.memoryLine())
    const ending = found.boxes.flatMap((box) => {
      const why = overOf(box, { memory, worktreeExists: input.worktreeExists })
      return why === null ? [] : [{ dir: box.dir, why }]
    })
    const first = ending.length === 0 ? { gone: [], diskPct: found.diskPct } : await end(ending)
    const gone = new Set(first.gone.map(({ dir }) => dir))
    await endOverDisk(diskQueue(found.boxes.filter((box) => !gone.has(box.dir))), first.diskPct)
  }
  /** Ends the queue's boxes one at a time while the disk is over its line and ending them still lowers it. */
  const endOverDisk = async (queue: readonly Box[], read: number | null): Promise<void> => {
    const line = BOX_DISK_PCT[input.kind]
    if (read === null) return
    if (read <= line) {
      over = null
      return
    }
    if (over === null || read < over.low) over = { low: read, misses: 0 }
    for (const { dir } of queue) {
      if (over.misses >= BOX_DISK_MISSES) return
      const { gone, diskPct } = await end([{ dir, why: 'the disk line' }])
      if (diskPct === null) return
      if (diskPct <= line) {
        over = null
        return
      }
      if (diskPct < over.low) over = { low: diskPct, misses: 0 }
      // a box whose caller came back stayed: it says nothing about what ending one frees
      else if (gone.length > 0 && ++over.misses === BOX_DISK_MISSES) {
        warn(
          `the disk stays at ${diskPct} percent after ${BOX_DISK_MISSES} boxes ended: none ends for it until it drops`,
        )
      }
    }
  }
  return {
    async tend() {
      if (running || now().getTime() - asked < EVERY_MS) return
      asked = now().getTime()
      running = true
      try {
        await look()
      } finally {
        running = false
      }
    },
  }
}
