import { basename, dirname, relative } from 'node:path'
import type { FileSink } from 'bun'
import { offMuxEdge, RETURN_PATH, type RemoteGrant, stepGitEnv, whenWords } from '@software-factory/contract'
import { collect } from './collect.ts'
import {
  copyBack,
  hostFailedRun,
  isHostFailure,
  isHostPath,
  isStepId,
  lapClock,
  measuredRun,
  NO_AUTO_PACK,
  NO_CORE_DUMP,
  pinLine,
  prepareHost,
  READ_TIMEOUT_MS,
  repoBunOf,
  repoGit,
  type RemoteRun,
  type runRemoteStep,
  shipSnapshot,
  shq,
  sshOptions,
  stampLine,
  STATS_LINE,
  STEP_STARTED_MARK,
  stepWords,
  streamRun,
  wroteFind,
  nestedInstalls,
} from './remote-step.ts'

/**
 * A step run natively on a MacBook step host (`RemoteGrant.native`): the tree travels as for a container step, and the
 * command runs on macOS itself inside a `sandbox-exec` profile. It writes only its own copy, HOME, TMPDIR, JUnit
 * directory, Darwin user temp and cache dirs, socket folder and the project's cache, reads nothing else under `/Users`, and reaches a network only with
 * `needs: [network]`. Everything outside the sandbox (git, the download of bun, reading the results) runs no file of
 * the step's tree.
 */

/**
 * Apple's `mktemp` takes the user's temp dir, which is shut to a step, over TMPDIR, and as Apple's own binary takes no
 * suffix for it either: without a template it makes its name under TMPDIR.
 */
const MKTEMP_SHIM = [
  '#!/bin/sh',
  "f=''; p=tmp",
  'while [ $# -gt 0 ]; do',
  '  case $1 in -d|-q|-u) f="$f $1" ;; -t) p=$2; shift ;; -dt) f="$f -d"; p=$2; shift ;; *) exec /usr/bin/mktemp $f "$@" ;; esac',
  '  shift',
  'done',
  'exec /usr/bin/mktemp $f "$TMPDIR/$p.XXXXXXXXXX"',
]

const HEARTBEAT_MS = 15_000
/** The host ends the step when it has heard nothing for this long: the caller is gone, however its ssh ended. */
const SILENCE_S = 60
/** A project's native cache over this is emptied, while none of its steps runs. */
const CACHE_CAP_KIB = 5 * 1024 * 1024

const SANDBOX_EXEC = '/usr/bin/sandbox-exec'

/** bash, not `sh`: the script reads with a time limit. The host's login shell (zsh) reads none of it. */
const viaBash = (script: string): string => offMuxEdge(`/bin/bash -c ${shq(script)}`)

const subpaths = (...params: string[]): string => params.map((name) => `(subpath (param "${name}"))`).join(' ')

