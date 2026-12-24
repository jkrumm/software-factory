/**
 * The end of the warm boxes on a step host (plan `of`; `apps/cli/src/box/host.ts` starts them). One ssh lists them, one
 * removes those that are over: the worktree on the mini is gone, 30 idle minutes passed, or the host's memory or disk
 * line tripped, which ends idle boxes first and nothing else. A box with a run (or being set up) is never touched, and
 * the removal looks again before it removes. `BUSY_FUNCTION` is the retention's (`trim.ts`), which asks it too.
 */
import { BOX_DIR_LABEL, BOX_LABEL, FLUSH_ON_EXIT, STEP_COPY_LABEL } from '@software-factory/contract'
import { BOX_IDLE_MINUTES, BOX_SETTLE_MINUTES, DISK_TRIM_PCT } from '../../domains/capacity/remote.ts'
import type { StepHostKind } from '../../kernel/step-hosts.ts'
import { helperEnv, type RunProcess, runHelper } from '../intake/process.ts'
import { BUSY_FUNCTION, shq } from './trim.ts'

const TIMEOUT_MS = 120_000
/** How often a host's boxes are looked at. */
const EVERY_MS = 60_000
/** `quiet <dir> <minutes>`: neither a caller nor the end of a run in that long. */
const QUIET_FUNCTION =
  'quiet() { [ -z "$(find "$1".run/used "$1".run/state/runs/*/end.json -mmin -"$2" 2>/dev/null)" ]; }'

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
    runner
      ? 'if [ "$(sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null)" = 4 ]; then echo "memory 100"; else echo "memory 0"; fi'
      : `echo "memory $(awk '/^some/ { sub("avg10=", "", $2); print $2 }' /sys/fs/cgroup/system.slice/memory.pressure 2>/dev/null)"`,
    `echo "disk $(${runner ? 'colima ssh -p steps -- df -Pk /var/lib/docker 2>/dev/null' : 'df -Pk .'} | awk 'NR==2 { sub("%", "", $5); print $5 }')"`,
    'one() {',
    '  b=0; busy "$1" "$2" && b=1',
    `  s=0; quiet "$1" ${BOX_SETTLE_MINUTES} && s=1`,
    `  i=0; quiet "$1" ${BOX_IDLE_MINUTES} && i=1`,
    '  echo "box $1 $2 $b $s $i $(cat "$1.run/worktree" 2>/dev/null)"',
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
    const match = /^box ([A-Za-z0-9._/~-]+\/box-[0-9a-f]+) (\S+) ([01]) ([01]) ([01]) ?(.*)$/.exec(line)
    if (match === null) return []
    const [, dir = '', state, busy, settled, idle, worktree = ''] = match
    return [{ dir, worktree, left: state === 'none', busy: busy === '1', settled: settled === '1', idle: idle === '1' }]
  })
  return { memoryPressure: figure('memory'), diskPct: figure('disk'), boxes }
}

export type BoxOver = 'its worktree is gone' | 'no container has it' | 'memory pressure' | 'the disk line' | 'idle'

/** Why a box ends now, or null: one with a run never does. */
export function overOf(
  box: Box,
  host: { memory: boolean; disk: boolean; worktreeExists: (path: string) => boolean },
): BoxOver | null {
  if (box.busy) return null
  if (box.worktree !== '' && !host.worktreeExists(box.worktree)) return 'its worktree is gone'
  if (!box.settled) return null
  if (box.left) return 'no container has it'
  if (host.memory) return 'memory pressure'
  if (host.disk) return 'the disk line'
  return box.idle ? 'idle' : null
}

/** Removes the boxes: container, checkout, run directory and `node_modules` volume. It looks again first. */
export function endScript(ending: readonly { dir: string; why: BoxOver }[]): string {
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
    `  git -C "\${dir%/*}.git" worktree prune 2>/dev/null`,
    '  [ -e "$dir" ] || echo "ended $dir"',
    '}',
    ...ending.map(({ dir, why }) => `end ${shq(dir)} ${why === 'its worktree is gone' ? 'gone' : 'idle'}`),
  ].join('\n')
}

/** A script as one `sh -c` word: a MacBook's login shell is zsh. */
const viaSh = (script: string): string => `sh -c ${shq(script)}`

export interface BoxReaper {
  /** one look at the host's boxes; at most one a minute, and never two at once */
  tend(): Promise<void>
}

export function boxReaper(input: {
  target: string
  root: string
  kind: StepHostKind
  /** the docker endpoint on the host, as the probe read it */
  docker: () => string | null | undefined
  /** the memory stall past which the host is under pressure */
  memoryLine: () => Promise<number>
  worktreeExists: (path: string) => boolean
  log: (line: string) => void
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
  const look = async (): Promise<void> => {
    const listed = await ask(listScript(input))
    if (listed.exit !== 0) return
    const found = parseBoxes(listed.stdout)
    if (found.boxes.length === 0) return
    const memory = found.memoryPressure !== null && found.memoryPressure > (await input.memoryLine())
    const disk = found.diskPct !== null && found.diskPct > DISK_TRIM_PCT
    const ending = found.boxes.flatMap((box) => {
      const why = overOf(box, { memory, disk, worktreeExists: input.worktreeExists })
      return why === null ? [] : [{ dir: box.dir, why }]
    })
    if (ending.length === 0) return
    const ended = await ask(endScript(ending))
    for (const { dir, why } of ending)
      if (ended.stdout.split('\n').includes(`ended ${dir}`)) input.log(`box ${dir} ended: ${why}`)
    if (ended.exit !== 0) input.log(`ending boxes failed (exit ${ended.exit ?? 'timeout'})`)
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
