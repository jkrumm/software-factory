import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { RemoteGrant } from '@software-factory/contract'
import { runStep } from '../../src/box/step.ts'

/**
 * A step host in a temp directory behind a fake ssh: git, rsync and the box's agent are the real ones, and a fake docker
 * starts the agent on the checkout the start script made. A container of the old way only says what it was asked.
 */
const AGENT = join(import.meta.dir, '../../src/box/agent.ts')

const docker = (home: string): string => `#!/bin/sh
echo "$*" >> "${home}/asked"
last() { for word; do :; done; echo "$word"; }
dir() { for word; do case "$word" in "$HOME"/*:"${home}"/w) echo "\${word%%:*}" ;; esac; done; }
case "$1" in
  inspect) [ -f "${home}/up" ] && echo true || exit 1 ;;
  image) exit 0 ;;
  run)
    case "$*" in
      *"--entrypoint cat"*) echo 'root:x:0:0::/root:/bin/sh' ;;
      *"run -d"*)
        [ ! -f "${home}/broken" ] || exit 1
        copy=$(dir "$@")
        FACTORY_JUNIT_DIR="$copy.run/junit" bun "${AGENT}" serve "$copy" "$copy.run/state" "${home}/s" > "${home}/agent.log" 2>&1 &
        echo $! > "${home}/agent.pid"; touch "${home}/up" ;;
      *) case "$*" in *install*) ;; *) [ ! -f "${home}/broken" ] || { echo factory:step-started >&2; echo old way; } ;; esac ;;
    esac ;;
  exec)
    case "$3" in
      test) [ -S "${home}/s" ] ;;
      *) code=$6; exec bun -e "$code" "${home}/s" ;;
    esac ;;
  info) exit 0 ;;
esac
`

/** ssh as the step's calls use it: the options and the target dropped, the rest run by a shell in the host's home and kept in `scripts`. */
const ssh = (home: string): string => `#!/bin/sh
while :; do case "$1" in -o) shift 2 ;; -n) shift ;; *) break ;; esac; done
shift
export HOME="${home}" PATH="${home}/bin:$PATH"
printf '%s\\n' "$*" >> "$HOME/scripts"
cd "$HOME" && exec sh -c "$*"
`

export let home: string
export let worktree: string

export const git = (cwd: string, ...args: string[]): string => {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...env } = process.env
  const done = Bun.spawnSync(['git', '-C', cwd, ...args], { env })
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

export const write = (path: string, content: string): void => writeFileSync(join(worktree, path), content)

export function startHost(): void {
  // a socket's path is short on macOS
  home = realpathSync(mkdtempSync('/tmp/bs-'))
  mkdirSync(join(home, 'bin'))
  for (const [name, script] of [
    ['docker', docker(home)],
    ['ssh', ssh(home)],
  ] as const) {
    writeFileSync(join(home, 'bin', name), script)
    chmodSync(join(home, 'bin', name), 0o755)
  }
  worktree = join(home, 'w')
  mkdirSync(worktree)
  write('a.txt', 'one\n')
  write('.gitignore', 'out/\n')
  git(worktree, 'init', '-q')
  git(worktree, 'config', 'user.email', 't@example.com')
  git(worktree, 'config', 'user.name', 't')
  git(worktree, 'add', '-A')
  git(worktree, 'commit', '-qm', 'one')
}
export function endHost(): void {
  const pid = join(home, 'agent.pid')
  if (existsSync(pid)) process.kill(Number(readFileSync(pid, 'utf8')))
  rmSync(home, { recursive: true, force: true })
}

let runs = 0
export async function step(
  script: string,
  over: Partial<RemoteGrant> = {},
  stopAfterMs?: number,
  finished = () => true,
  cut?: object,
  installs = false,
) {
  const said: string[] = []
  const junitDir = join(home, 'junit')
  mkdirSync(junitDir, { recursive: true })
  const log = join(home, 'out.log')
  const run = await runStep({
    id: `${process.pid}-${++runs}`,
    grant: {
      target: 'host',
      repo: 'factory-steps/p.git',
      dir: 'factory-steps/p/1',
      bun: '1.5.0',
      dockerfile: null,
      carry: [],
      memoryMib: 2048,
      cores: 2,
      network: false,
      box: true,
      ...over,
    },
    root: worktree,
    cwd: worktree,
    command: ['sh', '-c', script],
    env: { ...process.env, GIT_SSH_VARIANT: 'ssh', TERM: 'dumb' },
    junitDir,
    err: (line) => said.push(line),
    spawned: () => {},
    finished,
    installs,
    ...(cut === undefined ? {} : { cut }),
    redirect: { file: log, append: false, merged: true },
    limitMs: 60_000,
    stoppable: (stop) => {
      if (stopAfterMs !== undefined) setTimeout(stop, stopAfterMs)
    },
    ssh: [join(home, 'bin/ssh')],
  })
  return { run, said: said.join(''), junitDir }
}