export function sandboxProfile(network: boolean): string {
  // DTMP and DCACHE are the step's own Darwin user dirs, SOCK its short folder for unix sockets
  const scratch = ['COPY', 'JUNIT', 'HOMEDIR', 'TMP', 'CACHE', 'DTMP', 'DCACHE', 'SOCK']
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${subpaths(...scratch, 'RECORD')} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (subpath "/dev/fd"))`,
    // a folder the script goes on to read, copy back or sync is not the step's to remove or replace with a link
    `(deny file-write-unlink ${[...scratch, 'RECORD'].map((name) => `(literal (param "${name}"))`).join(' ')})`,
    // preferences are read and written by a service, past every file rule here
    '(deny user-preference-read user-preference-write)',
    '(deny mach-lookup (global-name-prefix "com.apple.cfprefsd"))',
    // a hard link would give a file outside a name inside, where it may be read
    '(deny file-link)',
    `(allow file-link ${subpaths(...scratch)})`,
    '(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/Library/Keychains"))',
    // a path is resolved through its parents; their names and sizes, never a listing
    '(allow file-read-metadata (path-ancestors (param "BASE")) (subpath (param "BASE")))',
    '(allow file-read-metadata (path-ancestors (param "DTMP")) (path-ancestors (param "DCACHE")) (path-ancestors (param "SOCK")))',
    // swift-build runs its link with PATH alone, so the Swift driver makes its `TemporaryDirectory.XXXXXX` in the user's
    // own temp dir. The dir itself stays unlisted: another process's folder of that shape has a name the step cannot learn
    '(allow file-read* file-write* (regex (string-append "^" (param "USERTMP") "/TemporaryDirectory[.][A-Za-z0-9]+(/|$)")))',
    `(allow file-read* ${subpaths(...scratch, 'TOOLS', 'REPO')})`,
    // no way to ask another process of this Mac to act for the step, or to read what it holds
    '(deny appleevent-send)',
    '(deny lsopen)',
    '(deny job-creation)',
    '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.SecurityServer") (global-name "com.apple.secd") (global-name "com.apple.pasteboard.1"))',
    '(deny signal)',
    '(allow signal (target same-sandbox))',
    '(deny process-info* (target others))',
    ...(network
      ? // the sockets of this Mac's own services (the SSH agent, docker) stay shut, bar name lookups
        [
          '(deny network-outbound (remote unix-socket))',
          '(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
        ]
      : ['(deny network*)']),
    // a rule each: a socket filter takes one path, and drops the ones after it
    ...['TMP', 'HOMEDIR', 'COPY', 'SOCK'].flatMap((name) => [
      `(allow network-outbound (remote unix-socket ${subpaths(name)}))`,
      `(allow network-bind (local unix-socket ${subpaths(name)}))`,
      `(allow network-inbound (local unix-socket ${subpaths(name)}))`,
    ]),
  ].join('\n')
}

/** The bare repository, and the pinned bun beside the steps (downloaded once, outside any sandbox). */
function nativePrepareScript(input: { grant: RemoteGrant; bun: string | null; sandbox?: string | undefined }): string {
  const sandbox = input.sandbox ?? SANDBOX_EXEC
  const { grant } = input
  const repo = shq(grant.repo)
  const root = shq(grant.root ?? '')
  const bun = input.bun
  return [
    'cd "$HOME" || exit 125',
    `[ -x ${shq(sandbox)} ] || { echo "factory: no sandbox-exec on this host" >&2; exit 125; }`,
    `mkdir -p ${root} || exit 125`,
    // made in a folder of its own, then renamed into place: rename(2) fails on a folder that already holds a repository
    `[ -f ${repo}/config ] || { t=${repo}.$$; rm -rf "$t"; git init -q --bare "$t"; perl -e 'rename $ARGV[0], $ARGV[1] or exit 1' "$t" ${repo} 2>/dev/null; rm -rf "$t"; }`,
    `[ -f ${repo}/config ] || exit 125`,
    pinLine(grant),
    ...NO_AUTO_PACK.map((setting) => {
      const [key, value] = setting.split(' ')
      return `[ "$(${repoGit(grant)} config ${key})" = ${value} ] || ${repoGit(grant)} config ${setting} || :`
    }),
    ...(bun === null
      ? []
      : [
          `t=${root}/.tools/bun-${bun}; [ -x "$t/bun" ] || { mkdir -p "$t.$$" && curl -fsSL -o "$t.$$/bun.zip" https://github.com/oven-sh/bun/releases/download/bun-v${bun}/bun-darwin-aarch64.zip && unzip -q -j "$t.$$/bun.zip" -d "$t.$$" && rm "$t.$$/bun.zip" && ln -s bun "$t.$$/bunx" && { [ -x "$t/bun" ] || { rm -rf "$t" && mv "$t.$$" "$t"; }; } && rm -rf "$t.$$"; } || exit 125`,
        ]),
  ].join('\n')
}

const escaped = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A word of the caller's for the host's shell, the caller's worktree path in it replaced by the copy's (`"$C"`). */
export const nativeWord = (word: string, root: string): string =>
  word
    .split(new RegExp(`${escaped(root)}(?![A-Za-z0-9._-])`))
    .map((part) => (part === '' ? '' : shq(part)))
    .join('"$C"') || "''"

export function nativeScript(input: {
  id: string
  grant: RemoteGrant
  sha: string
  bun: string | null
  root: string
  cwd: string
  command: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  /** replaced by a test, whose host is no Mac */
  sandbox?: string | undefined
  /** `nestedInstalls` of the worktree */
  folders?: readonly string[]
}): string {
  const { id, grant } = input
  const sandbox = input.sandbox ?? SANDBOX_EXEC
  const words = stepWords(input)
  const root = grant.root ?? ''
  const dir = shq(grant.dir)
  const project = dirname(grant.dir)
  // names the folder macOS gives the step in place of the user's own temp and cache dirs, one per slot
  const suffix = shq(`factory-step.${basename(project)}.${basename(grant.dir)}`)
  const refs = ['', '-green'].map(
    (suffix) =>
      `${stepGitEnv(grant.repo)} git -C "$HOME"/${grant.repo} update-ref -d refs/steps/${id}${suffix} 2>/dev/null`,
  )
  const pair = ([key, value]: readonly [string, string]): string => `${key}=${nativeWord(value, input.root)}`
  const where = [
    '-D COPY="$C"',
    '-D JUNIT="$R/junit"',
    '-D HOMEDIR="$R/home"',
    '-D TMP="$R/tmp"',
    '-D CACHE="$K"',
    '-D USERTMP="$t"',
    '-D DTMP="$DT"',
    '-D DCACHE="$DC"',
    '-D SOCK="$S"',
    '-D TOOLS="$B/.tools"',
    '-D REPO="$G"',
    `-D RECORD="$G/worktrees/${basename(grant.dir)}"`,
    '-D BASE="$B"',
    '-D USERHOME="$H"',
  ].join(' ')
  const clean = [
    'env -i',
    'HOME="$R/home"',
    // Foundation asks the user database for the home, not HOME: this names the step's own to it
    'CFFIXED_USER_HOME="$R/home"',
    'TMPDIR="$R/tmp"',
    // Foundation and clang ignore TMPDIR; this moves what they use instead
    `DIRHELPER_USER_DIR_SUFFIX=${suffix}`,
    'FACTORY_SOCKET_DIR="$S"',
    'USER="$(id -un)"',
    'SHELL=/bin/sh',
    `PATH="${input.bun === null ? '' : `$B/.tools/bun-${input.bun}:`}/opt/homebrew/bin:$X/usr/bin:/bin:/usr/sbin:/sbin"`,
    'CI=true',
    // SwiftLint's SourceKit looks for an Xcode toolchain and finds none on a Mac with the command line tools alone
    `\${CLT:+"TOOLCHAIN_DIR=$CLT"}`,
    // the clang of the tools dir, ahead of /usr/bin on PATH, is told the SDK by nobody, and the sandbox refuses the cache
    // xcrun would keep: asked outside it
    `\${SDK:+"SDKROOT=$SDK"}`,
    'BUN_INSTALL_CACHE_DIR="$K/bun"',
    // one per slot: a build's scratch path (ntfy-mac's `--scratch-path`) lives under it, and two slots of the project must not share one
    `XDG_CACHE_HOME="$K/xdg/${basename(grant.dir)}"`,
    'npm_config_cache="$K/npm"',
  ].join(' ')
  const relativeCwd = relative(input.root, input.cwd)
  const stepRun = [
    `${sandbox} -p "$P" ${where}`,
    clean,
    'FACTORY_SLOT_ACTIVE=1 FACTORY_JUNIT_DIR="$R/junit"',
    `FACTORY_STEP_CORES=${grant.cores} FACTORY_STEP_MEM_MIB=${grant.memoryMib}`,
    'FACTORY_STEP_CWD="$W"',
    ...words.passed.map(pair),
    ...words.exported.map(pair),
    ...input.command.map((word) => nativeWord(word, input.root)),
    ...words.assigned.map((word) => nativeWord(word, input.root)),
  ].join(' ')
  const install = `${sandbox} -p "$I" ${where} ${clean} /bin/sh -c 'bun install --frozen-lockfile --ignore-scripts'`
  const installs = ['.', ...(input.folders ?? [])].flatMap((folder) => {
    const at = folder === '.' ? '"$C"' : `"$C"/${shq(folder)}`
    return [
      `if [ -f ${at}/bun.lock ] || [ -f ${at}/bun.lockb ]; then`,
      '  set -m',
      `  (cd ${at} && exec ${install}) > "$R/install.log" 2>&1 &`,
      '  job=$!',
      '  set +m',
      '  wait "$job" || { echo "factory: bun install failed on the step host:" >&2; tail -n 20 "$R/install.log" >&2; exit 125; }',
      '  end_job',
      'fi',
    ]
  })
  return [
    'H=$(cd "$HOME" && pwd -P) && cd "$H" || exit 125',
    `B="$H"/${shq(root)}; G="$H"/${shq(grant.repo)}; C="$H"/${dir}; R="$C.run"; K="$H"/${shq(`${project}.cache`)}`,
    "job=''; dog=''; S=''; DT=''; DC=''; X=''; CLT=''; SDK=''",
    // the job is a process group of its own (`set -m`): everything it started ends with it
    'end_job() { [ -z "$job" ] || kill -9 -- "-$job" 2>/dev/null; job=\'\'; }',
    // a process that left the job's group (SwiftPM's test helper leads one of its own) is still the step's when its command line names the copy, its run folder or the copy moved aside; another copy's name ends with a character of a name, and is not matched
    'end_steps() { gone_pids=$(ps -axo pid=,command= 2>/dev/null | awk -v c="$C" -v r="$R" -v d="$C.done" \'function hit(s, text,   j, n) { n = length(s); if (n == 0) return 0; while ((j = index(text, s)) > 0) { if (substr(text, j + n, 1) !~ /[A-Za-z0-9_.-]/) return 1; text = substr(text, j + 1) } return 0 } { cmd = $0; sub(/^[ \\t]*[0-9]+[ \\t]+/, "", cmd); if (hit(c, cmd) || hit(r, cmd) || hit(d, cmd)) print $1 }\'); [ -z "$gone_pids" ] || kill -9 $gone_pids 2>/dev/null; }',
    `trap 'end_job; end_steps; [ -z "$dog" ] || kill -- "-$dog" 2>/dev/null; rm -rf "$S"; [ -z "$DT" ] || rm -rf "$DT" "$DC" 2>/dev/null; ${refs.join('; ')}' EXIT`,
    "trap 'exit 130' HUP INT",
    // a TERM from outside is the host's failure, and says when; the watchdog's own reaches nobody
    `trap 'trap "" PIPE; echo "factory: the step got SIGTERM at $(date +%H:%M:%S) of this host" >&2; exit 125' TERM`,
    'exec 3<&0 </dev/null',
    'set -m',
    `( while read -r -t ${SILENCE_S} _ <&3; do :; done; kill -TERM $$ 2>/dev/null ) >/dev/null 2>&1 &`,
    'dog=$!',
    'set +m',
    'rm -rf "$C" "$C.done" "$R" && mkdir -p "$R/junit" "$R/home" "$R/tmp" "$K" || exit 125',
    // `/tmp`, not TMPDIR: a socket path holds 103 bytes. The Darwin dirs are macOS's alone (a test's host is no Mac)
    'S=$(mktemp -d /tmp/fx.XXXXXX) && S=$(cd "$S" && pwd -P) || exit 125',
    'if [ "$(uname)" = Darwin ]; then d=$(xcode-select -p) && X="$R/home/.factory-bin:$d/usr/bin:" || exit 125; case $d in */CommandLineTools) CLT="$d" ;; esac; SDK=$(xcrun --sdk macosx --show-sdk-path) && [ -d "$SDK" ] || { echo "factory: xcrun names no macOS SDK on this host" >&2; exit 125; }; t=$(getconf DARWIN_USER_TEMP_DIR) && t=$(cd "$t" && pwd -P) && c=$(getconf DARWIN_USER_CACHE_DIR) && c=$(cd "$c" && pwd -P) || exit 125; else t="$R/darwin-tmp"; c="$R/darwin-cache"; fi',
    `DT="$t"/${suffix}; DC="$c"/${suffix}`,
    // macOS keeps a `TemporaryItems` in there that no one else may list or remove: it stays, the rest goes
    'for dir in "$DT" "$DC"; do mkdir -p -m 700 "$dir" && find "$dir" -mindepth 1 -maxdepth 1 ! -name TemporaryItems -exec rm -rf {} + || exit 125; done',
    `mkdir "$R/home/.factory-bin" && printf '%s\\n' ${MKTEMP_SHIM.map(shq).join(' ')} > "$R/home/.factory-bin/mktemp" && chmod +x "$R/home/.factory-bin/mktemp" || exit 125`,
    // only while this is the project's one run: another would lose its packages mid-step
    `if [ "$(ls -d "$H"/${shq(project)}/*.run 2>/dev/null | wc -l)" -le 1 ] && [ "$(du -sk "$K" | cut -f1)" -gt ${CACHE_CAP_KIB} ]; then rm -rf "$K" && mkdir -p "$K" || exit 125; fi`,
    'ms() { perl -MTime::HiRes=time -e \'printf "%.0f", time * 1000\' 2>/dev/null || echo 0; }',
    'phase() { now=$(ms); echo "$1 $((now - at))" >> "$R/phases"; at=$now; }',
    'at=$(ms)',
    // a fresh copy and a fresh record of it: the last step could write both
    `rm -rf "$G"/worktrees/${basename(grant.dir)}`,
    `add() { ${repoGit(grant)} worktree add -f -f -q --detach "$H"/${dir} ${input.sha}; }; add || { sleep 1; rm -rf "$C"; add; } || exit 125`,
    'echo "copy new" >> "$R/phases"',
    'phase checkout',
    `I=${shq(sandboxProfile(true))}`,
    `P=${shq(sandboxProfile(grant.network))}`,
    // a profile the host's macOS refuses is the host's failure, never a red step
    `${sandbox} -p "$I" ${where} /usr/bin/true && ${sandbox} -p "$P" ${where} /usr/bin/true || { echo "factory: the sandbox did not start" >&2; exit 125; }`,
    ...installs,
    'phase install',
    stampLine('"$R/stamp"'),
    NO_CORE_DUMP,
    `W="$C"${relativeCwd === '' ? '' : `/${shq(relativeCwd)}`}; cd "$W" || exit 125`,
    `echo ${shq(STEP_STARTED_MARK)} >&2`,
    // the CPU time is the subshell's children's, which the step cannot write over
    'set -m',
    `( ${stepRun}; rc=$?; times | awk 'NR == 2 { t = 0; for (i = 1; i <= NF; i++) { split($i, a, /[ms]/); t += a[1] * 60 + a[2] } printf "%.0f", t * 1000000 }' > "$R/cpu"; exit $rc ) &`,
    'job=$!',
    'set +m',
    // memory: the group's resident sizes, sampled. macOS has no ceiling to set, so a step over its own is killed here
    'peak=0',
    'while kill -0 "$job" 2>/dev/null; do',
    '  k=$(ps -axo pgid=,rss= | awk -v g="$job" \'$1 == g { s += $2 } END { print s + 0 }\')',
    '  if [ "$k" -gt "$peak" ]; then peak=$k; echo $((peak * 1024)) > "$R/anon"; fi',
    `  if [ "$k" -gt ${grant.memoryMib * 1024} ]; then echo 1 > "$R/oom"; kill -9 -- "-$job" 2>/dev/null; fi`,
    '  sleep 1',
    'done 2>/dev/null',
    // the shell's own word on a killed job would print the whole command line
    '{ wait "$job"; rc=$?; } 2>/dev/null',
    // when, by the host's clock, for every failed run: a signal that ended a child of make reaches here as exit 2
    '[ "$rc" = 0 ] || echo "factory: the step\'s command ended $rc at $(date +%H:%M:%S) of this host" >&2',
    'end_job',
    'end_steps',
    'phase step',
    'cd "$H" || exit 125',
    // out of the sandbox's reach before anything reads it: a process that left the group can no longer write here
    'mv "$R/junit" "$R/results" && mv "$C" "$C.done" || exit 125',
    'find "$R/results" -type l -delete',
    `(cd "$C.done" && ${wroteFind(grant.returns ?? [], '"$R/stamp"')} > "$R/wrote")`,
    // a returned path that is a link, or lies behind one, would be read from wherever it points
    ...(grant.returns ?? []).map(
      (path) =>
        `p="$C.done"; for part in ${path.split('/').map(shq).join(' ')}; do p="$p/$part"; if [ -L "$p" ]; then rm -f "$p"; break; fi; done`,
    ),
    'exit "$rc"',
  ].join('\n')
}

/** make's word on a recipe a signal ended, also one that only passed its child's 128+n on. */
const MAKE_SIGNALLED = /^g?make(?:\[\d+\])?: \*\*\* \[.+\] (?:(Terminated|Hangup)(?:: \d+)?|Error (143|129))$/

/**
 * The signal that ended a failed step's command or one of its children, if any. Nothing of a step sends itself TERM or
 * HUP and fails for it often enough to matter: another process of the Mac did, so the red says nothing of the tree.
 */
export function signalledBy(exitCode: number, output: readonly string[]): 'SIGTERM' | 'SIGHUP' | null {
  if (exitCode === 0) return null
  if (exitCode === 143) return 'SIGTERM'
  if (exitCode === 129) return 'SIGHUP'
  for (const line of output) {
    const [, word, code] = MAKE_SIGNALLED.exec(line) ?? []
    if (word === 'Terminated' || code === '143') return 'SIGTERM'
    if (word === 'Hangup' || code === '129') return 'SIGHUP'
  }
  return null
}

type Input = Parameters<typeof runRemoteStep>[0] & { sandbox?: string | undefined }

export async function runNativeStep(input: Input): Promise<RemoteRun> {
  const { grant } = input
  const ssh = input.ssh ?? ['ssh', ...sshOptions()]
  const returns = grant.returns ?? []
  if (!returns.every((path) => RETURN_PATH.test(path)))
    return hostFailedRun('the grant returns a path this CLI does not take')
  if (!isStepId(input.id) || ![grant.repo, grant.dir, grant.root ?? '..'].every(isHostPath))
    return hostFailedRun('the grant names a slot or a path this CLI does not take')
  const bun = grant.bun ?? repoBunOf(input.root)
  if (bun !== null && !/^\d+\.\d+\.\d+(-[A-Za-z0-9.]+)?$/.test(bun))
    return hostFailedRun(`no bun release is named "${bun}"`)
  const started = Date.now()
  const lap = lapClock(started)
  const prepared = await prepareHost({
    command: [...ssh, grant.target, viaBash(nativePrepareScript({ grant, bun, sandbox: input.sandbox }))],
    err: input.err,
  })
  if ('failed' in prepared) return prepared.failed
  const prepareMs = lap()
  const shipped = await shipSnapshot({ ...input, ssh }, { started, lap, prepareMs, preparedStderr: prepared.stderr })
  if ('failed' in shipped) return shipped.failed
  let proc: ReturnType<typeof Bun.spawn>
  try {
    const script = nativeScript({ ...input, sha: shipped.sha, bun, folders: nestedInstalls(input.root) })
    // no `-n`: the host reads this process's beats on stdin, and ends the step when they stop
    proc = Bun.spawn([...ssh, grant.target, viaBash(script)], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    })
  } catch (error) {
    return hostFailedRun(`ssh did not start: ${error instanceof Error ? error.message : String(error)}`)
  }
  input.spawned(proc)
  const beats = proc.stdin as FileSink
  const beat = setInterval(() => {
    void Promise.resolve(beats.write('\n')).catch(() => undefined)
    void Promise.resolve(beats.flush()).catch(() => undefined)
  }, HEARTBEAT_MS)
  const run = await streamRun(proc, input).finally(() => clearInterval(beat))
  const { exitCode } = run
  lap()
  const runDir = `"$HOME"/${shq(`${grant.dir}.run`)}`
  const stats = await collect([...ssh, grant.target, viaBash(`cd ${runDir} 2>/dev/null && ${STATS_LINE}; printf 1`)], {
    timeoutMs: READ_TIMEOUT_MS,
  })
  if (input.junitDir !== undefined)
    await collect(
      [
        'rsync',
        '-a',
        '--no-links',
        '-e',
        ssh.map(shq).join(' '),
        `${grant.target}:${grant.dir}.run/results/`,
        `${input.junitDir}/`,
      ],
      { timeoutMs: READ_TIMEOUT_MS },
    )
  const measured = measuredRun({
    ...shipped,
    run,
    stats: stats.stdout,
    prepareMs,
    resultsMs: lap(),
  })
  const { phases } = measured
  const gone = exitCode !== 0 && stats.code === 255
  const signal = signalledBy(exitCode, run.output)
  const endedAt = new Date().toISOString()
  const result: RemoteRun =
    isHostFailure(exitCode) || gone || signal !== null
      ? {
          ...hostFailedRun(
            gone
              ? `the step host went away during the step (the step ended ${exitCode})`
              : signal !== null
                ? `a process of the step got ${signal} from outside it, the run ended ${whenWords(endedAt)}`
                : `the step host answered ${exitCode} (ssh, the sandbox or the install, not the step)`,
          ),
          ...measured,
          exitCode: gone ? 255 : exitCode,
        }
      : await copyBack({
          ...input,
          ssh,
          dir: `${grant.dir}.done`,
          returns,
          tree: shipped.tree,
          finishedRun: { exitCode, hostFailed: false, why: null, ...measured },
          measured,
        })
  // nothing of a run stays but the repository and the cache
  await collect(
    [
      ...ssh,
      grant.target,
      viaBash(`cd "$HOME" && rm -rf ${shq(`${grant.dir}.run`)} ${shq(`${grant.dir}.done`)} ${shq(grant.dir)}`),
    ],
    { timeoutMs: READ_TIMEOUT_MS },
  )
  phases.resultsMs = (phases.resultsMs ?? 0) + lap()
  return result
}
