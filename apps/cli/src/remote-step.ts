import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, utimesSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  FLUSH_ON_EXIT,
  offMuxEdge,
  type RemoteGrant,
  RETURN_PATH,
  STEP_CACHE_VOLUME,
  STEP_COPY_LABEL,
  STEP_IMAGE_REVISION,
  type StepDisagreement,
  type StepPhases,
  stepGitEnv,
  type TestResult,
} from '@software-factory/contract'
import { collect } from './collect.ts'
import { openSinks, type Redirect } from './redirect.ts'
import { returnFiles } from './returns.ts'

/**
 * A step run off the mini (issue 1793, docs/architecture.md "Steps off the mini"). `factory slot run` was granted a slot
 * on the step host: the worktree travels as a git snapshot (tracked and untracked files as `.gitignore` leaves them, the
 * step's `carry` forced in, unpushed commits with it) into the project's bare repository there, the slot's worktree is
 * checked out at it, and the command runs in a container mounted at the caller's own path, so its output reads as it does
 * on the mini. The install runs first with the network, the step after it with none (unless it `needs: [network]`).
 * Production wins by priority: the steps' own cgroup slice, the lowest CPU weight, the OOM killer's first choice, a memory
 * ceiling of 1.5 times the step's learned peak. The exit code is the step's own; a failure of the host itself
 * (`hostFailed`) is never reported as the step's result: the caller goes back to the mini's line.
 */

/** PostgreSQL's major in the step image: PostgreSQL's own apt repository (Ubuntu 24.04 ships 16 only), as CI and the mini run. */
const POSTGRES_MAJOR = 18

/**
 * The shellcheck of the mini (Homebrew) and of CI's `ubuntu-latest`. Ubuntu 24.04 ships 0.9.0, which reports SC2317 where
 * 0.11.0 reports SC2329, so a tree that was green on the mini was red off it on every run and benched the step. A mini
 * upgrade moves this pin (and its digest) with it.
 */
const SHELLCHECK = {
  version: '0.11.0',
  sha256: {
    amd64: 'b7af85e41cc99489dcc21d66c6d5f3685138f06d34651e6d34b42ec6d54fe6f6',
    arm64: '68a8133197a50beb8803f8d42f9908d1af1c5540d4bb05fdfca8c1fa47decefc',
  },
}

/**
 * The Node of the mini (Homebrew). Without it `bun run` stands bun in for every `#!/usr/bin/env node` tool, and under bun
 * oxlint's report to a pipe is cut at a random length when it exits 1: `basalt-ui lint` was green on the mini and red off
 * it. A mini upgrade moves this pin (and its digest) with it.
 */
// also the npm of the lead image (scripts/lead-kit.ts)
export const NODE = {
  version: '26.14.0',
  sha256: {
    amd64: 'a7fa9204c3f21869de0e3e6658ad8fbd119ade99de373d5791c3b72a7f34341c',
    arm64: '206121672327663b8b41d73a3a72bd412f4e5d336aad55cbdb3abe4af06787c7',
  },
}

/**
 * The factory's step image (a change to it bumps `STEP_IMAGE_REVISION` in the contract): Ubuntu 24.04 as the VPS, git, jq, make, the pinned shellcheck, Node and bun, and the PostgreSQL
 * server binaries (`initdb`, `pg_ctl`, `postgres` on PATH, `PG_BIN_DIR` set) so a step can start a private cluster in its
 * container, as the mini's tests do. No cluster is created and none runs: the step starts and stops its own.
 * It builds for amd64 and arm64, each with its own binaries: under Rosetta the MacBook could not start tsgolint
 * ("Cannot allocate memory"), so every run of a type-aware lint was red there and held the step off it (2026-12-22).
 */
function stepDockerfile(): string {
  const bin = `/usr/lib/postgresql/${POSTGRES_MAJOR}/bin`
  const shellcheck = `shellcheck-v${SHELLCHECK.version}`
  const node = `node-v${NODE.version}-linux`
  /** Shell words that set `arch` to the name a download gives the image's own architecture, and `sum` to its digest. */
  const pick = (names: Record<'amd64' | 'arm64', string>, sums?: Record<'amd64' | 'arm64', string>): string => {
    const arm = (key: 'amd64' | 'arm64') => `${key}) arch=${names[key]}${sums ? ` sum=${sums[key]}` : ''} ;;`
    return `case "$(dpkg --print-architecture)" in ${arm('amd64')} ${arm('arm64')} *) exit 1 ;; esac`
  }
  return [
    'FROM ubuntu:24.04',
    // the package's default cluster would be created at build time: no step reads it
    'RUN mkdir -p /etc/postgresql-common && echo "create_main_cluster = false" > /etc/postgresql-common/createcluster.conf',
    `RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl postgresql-common \\`,
    // the helper writes the repository's source and key (-y: no prompt); the package of that major is not in Ubuntu's own
    ' && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \\',
    ` && apt-get update && apt-get install -y --no-install-recommends git jq libatomic1 make rsync unzip zip postgresql-${POSTGRES_MAJOR} \\`,
    ' && rm -rf /var/lib/apt/lists/*',
    `RUN ${pick({ amd64: 'x86_64', arm64: 'aarch64' }, SHELLCHECK.sha256)} \\`,
    ` && curl -fsSL -o /tmp/shellcheck.tar.gz "https://github.com/koalaman/shellcheck/releases/download/v${SHELLCHECK.version}/${shellcheck}.linux.$arch.tar.gz" \\`,
    ' && echo "$sum  /tmp/shellcheck.tar.gz" | sha256sum -c - \\',
    ` && tar -xzf /tmp/shellcheck.tar.gz -C /usr/local/bin --strip-components=1 ${shellcheck}/shellcheck \\`,
    ' && rm /tmp/shellcheck.tar.gz',
    `RUN ${pick({ amd64: 'x64', arm64: 'arm64' }, NODE.sha256)} \\`,
    ` && curl -fsSL -o /tmp/node.tar.gz "https://nodejs.org/dist/v${NODE.version}/${node}-$arch.tar.gz" \\`,
    ' && echo "$sum  /tmp/node.tar.gz" | sha256sum -c - \\',
    ` && tar -xzf /tmp/node.tar.gz -C /usr/local/bin --strip-components=2 "${node}-$arch/bin/node" \\`,
    ' && rm /tmp/node.tar.gz && node --version',
    `ENV PG_BIN_DIR=${bin}`,
    `ENV PATH=${bin}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
    // declared here, not at the top: every layer after it is rebuilt for another bun, and those above (apt, shellcheck) are not
    'ARG BUN',
    // `$BUN` is the Dockerfile's build argument, not a template placeholder
    `RUN ${pick({ amd64: 'x64', arm64: 'aarch64' })} \\`,
    ' && curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v$BUN/bun-linux-$arch.zip" \\',
    ' && unzip -q /tmp/bun.zip -d /tmp && mv "/tmp/bun-linux-$arch/bun" /usr/local/bin/bun && ln -s bun /usr/local/bin/bunx \\',
    ' && rm -rf /tmp/bun.zip "/tmp/bun-linux-$arch"',
    '',
  ].join('\n')
}

/** The image a step runs in: the factory's by bun version, or the repo's own by its Dockerfile's content. */
export function imageOf(input: { bun: string; dockerfile: string | null }): { tag: string; dockerfile: string } {
  if (input.dockerfile === null)
    return { tag: `factory-step:bun-${input.bun}-r${STEP_IMAGE_REVISION}`, dockerfile: stepDockerfile() }
  const digest = createHash('sha256').update(input.bun).update('\n').update(input.dockerfile).digest('hex')
  return { tag: `factory-step:repo-${digest.slice(0, 16)}`, dockerfile: input.dockerfile }
}

const containerName = (id: string): string => `factory-step-${id}`

/** A slot id as the CLI makes it (`<pid>-<uuid>`): letters, digits and dashes, so it goes into a shell line as it is. */
export const isStepId = (id: string): boolean => /^[A-Za-z0-9-]{1,100}$/.test(id)

/** A path on the step host as the server names it (`factory-steps/<project>/<n>`): no quote, space or `..`. */
export const isHostPath = (path: string): boolean => /^[A-Za-z0-9._/~-]{1,300}$/.test(path) && !path.includes('..')

/** One word for a POSIX shell: single-quoted, a quote inside closed and escaped. */
export const shq = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/** A script as one `sh -c` word: a MacBook's login shell is zsh, whose globs and quoting are not the script's POSIX sh. */
export const viaSh = (script: string): string => offMuxEdge(`sh -c ${shq(script)}`)

/** The host's git on the project's bare repository, and on the grant's worktree of it. */
export const repoGit = (grant: Pick<RemoteGrant, 'repo'>): string => {
  const repo = shq(grant.repo)
  return `${stepGitEnv(repo)} git -C ${repo}`
}
export const worktreeGit = (grant: Pick<RemoteGrant, 'repo' | 'dir'>): string => {
  const dir = shq(grant.dir)
  return `${stepGitEnv(shq(grant.repo), { dir, name: shq(basename(grant.dir)) })} git -C ${dir}`
}

/**
 * git's refs are found by the repository's own `commondir`, whatever GIT_COMMON_DIR says. So the host writes one that names
 * the repository itself, which containers have read-only like the config (`containerArgs`). Put in place in one move.
 */
export const pinLine = (grant: Pick<RemoteGrant, 'repo'>): string => {
  const repo = shq(grant.repo)
  const pin = `${repo}/commondir`
  return `{ [ -f ${pin} ] && [ ! -L ${pin} ] && [ "$(cat ${pin})" = . ]; } || { { [ -f ${pin} ] || rm -rf ${pin}; } && echo . > ${repo}.$$ && mv -f ${repo}.$$ ${pin}; } || exit 125`
}

/** The directory of the host's bare repositories, slot copies and caches, relative to the remote user's home. */
const rootOf = (grant: Pick<RemoteGrant, 'root'>): string => grant.root ?? 'factory-steps'

/** A step host as a line names it. */
export const hostLabel = (name: string): string => (name === 'vps' ? 'the VPS' : name)

/** The script lines that point every docker call at the grant's endpoint on the host; none for the host's default. */
export const dockerHost = (grant: Pick<RemoteGrant, 'docker'>): string[] =>
  grant.docker === undefined ? [] : [`export DOCKER_HOST=${shq(grant.docker)}`]

/** The platform words of a docker build or run; none for the host's own. */
export const platformArgs = (grant: Pick<RemoteGrant, 'platform'>): string[] =>
  grant.platform === undefined ? [] : [`--platform ${grant.platform}`]

/**
 * The volumes of a grant that says `volumes`: the copy as its label names it (`<project>/<n>`) and the volume of its
 * `node_modules`, one per platform, so another platform's native binaries are never met.
 */
function volumesOf(grant: RemoteGrant): { copy: string; modules: string } | null {
  if (grant.volumes !== true) return null
  const copy = grant.dir.slice(rootOf(grant).length + 1)
  const platform = grant.platform?.replace('/', '-') ?? 'native'
  return { copy, modules: `factory-modules.${copy.replaceAll(/[^A-Za-z0-9_.-]/g, '.')}.${platform}` }
}

/**
 * Before the containers of such a grant: both volumes made (a second `create` changes nothing) and given to the user the
 * containers run as, since a new volume belongs to root. The mountpoint is made first, so docker's root does not make it.
 */
export function volumeLines(grant: RemoteGrant, image: string): string[] {
  const volumes = volumesOf(grant)
  if (volumes === null) return []
  const { copy, modules } = volumes
  const own = [
    'docker run --rm',
    ...platformArgs(grant),
    `--network none --user 0:0 -v ${STEP_CACHE_VOLUME}:/own/cache -v ${modules}:/own/modules`,
    `--entrypoint chown ${image} "$(id -u):$(id -g)" /own/cache /own/modules`,
  ].join(' ')
  return [
    `mkdir -p ${shq(grant.dir)}/node_modules || exit 125`,
    `docker volume create ${STEP_CACHE_VOLUME} >/dev/null && docker volume create --label ${shq(`${STEP_COPY_LABEL}=${copy}`)} ${modules} >/dev/null || exit 125`,
    `${own} || exit 125`,
  ]
}

/**
 * A passwd entry for the user the containers run as, whose uid the image may lack (the MacBook's 502): `initdb` looks its
 * user up and starts no cluster without one. The image's own /etc/passwd, that line added where the uid has none, kept in
 * the run directory and mounted over the image's.
 */
export function passwdLines(grant: RemoteGrant, image: string): string[] {
  const file = `${shq(grant.dir)}.run/passwd`
  const read = ['docker run --rm', ...platformArgs(grant), `--network none --entrypoint cat ${image} /etc/passwd`]
  return [
    `${read.join(' ')} > ${file} || exit 125`,
    `grep -q "^[^:]*:[^:]*:$(id -u):" ${file} || echo "factory-step:x:$(id -u):$(id -g)::/tmp:/bin/sh" >> ${file} || exit 125`,
  ]
}

/** The caller's environment that reaches the step: what changes how tools print, never a token or a secret. */
const PASSED_ENV = ['TERM', 'NO_COLOR', 'FORCE_COLOR', 'LANG', 'LC_ALL', 'TZ', 'FACTORY_STEP_SHARD'] as const

/** The cgroup slice every step container runs under: the host's own pressure is read without the steps' (`system.slice`). */
const STEP_SLICE = 'factory-steps.slice'

/** The version of `"packageManager": "bun@1.4.3"` in the repo's package.json; null when it names no bun. */
export function bunOfPackage(packageJson: string): string | null {
  try {
    const manager = (JSON.parse(packageJson) as { packageManager?: unknown }).packageManager
    const match = typeof manager === 'string' ? /^bun@(\d+\.\d+\.\d+)/.exec(manager) : null
    return match?.[1] ?? null
  } catch {
    return null
  }
}

/** The bun the repo at `root` names in its package.json; null when there is no repo, no readable package.json or it names none. */
export function repoBunOf(root: string | null): string | null {
  if (root === null) return null
  try {
    return bunOfPackage(readFileSync(join(root, 'package.json'), 'utf8'))
  } catch {
    return null
  }
}

/**
 * Takes `stamp` and waits out its clock tick. `find -newer` is strict, and a coarse-tick clock (Linux stamps mtime on a
 * jiffy) gives a write in the stamp's own tick the stamp's mtime, so it would not be listed (477 of 500 missed on Linux
 * 6.8, 2026-12-26). A probe made after the stamp is newer once the tick has moved on, and every later write is too.
 * Bounded: a clock that never moves ends the wait after 1000 probes.
 */
export function stampLine(stamp: string): string {
  return `: > ${stamp}; ticks=0; until [ -n "$(: > ${stamp}.tick; find ${stamp}.tick -newer ${stamp})" ] || [ $ticks -ge 1000 ]; do ticks=$((ticks+1)); done`
}

/**
 * The files of the worktree written since `stamp`, as words for a shell standing in its root: not the install's
 * `node_modules`, git's own files or what tools cache. What the step returns is copied back, so it is no file missed.
 */
export function wroteFind(returns: readonly string[], stamp: string): string {
  const returned = returns.map((path) => ` -o -path ./${path}`).join('')
  return `find . \\( -name node_modules -o -name .git -o -name .cache -o -name .turbo${returned} \\) -prune -o -type f -newer ${stamp} ! -name '*.tsbuildinfo' ! -name .eslintcache -print 2>/dev/null | head -n 21`
}

/** A crashed child leaves no core file in the worktree, where the copy back would take it for a file the step wrote. */
export const NO_CORE_DUMP = 'ulimit -c 0'

/**
 * The shell the step's container runs: a sampler of the cgroup's anonymous memory (the RSS the mini measures, not the page
 * cache `memory.peak` counts), the step, and its CPU time at the end.
 */
function stepWrapper(returns: readonly string[]): string {
  return [
    FLUSH_ON_EXIT,
    'root=$PWD',
    'cd "$FACTORY_STEP_CWD" || exit 125',
    NO_CORE_DUMP,
    // a mark in the run directory: what the step writes after it is what a step host does not return (`wrote`)
    stampLine('/factory/stamp'),
    "( m=0; while :; do a=$(awk '/^anon /{print $2}' /sys/fs/cgroup/memory.stat 2>/dev/null)",
    '  if [ -n "$a" ] && [ "$a" -gt "$m" ]; then m=$a; echo "$m" > /factory/anon; fi; sleep 1; done ) &',
    's=$!',
    // the caller's evidence that the command was reached, cut out of the stream again (`cutStartMark`)
    `echo ${shq(STEP_STARTED_MARK)} >&2`,
    '"$@"',
    'rc=$?',
    'kill "$s" 2>/dev/null',
    // the files the step wrote in the worktree
    `(cd "$root" && ${wroteFind(returns, '/factory/stamp')} > /factory/wrote)`,
    "awk '/^usage_usec /{print $2}' /sys/fs/cgroup/cpu.stat > /factory/cpu 2>/dev/null",
    // a child the memory ceiling killed ends a `make` with exit 2, as a red does: the cgroup's count says which it was
    "awk '/^oom_kill /{print $2}' /sys/fs/cgroup/memory.events > /factory/oom 2>/dev/null",
    'exit "$rc"',
  ].join('\n')
}

/**
 * Where the install container writes. bun hardlinks from its cache into `node_modules` only inside one mount, and copies
 * across two (a new copy of basalt-ui: 1.5 s and 0.2 GiB linked, 10 s and 1.5 GiB copied, 2026-12-04), so the install runs
 * with the whole step directory mounted once: the slot's copy and the cache are both below it. A host with volumes keeps
 * both in volumes of their own, two mounts however they are named. Later words win over the shared ones.
 */
export function installMounts(grant: RemoteGrant): string[] {
  if (grant.volumes === true) return []
  const root = rootOf(grant)
  return [
    `-v "$HOME"/${shq(root)}:/steps`,
    '-e BUN_INSTALL_CACHE_DIR=/steps/.cache/bun',
    `-w ${shq(`/steps/${grant.dir.slice(root.length + 1)}`)}`,
  ]
}

/**
 * The folders below `root` with a tracked bun lockfile of their own whose packages this worktree has installed
 * (`node_modules` beside it): a step host installs those too, beside the root's, so a step finds there what it finds here.
 * One never installed here stays so there. Throws where git cannot list them.
 */
export function nestedInstalls(root: string): string[] {
  const listed = Bun.spawnSync(['git', '-C', root, 'ls-files', '-z', '--', '*/bun.lock', '*/bun.lockb'], {
    stdin: 'ignore',
  })
  if (listed.exitCode !== 0) throw new Error(`git could not list the lockfiles: ${listed.stderr.toString().trim()}`)
  const folders = listed.stdout.toString().split('\0').filter(Boolean).map(dirname)
  return [...new Set(folders)].filter((folder) => existsSync(join(root, folder, 'node_modules'))).toSorted()
}

/** Shell lines, run at the worktree's root, that install the bun lockfile there and in each of `folders`. */
export function installLoop(folders: readonly string[], failed: string): string[] {
  return [
    `for d in ${['.', ...folders].map(shq).join(' ')}; do`,
    '  [ -f "$d/bun.lock" ] || [ -f "$d/bun.lockb" ] || continue',
    `  (cd "$d" && bun install --frozen-lockfile --ignore-scripts) ${failed}`,
    'done',
  ]
}

/** The install, with the network, from the host's warm cache (`nestedInstalls`); a failure is the host's (125). */
export function installWrapper(folders: readonly string[] = []): string {
  return [
    FLUSH_ON_EXIT,
    ...installLoop(
      folders,
      '> /factory/install.log 2>&1 || { echo "factory: bun install failed on the step host ($d):" >&2; tail -n 20 /factory/install.log >&2; exit 125; }',
    ),
  ].join('\n')
}

/**
 * The words every container of a step or a box shares, after `docker run --name …`: the slot's mounts, user, caches,
 * ceiling and priority. `name` is what only its owner knows: the labels.
 */
export function containerArgs(input: { grant: RemoteGrant; root: string; name: readonly string[] }): string[] {
  const { grant } = input
  const dir = shq(grant.dir)
  const repo = shq(grant.repo)
  const volumes = volumesOf(grant)
  return [
    '--rm --init',
    ...platformArgs(grant),
    `--cgroup-parent ${STEP_SLICE}`,
    ...input.name,
    '--cpu-shares 2 --oom-score-adj 1000',
    `--memory ${grant.memoryMib}m --memory-swap ${grant.memoryMib}m --pids-limit 4096`,
    '--cap-drop ALL --security-opt no-new-privileges',
    '--user "$(id -u):$(id -g)"',
    // CI=true stays although the step may be a lead's local check: repos' tools rely on it here (docs/project.md `steps`)
    '-e HOME=/tmp -e CI=true -e BUN_INSTALL_CACHE_DIR=/cache/bun',
    // the mounts are owned by the host user, not the container's: git names the worktree, its bare repository and the
    // worktree's admin directory in it (`worktrees/<folder>`) as safe, or it refuses them as dubious
    `-e GIT_CONFIG_COUNT=3 -e GIT_CONFIG_KEY_0=safe.directory -e ${shq(`GIT_CONFIG_VALUE_0=${input.root}`)}`,
    `-e GIT_CONFIG_KEY_1=safe.directory -e "GIT_CONFIG_VALUE_1=$HOME"/${repo}`,
    `-e GIT_CONFIG_KEY_2=safe.directory -e "GIT_CONFIG_VALUE_2=$HOME"/${shq(`${grant.repo}/worktrees/${basename(grant.dir)}`)}`,
    `-v "$HOME"/${dir}:${shq(input.root)}`,
    // the worktree's `.git` names its gitdir in the bare repository by the host's absolute path: mounted there, git works
    `-v "$HOME"/${repo}:"$HOME"/${repo}`,
    // its config and `commondir` are the host's, and what a step's own install writes as hooks (lefthook) lives as long as its container;
    // `exec`, or git skips them
    `-v "$HOME"/${repo}/config:"$HOME"/${repo}/config:ro -v "$HOME"/${repo}/commondir:"$HOME"/${repo}/commondir:ro`,
    `--tmpfs "$HOME"/${repo}/hooks:mode=1777,exec`,
    `-v "$HOME"/${dir}.run:/factory`,
    `-v "$HOME"/${dir}.run/passwd:/etc/passwd:ro`,
    ...(volumes === null
      ? [`-v "$HOME"/${shq(`${rootOf(grant)}/.cache`)}:/cache`]
      : [`-v ${STEP_CACHE_VOLUME}:/cache`, `-v ${volumes.modules}:${shq(`${input.root}/node_modules`)}`]),
    `-w ${shq(input.root)}`,
  ]
}

/** A value as make's command line takes it: make expands a `$` there, and doubled it arrives as it was. */
export const makeValue = (value: string): string => value.replaceAll('$', () => '$$')

/**
 * What of the caller's environment and variables reaches the step, on either path: the printing settings, the variables
 * the step names (make's own command-line assignments where the command is make, which beat a Makefile's, else the
 * container's environment).
 */
export function stepWords(input: {
  grant: RemoteGrant
  command: readonly string[]
  env: Readonly<Record<string, string | undefined>>
}): { passed: [string, string][]; exported: [string, string][]; assigned: string[] } {
  const passed = PASSED_ENV.flatMap((key): [string, string][] => {
    const value = input.env[key]
    return value === undefined ? [] : [[key, value]]
  })
  const viaMake = basename(input.command[0] ?? '') === 'make'
  // a name the command assigns itself (`make test UI_SWEEP=1`) keeps the command's value: appended after it, the caller's would win
  const typed = new Set(
    viaMake
      ? input.command.flatMap((word) => {
          const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(word)
          return match ? [match[1]] : []
        })
      : [],
  )
  const named = (input.grant.vars ?? []).flatMap((key): [string, string][] => {
    const value = input.env[key]
    return value === undefined || typed.has(key) ? [] : [[key, value]]
  })
  const assigned = viaMake ? named.map(([key, value]) => `${key}=${makeValue(value)}`) : []
  return { passed, exported: viaMake ? [] : named, assigned }
}

/**
 * The line the step host runs over ssh: the slot's worktree checked out at the snapshot, the install, then the step's
 * container with its caps and labels (the server's probe removes one whose slot is gone), both removed whatever ends the
 * ssh session. Each part's time goes to `<dir>.run/phases` (`parsePhases`).
 */
export function remoteScript(input: {
  id: string
  grant: RemoteGrant
  sha: string
  image: string
  root: string
  cwd: string
  command: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  /** `nestedInstalls` of the worktree */
  folders?: readonly string[]
}): string {
  const { id, grant } = input
  const name = containerName(id)
  const dir = shq(grant.dir)
  const words = stepWords(input)
  const pair = ([key, value]: readonly [string, string]): string[] => ['-e', shq(`${key}=${value}`)]
  const passed = words.passed.flatMap(pair)
  const exported = words.exported.flatMap(pair)
  const assigned = words.assigned.map(shq)
  const volumes = volumesOf(grant)
  const common = containerArgs({
    grant,
    root: input.root,
    name: [`--label factory.step=${shq(id)}`, '--label factory.started="$(date +%s)"'],
  })
  const install = [
    'docker run',
    `--name ${name}-install`,
    ...common,
    ...installMounts(grant),
    input.image,
    'sh -c',
    shq(installWrapper(input.folders)),
  ].join(' ')
  const step = [
    'docker run',
    `--name ${name}`,
    ...common,
    grant.network ? '' : '--network none',
    `-e FACTORY_SLOT_ACTIVE=1 -e FACTORY_JUNIT_DIR=/factory/junit`,
    `-e FACTORY_STEP_CORES=${grant.cores} -e FACTORY_STEP_MEM_MIB=${grant.memoryMib}`,
    `-e FACTORY_STEP_CWD=${shq(input.cwd)}`,
    ...passed,
    ...exported,
    input.image,
    'sh -c',
    shq(stepWrapper(grant.returns ?? [])),
    'sh',
    ...input.command.map(shq),
    ...assigned,
  ]
    .filter((part) => part !== '')
    .join(' ')
  // the platform whose install the slot's copy holds: another platform's node_modules (native binaries) is not kept
  const platform = shq(grant.platform ?? '')
  const installedFor = shq(`${grant.repo}/factory-platform-${basename(grant.dir)}`)
  const clean = `${worktreeGit(grant)} clean -q -fdx`
  const phases = `${dir}.run/phases`
  return [
    // first, so every exit flushes the session's cgroup, and a container still running (an aborted run) is flushed before it
    // is force-removed, which ends it without its own flush; the slot id is the CLI's own `<pid>-<uuid>` (`isStepId`): safe
    // inside the trap's quotes
    `trap 'sync; docker rm -f ${name}-install ${name} >/dev/null 2>&1; ${stepGitEnv(grant.repo)} git -C "$HOME"/${grant.repo} update-ref -d refs/steps/${id} 2>/dev/null; ${stepGitEnv(grant.repo)} git -C "$HOME"/${grant.repo} update-ref -d refs/steps/${id}-green 2>/dev/null; sync' EXIT HUP INT TERM`,
    'cd "$HOME" || exit 125',
    ...dockerHost(grant),
    `rm -rf ${dir}.run && mkdir -p ${dir}.run/junit || exit 125`,
    // milliseconds by perl, which both hosts have: the MacBook's `date` knows no %N
    `ms() { perl -MTime::HiRes=time -e 'printf "%.0f", time * 1000' 2>/dev/null || echo 0; }`,
    `phase() { now=$(ms); echo "$1 $((now - at))" >> ${phases}; at=$now; }`,
    'at=$(ms)',
    `if [ -e ${dir}/.git ]; then ${worktreeGit(grant)} checkout -q -f --detach ${input.sha} && if [ "$(cat ${installedFor} 2>/dev/null)" = ${platform} ]; then copy=kept; ${clean} -e node_modules; else copy=platform; ${clean}; fi`,
    `else copy=new; add() { ${repoGit(grant)} worktree add -f -f -q --detach "$HOME"/${dir} ${input.sha}; }; add || { sleep 1; rm -rf ${dir}; add; } || { sleep 2; rm -rf ${dir}; add; }; fi || exit 125`,
    `printf %s ${platform} > ${installedFor} || exit 125`,
    `echo "copy $copy" >> ${phases}`,
    'phase checkout',
    ...volumeLines(grant, input.image),
    ...passwdLines(grant, input.image),
    // a mark of its own: a volume host's install would read slower than it is
    ...(volumes === null ? [] : ['phase volumes']),
    `${install} || exit 125`,
    'phase install',
    step,
    'rc=$?',
    'phase step',
    'exit "$rc"',
  ].join('\n')
}

/**
 * No repository on the step host packs itself. git runs maintenance after a push (and after a step's own commit), which
 * replaces packs while another slot's container reads them through the multi-pack-index, over a mount that does not keep
 * a removed file: a green step then printed `error: packfile … index unavailable` many times (issue 10483). The trim
 * packs instead, with no step running (`adapters/remote/trim.ts`).
 */
export const NO_AUTO_PACK = ['receive.autogc false', 'gc.auto 0', 'maintenance.auto false']

const BUILDING_IMAGE = 'building the step image'

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`

/** The line a run says once the worktree is on the host, with what the time was made of. */
export const reachedLine = (ms: number, parts: readonly string[]): string =>
  `factory: the worktree reached the step host in ${seconds(ms)}${parts.length === 0 ? '' : ` (${parts.join(', ')})`}\n`

/** The host made ready, named for the image build where `prepareScript` said it built one. */
export const preparePart = (ms: number, stderr: string): string =>
  `${stderr.includes(BUILDING_IMAGE) ? 'image build' : 'host setup'} ${seconds(ms)}`

/** The push, with what it sent as git's progress counted it: a first push to a host sends the whole history. */
export function pushPart(ms: number, stderr: string): string {
  const size = [...stderr.matchAll(/Writing objects: 100% \(\d+\/\d+\), ([\d.]+ (?:bytes|[KMG]iB))/g)].at(-1)?.[1]
  return `push${size === undefined ? '' : ` of ${size}`} ${seconds(ms)}`
}

/** Before the snapshot travels: the project's bare repository, the cache directory and the image (built once per tag). */
export function prepareScript(input: { grant: RemoteGrant; tag: string; bun: string }): string {
  const { grant } = input
  const repo = shq(grant.repo)
  return [
    'cd "$HOME" || exit 125',
    ...dockerHost(grant),
    `mkdir -p ${shq(grant.volumes === true ? rootOf(grant) : `${rootOf(grant)}/.cache`)} && { [ -f ${repo}/config ] || if [ -d ${repo} ]; then git init -q --bare ${repo}; else git init -q --bare ${repo}.$$ && mv ${repo}.$$ ${repo} && rm -rf ${repo}/*.git.$$; fi || [ -f ${repo}/config ]; } || exit 125`,
    pinLine(grant),
    // written once: a second slot preparing the same repository would meet the config's lock
    ...NO_AUTO_PACK.map((setting) => {
      const [key, value] = setting.split(' ')
      return `[ "$(${repoGit(grant)} config ${key})" = ${value} ] || ${repoGit(grant)} config ${setting} || :`
    }),
    // the image's last use, which docker does not keep: the retention removes one nothing touched lately
    `mkdir -p ${shq(`${rootOf(grant)}/.images`)} && touch ${shq(`${rootOf(grant)}/.images/${input.tag.slice(input.tag.indexOf(':') + 1)}`)}`,
    `docker image inspect ${input.tag} >/dev/null 2>&1 && exit 0`,
    `echo "factory: ${BUILDING_IMAGE} ${input.tag} on the step host (once)" >&2`,
    // the label is what the host's daily image prune may be told to keep (`docker image prune --filter label!=factory.image`)
    [
      'docker build -q',
      ...platformArgs(grant),
      `-t ${input.tag} --label factory.image=step --build-arg BUN=${shq(input.bun)} - >/dev/null`,
    ].join(' '),
  ].join('\n')
}

/** Whether the host is gone after a step: its ssh did not answer (255), or it answered with a docker that does not (`up` 0). */
export const hostGone = (after: { code: number; up: string }): boolean => after.code === 255 || after.up.trim() === '0'

/** A full disk or quota as a run says it: the host's fault, whatever the step's exit. */
const DISK_FULL = /\bENOSPC\b|no space left on device|\bEDQUOT\b/i

/** A runner's line that names a test: its name may carry any of those words, and says nothing of the host. */
const TEST_LINE = /^\s*(?:\((?:pass|fail|skip|todo)\)|[✓✗✘✖×↓»])/

const saysDiskFull = (line: string): boolean => {
  const plain = Bun.stripANSI(line)
  return DISK_FULL.test(plain) && !TEST_LINE.test(plain)
}

/** Whether a red off the mini says the host had no disk left (`full` is what `tee` saw in the whole stream). */
export const ranOutOfDisk = (run: { exitCode: number; output: readonly string[]; full?: boolean }): boolean =>
  run.exitCode !== 0 && (run.full === true || run.output.some(saysDiskFull))

/**
 * A process the step could not start for want of memory (ENOMEM), as oxlint, node, bun and Go word it: the host's fault.
 * The step's own heap or ceiling running out is not this: it ends in a kill, never in a spawn that fails.
 */
const SPAWN_NO_MEMORY =
  /(?:spawn|fork\/exec)[^\n]*(?:\bENOMEM\b|cannot allocate memory)|(?:\bENOMEM\b|cannot allocate memory)[^\n]*(?:spawn|fork)/i

const saysSpawnNoMemory = (line: string): boolean => {
  const plain = Bun.stripANSI(line)
  return SPAWN_NO_MEMORY.test(plain) && !TEST_LINE.test(plain)
}

/** What `tee` saw of the host's faults anywhere in a run's stream. */
export type HostFaultsSeen = { full: boolean; noMemory: boolean; lacking: boolean }

/** Whether a red off the mini says a process could not be spawned for want of memory (`noMemory`: seen by `tee`). */
export const ranOutOfSpawnMemory = (run: {
  exitCode: number
  output: readonly string[]
  noMemory?: boolean
}): boolean => run.exitCode !== 0 && (run.noMemory === true || run.output.some(saysSpawnNoMemory))

/** Vitest's browser mode when the browser it started never called back: an unhandled error, with no test run. */
const NO_BROWSER_SESSION = /Failed to connect to the browser session "[^"]*" \[[^\]]*\] within the timeout/

/** A line of a test that failed, or Vitest's count of them, also behind a workspace runner's prefix. */
const TEST_FAILED = /(?:^|\s)(?:\(fail\)|[✗✘✖×])\s|\bTests\s+\d+ failed\b/

/**
 * Whether a red off the mini is only a browser that did not start there: the host's fault. A run in which any test failed
 * is the step's red, whatever else it says.
 */
export function browserNeverStarted(run: {
  exitCode: number
  output: readonly string[]
  failedFiles: readonly string[]
  tests?: readonly TestResult[]
}): boolean {
  if (run.exitCode === 0 || run.failedFiles.length > 0) return false
  if (run.tests?.some((test) => test.status === 'fail')) return false
  const plain = run.output.map((line) => Bun.stripANSI(line))
  if (plain.some((line) => TEST_FAILED.test(line))) return false
  return plain.some((line) => NO_BROWSER_SESSION.test(line) && !TEST_LINE.test(line))
}

/** Exit codes that are the host's failure, not the step's: ssh's own (255) and docker's or the setup's (125 to 127). */
export const isHostFailure = (code: number): boolean => code === 255 || (code >= 125 && code <= 127)

/** The exit codes of a command that could not start: found but not runnable (126), or not found (127). */
const isUnstarted = (code: number): boolean => code === 126 || code === 127

/** make's own line for a recipe whose command could not start: make then exits 2, not 126 or 127. An ignored one is left. */
const RECIPE_UNSTARTED = /^g?make(?:\[\d+\])?: \*\*\* \[.*\] Error 12[67]$/

/** make's exit code for a failed recipe, and dash's for a script it cannot open. */
const EXIT_MAKE_FAILED = 2

/** dash saying it cannot open the script it was started with (line 0 is the invocation itself). */
const CANNOT_OPEN = /^(?:\S*\/)?(?:sh|dash): 0: (?:cannot open|Can't open) /

/**
 * Whether a red off the mini is a placement fault: the command never started there, so it says nothing about the step.
 * By its exit code (126, 127: a command not found ends the run with one of them); by make's exit 2 where it names a recipe
 * that ended so (a tool the step's image has not, such as cargo); or by dash's exit 2 where its cannot-open line is all
 * the run said: a dash run that said more had started. So had one with a failing test.
 */
export function couldNotStart(input: {
  exitCode: number
  output: readonly string[]
  tests: readonly TestResult[]
}): boolean {
  if (input.tests.some((test) => test.status === 'fail')) return false
  if (isUnstarted(input.exitCode)) return true
  if (input.exitCode !== EXIT_MAKE_FAILED) return false
  const said = input.output.map((line) => Bun.stripANSI(line).trim()).filter((line) => line !== '')
  if (said.some((line) => RECIPE_UNSTARTED.test(line))) return true
  return said.length === 1 && CANNOT_OPEN.test(said[0] ?? '')
}

/**
 * A name lookup with no resolver to ask, as node, bun, curl, git and the C library word it, or a browser with no network at
 * all (Chromium). Not node's `ENOTFOUND`: a resolver answered it, and tests print it on purpose.
 */
const NO_NAME_LOOKUP =
  /getaddrinfo EAI_AGAIN|DNSResolveFailed downloading|Could not resolve host|Temporary failure in name resolution|net::ERR_INTERNET_DISCONNECTED/

/**
 * Bun's lines for dependencies it did not get: a download that failed (not a 404, which the lockfile or the code asks for
 * wrongly) or a package nothing installed (a step host installs the lockfiles of `nestedInstalls` and the root's).
 */
const NOT_INSTALLED =
  /^error: (?:\w+ downloading (?:tarball|package manifest) |GET \S+ - (?:429|5\d\d)\b|Cannot find package ['"])/

const saysLacking = (output: readonly string[]): boolean =>
  offlineLine(output) !== null || output.some((line) => NOT_INSTALLED.test(Bun.stripANSI(line).trim()))

/** Whether a run says a dependency did not reach it: a name not looked up, or a package not downloaded or installed (`lacking`: seen by `tee`). */
export const lacksDependency = (run: { output: readonly string[]; lacking?: boolean }): boolean =>
  run.lacking === true || saysLacking(run.output)

/**
 * The first output line of a red step that says a name could not be looked up, else null. In a container with no network
 * (a step without `needs: [network]`) it means the step needs one: a download, a call to a running host.
 */
export function offlineLine(output: readonly string[]): string | null {
  const line = output.map((text) => Bun.stripANSI(text).trim()).find((text) => NO_NAME_LOOKUP.test(text))
  return line === undefined ? null : line.slice(0, 600)
}

/** Exit codes a host gives a step it failed itself: docker (125) and the kill at the memory ceiling (137). */
const HOSTS_OWN_EXITS = new Set([125, 137])

/**
 * Whether a red off the mini looks like the host's fault (offline, a dependency not installed, a full disk, out of memory,
 * docker): such a red is run again on the mini however often the host's reds have proven true, no second host confirms it,
 * and a red there too teaches no trust.
 */
export const looksLikeHostsRed = (run: {
  exitCode: number
  output: readonly string[]
  full?: boolean
  oomKilled?: boolean
  lacking?: boolean
}): boolean => HOSTS_OWN_EXITS.has(run.exitCode) || run.oomKilled === true || ranOutOfDisk(run) || lacksDependency(run)

/**
 * What the red of a step run off the mini records. A step the project did not declare remote, in a container with no
 * network, that could not look up a name needs one: its record names no test or file (they say nothing about the step,
 * so none counts towards a repeat) and holds the step on the mini at once. Any other red is `disagreementOf`.
 */
export function redOf(
  input: Parameters<typeof disagreementOf>[0] & { learned: boolean; network: boolean },
): StepDisagreement {
  const offline = input.learned && !input.network ? offlineLine(input.output) : null
  return offline === null ? disagreementOf(input) : { tests: [], tail: offline, offline }
}

const URL_AUTHORITY = /\b(?:https?|wss?):\/\/([^/\s'"?#)`;]+)/g
const LOOPBACK = /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\])(?::|$)/

/**
 * The first URL of a host other than this one that the command names, else null: a step off the mini has no network, so a
 * run against a live host (`E2E_BASE_URL=https://…`) cannot pass there. A host or port from a variable is not judged.
 */
export function remoteUrl(command: readonly string[]): string | null {
  for (const argument of command) {
    for (const [url, authority = ''] of argument.matchAll(URL_AUTHORITY)) {
      const host = authority.slice(authority.lastIndexOf('@') + 1)
      // the reason is stored and shown: never the user or password a URL carries
      if (!host.startsWith('$') && !LOOPBACK.test(host)) return url.replace(authority, () => host)
    }
  }
  return null
}

const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/s
const SHELL_PROGRAM = /(^|\/)(sh|bash|zsh)$/
/** A shell's flag that takes its script as the next word: `-c`, also bundled (`-lc`, `-cl`). */
const SCRIPT_FLAG = /^-[a-z]*c[a-z]*$/
/** What reads a secret when it stands as a program, by its name or a path. */
const SECRET_PROGRAM = /^(?:.*\/)?(?:op|secrets-run)$/
/** `env`, `NAME=value` and a nested shell's `-c` in front of a program, then the program's word. */
const LINE_PROGRAM =
  /^\s*(?:(?:env|[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"']*))\s+|(?:[^\s=]*\/)?(?:sh|bash|zsh)(?:\s+(?:-[\w-]+|pipefail))*?\s+-[a-z]*c[a-z]*\s+["']?)*([^\s<>"']+)/
const COMMAND_BREAK = /&&|\|\||[;|&(`\n)]/

/**
 * Whether the command reads a secret, judged by its own text: an `op://` reference in any argument, or `op` or
 * `secrets-run` where a program stands, in the command itself or in a shell's `-c` line. What a script or a Makefile
 * calls inside is not read.
 */
export function namesSecret(command: readonly string[]): boolean {
  if (command.some((argument) => argument.includes('op://'))) return true
  const program = command.find((word) => word !== 'env' && !ASSIGNMENT.test(word))
  if (program !== undefined && SECRET_PROGRAM.test(program)) return true
  // other options may stand between the shell and its `-c` (`bash -o pipefail -c`)
  const lines = command.flatMap((word, shell) => {
    if (!SHELL_PROGRAM.test(word)) return []
    const flag = command.findIndex((other, i) => i > shell && SCRIPT_FLAG.test(other))
    return flag === -1 ? [] : (command[flag + 1] ?? [])
  })
  return lines
    .flatMap((line) => line.split(COMMAND_BREAK))
    .some((part) => SECRET_PROGRAM.test(LINE_PROGRAM.exec(part)?.[1] ?? ''))
}
/** Anything a shell would do more with than split words: such a line is not read as one make call. */
const SHELL_SYNTAX = /[;|&<>$`'"\\()\n]/

/** Make's own flags a step's recipe adds, which change neither what runs nor its values: left out of the call. */
const QUIET_MAKE_FLAG = /^(-s|--silent|--no-print-directory)$/

/**
 * The one `make` call a command is, past an `env A=b` prefix and a plain `sh -c` line (how the test-slot hook wraps a
 * typed command), with the variables set in front of it. Null: it is something else.
 */
export function makeCommandOf(command: readonly string[]): { args: string[]; env: Record<string, string> } | null {
  const env: Record<string, string> = {}
  const assign = (words: string[]): string[] => {
    let i = 0
    for (let match = ASSIGNMENT.exec(words[0] ?? ''); match; match = ASSIGNMENT.exec(words[++i] ?? ''))
      env[match[1] as string] = match[2] as string
    return words.slice(i)
  }
  let words = [...command]
  if (words[0] === 'env') words = assign(words.slice(1))
  const [shell = '', flag, line] = words
  if (SHELL_PROGRAM.test(shell) && flag === '-c' && words.length === 3 && line && !SHELL_SYNTAX.test(line))
    words = assign(line.trim().split(/\s+/))
  const [program, ...rest] = words
  const args = rest.filter((word) => !QUIET_MAKE_FLAG.test(word))
  return program === 'make' && args.every((word) => !word.startsWith('-')) ? { args, env } : null
}

/** A recipe line that only prints: a URL in it is text, not a host the step reaches. */
const PRINT_LINE = /^\s*(echo|printf)\s(?!.*\$\()[^;|&`]*$/
/** A shell variable in a recipe, filled from the environment the step would run with. */
const SHELL_VARIABLE = /\$\{?([A-Za-z_]\w*)\}?/g
const DRY_RUN_MS = 10_000

/**
 * The lines a `make` call would run, its variables filled in. Read off `make -n`, with `true` as make's shell so that no
 * recipe line runs (make runs a `$(MAKE)` line even in a dry run); make still expands the Makefile's own `$(shell …)`
 * while it reads it, as in the run itself. Not `whole`: make failed or ran out of time, so more may run than it printed.
 * A command that is no make call has no lines to miss.
 */
export async function makeLines(
  command: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ lines: string[]; whole: boolean }> {
  const call = makeCommandOf(command)
  if (call === null) return { lines: [], whole: true }
  const runEnv = { ...env, ...call.env }
  try {
    const dry = Bun.spawn(['make', '-n', 'SHELL=/usr/bin/true', ...call.args], {
      cwd,
      env: runEnv,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      timeout: DRY_RUN_MS,
    })
    const lines = (await new Response(dry.stdout).text())
      .split('\n')
      .filter((line) => !PRINT_LINE.test(line))
      .map((line) => line.replace(SHELL_VARIABLE, (text, name: string) => runEnv[name] ?? text))
    return { lines, whole: (await dry.exited) === 0 }
  } catch {
    return { lines: [], whole: false }
  }
}

/**
 * What separates the words inside one argument: a shell line given to `sh -c`, `--out=<path>`, a `PATH`-like list. `(`
 * does, so a path that opens a `$(` is found.
 */
const WORD_BREAKS = /[\s=:;|&<>,(]+/

/**
 * The quotes of a word, wherever they stand: `'<root>'/x` is one path. A `)` at its end closes a `$(`; inside it breaks
 * nothing, so in `$(pwd)/x` or `"$DIR"/x` the `/x` is no path of its own.
 */
const QUOTES = /\\?['"`]/g

/** The absolute paths an argument names: its words that begin with one `/` (a short option or a `:-` default may be in front). */
const absolutePathsIn = (argument: string): string[] =>
  argument
    .split(WORD_BREAKS)
    .map((word) =>
      word
        .replace(QUOTES, '')
        .replace(/\)+$/, '')
        .replace(/^-[A-Za-z]?(?=\/)/, ''),
    )
    .filter((word) => /^\/[^/]/.test(word) && !word.startsWith('/dev/'))

/** make as this host's own Makefiles name it in `$(MAKE)`: Xcode's, the system's or Homebrew's. */
const MAKE_PATH =
  /(?<![^\s=;|&<>,('"`])\/(?:(?:Applications|Library\/Developer)\/[^\s'"]*\/usr\/bin|usr\/bin|bin|usr\/local\/bin|opt\/homebrew\/bin|opt\/homebrew\/opt\/make\/libexec\/gnubin)\/g?make(?![^\s;|&<>,)'"`])/g

/** The command as another host can run it: this host's make by its name, which every step image has on its PATH. */
export const portableCommand = (command: readonly string[]): string[] =>
  command.map((argument) => argument.replace(MAKE_PATH, 'make'))

/**
 * A shell named by its path as a word of its own (`env … /bin/zsh -c '<command>'`, how the test-slot hook wraps what an
 * agent typed) is bash off the mini: the step image has no zsh, and a red there runs again on the mini, whose answer counts.
 */
export const portableShell = (command: readonly string[]): string[] =>
  command.map((argument) => (/^\/(usr\/)?bin\/(zsh|bash|sh)$/.test(argument) ? 'bash' : argument))

/** Whether any argument names an absolute path at all: only then is the worktree's root worth asking git for. */
export const namesAbsolutePath = (command: readonly string[]): boolean =>
  command.some((argument) => absolutePathsIn(argument).length > 0)

/**
 * The first absolute path the command names outside the worktree at `root` (`/dev/` aside, which every host has): only the
 * worktree travels, so such a command runs on the mini. Null: it names none. A null `root` puts every path outside.
 * A word with neither itself nor its first folder on this host is a route or a pattern (`/finance`, `/^##`), no path.
 */
export function pathOutside(command: readonly string[], root: string | null): string | null {
  for (const path of command.flatMap(absolutePathsIn)) {
    const full = resolve(path)
    if (!existsSync(full) && !existsSync(`/${full.split('/')[1]}`)) continue
    if (root === null || (full !== root && !full.startsWith(`${root}/`))) return path
  }
  return null
}

/** The ssh options of every call: no prompt, a short connect timeout, one shared connection per target. */
export const sshOptions = (): string[] => [
  '-o',
  'BatchMode=yes',
  '-o',
  'ConnectTimeout=5',
  '-o',
  'ControlMaster=auto',
  '-o',
  'ControlPath=/tmp/factory-ssh-%C',
  '-o',
  'ControlPersist=120',
  // a MacBook that sleeps or leaves mid-step drops its end without a word: three missed beats end the ssh (255), and the step goes back to the line
  '-o',
  'ServerAliveInterval=10',
  '-o',
  'ServerAliveCountMax=3',
]

/** The anonymous-memory peak (bytes) and CPU time (µs) the container left, as MiB and seconds. */
export function parseStats(anon: string, cpu: string): { peakRssMib: number | null; cpuSeconds: number | null } {
  const bytes = Number(anon.trim())
  const usec = Number(cpu.trim())
  return {
    peakRssMib: anon.trim() !== '' && Number.isFinite(bytes) ? Math.round(bytes / 1024 / 1024) : null,
    cpuSeconds: cpu.trim() !== '' && Number.isFinite(usec) ? Math.round(usec / 1000) / 1000 : null,
  }
}

/** The words of `<dir>.run/phases` (`copy <how>`, then `<phase> <ms>`) as the host's part of the timings. */
export function parsePhases(marks: string): StepPhases {
  const words = marks.trim().split(/\s+/)
  const phases: StepPhases = {}
  for (let i = 0; i + 1 < words.length; i += 2) {
    const [name, value] = [words[i], words[i + 1] ?? '']
    if (name === 'copy') {
      if (value === 'new' || value === 'platform' || value === 'kept') phases.copy = value
    } else if (
      /^\d+$/.test(value) &&
      (name === 'checkout' || name === 'volumes' || name === 'install' || name === 'step')
    )
      phases[`${name}Ms`] = Number(value)
  }
  return phases
}

export const lastLine = (text: string): string => text.trim().split('\n').at(-1) ?? ''

/** What a run that never reached its command said went wrong, in one line. */
export function startErrorOf(output: readonly string[], fallback: string): string {
  const lines = output.map((line) => Bun.stripANSI(line).trim()).filter((line) => line !== '')
  const said = lines.find((line) => /\b(error|failed to|ENOTFOUND)\b/i.test(line) && !line.startsWith('factory:'))
  return (said ?? lines.at(-1) ?? fallback).slice(0, 500)
}

/**
 * The worktree's tree as a step host gets it: a copy of the index (its stat cache spares the rehash), every change and
 * untracked file added as `.gitignore` leaves them, the `carry` paths forced in, written as a tree. Nothing is committed
 * and the real index is not touched. Null with the reason when git cannot.
 */
export async function worktreeTree(input: {
  root: string
  carry: readonly string[]
  env: Readonly<Record<string, string | undefined>>
}): Promise<{ tree: string } | { failed: string }> {
  const index = join(tmpdir(), `factory-step-index-${process.pid}-${crypto.randomUUID()}`)
  const env = { ...input.env, GIT_INDEX_FILE: index }
  const git = (args: string[]) => collect(['git', '-C', input.root, ...args], { timeoutMs: 120_000, env })
  try {
    const real = await collect(['git', '-C', input.root, 'rev-parse', '--git-path', 'index'], {
      timeoutMs: 10_000,
      env: input.env,
    })
    // relative to the root, or absolute (a linked worktree's index lives in the main repository's `.git/worktrees`)
    const realIndex = real.stdout.trim() === '' ? '' : resolve(input.root, real.stdout.trim())
    const seeded = real.code === 0 && realIndex !== '' && existsSync(realIndex)
    if (seeded) {
      await Bun.write(index, Bun.file(realIndex))
      // git trusts an entry's stat unless it is not older than its index file ("racy git"); a copy stamped now would make
      // an edit of the same size within one clock tick of the last `git add` (a coarse CI clock) read as unchanged
      const stamp = statSync(realIndex)
      utimesSync(index, stamp.atime, stamp.mtime)
    } else if ((await git(['read-tree', 'HEAD'])).code !== 0) return { failed: 'the worktree has no HEAD' }
    const added = await git(['add', '-A'])
    if (added.code !== 0) return { failed: `git add failed: ${lastLine(added.stderr)}` }
    const carried = input.carry.filter((path) => existsSync(join(input.root, path)))
    if (carried.length > 0) {
      const forced = await git(['add', '-f', '--', ...carried])
      if (forced.code !== 0) return { failed: `git add of the carried paths failed: ${lastLine(forced.stderr)}` }
    }
    const tree = await git(['write-tree'])
    if (tree.code !== 0) return { failed: `git write-tree failed: ${lastLine(tree.stderr)}` }
    return { tree: tree.stdout.trim() }
  } finally {
    await rm(index, { force: true }).catch(() => undefined)
  }
}

/**
 * The worktree as one commit that touches neither it nor its index: the tree `worktreeTree` writes, committed on top of
 * HEAD. Null with the reason when git cannot.
 */
export async function snapshot(input: {
  root: string
  carry: readonly string[]
  env: Readonly<Record<string, string | undefined>>
}): Promise<{ sha: string; tree: string } | { failed: string }> {
  const written = await worktreeTree(input)
  if ('failed' in written) return written
  const commit = await collect(
    ['git', '-C', input.root, 'commit-tree', written.tree, '-p', 'HEAD', '-m', 'factory step snapshot'],
    { timeoutMs: 120_000, env: input.env },
  )
  if (commit.code !== 0) return { failed: `git commit-tree failed: ${lastLine(commit.stderr)}` }
  return { sha: commit.stdout.trim(), tree: written.tree }
}

/**
 * `tree` with `paths` taken out: the code of a worktree apart from what a step returns into it, which the copy back and
 * the mini's run both rewrite. `tree` as it is when there is nothing to take out; null when git cannot.
 */
export async function treeWithout(input: {
  root: string
  tree: string
  paths: readonly string[]
  env: Readonly<Record<string, string | undefined>>
}): Promise<string | null> {
  if (input.paths.length === 0) return input.tree
  const index = join(tmpdir(), `factory-step-index-${process.pid}-${crypto.randomUUID()}`)
  const env = { ...input.env, GIT_INDEX_FILE: index }
  const git = (args: string[]) => collect(['git', '-C', input.root, ...args], { timeoutMs: 120_000, env })
  try {
    if ((await git(['read-tree', input.tree])).code !== 0) return null
    if ((await git(['rm', '-r', '-f', '-q', '--cached', '--ignore-unmatch', '--', ...input.paths])).code !== 0)
      return null
    const written = await git(['write-tree'])
    return written.code === 0 ? written.stdout.trim() : null
  } finally {
    await rm(index, { force: true }).catch(() => undefined)
  }
}

/** What a remote run came to. `hostFailed`: the step host, not the step, failed; the step did not finish there. */
export interface RemoteRun {
  exitCode: number
  hostFailed: boolean
  why: string | null
  peakRssMib: number | null
  cpuSeconds: number | null
  tree: string | null
  /** the last lines the step wrote, stdout and stderr in the order they came (`OUTPUT_KEPT_LINES`) */
  output: string[]
  /** the test files the whole output reports a failure under (`fileScan`) */
  failedFiles: string[]
  /** whether the step's command was reached; absent: nothing says (the caller's own failure, a host gone unread) */
  started?: boolean
  /** when the command was reached, this process's clock */
  startedAt?: number
  /** with `started` false: the host's last error, one line */
  startError?: string
  /** where the run's time went; absent when the host failed before the step */
  phases?: StepPhases
  /** the files the step wrote in its worktree (`MAX_WROTE` at most), which a step host does not return; absent: none */
  wrote?: string[]
  /** `tee` saw a spawn fail for want of memory (`ranOutOfSpawnMemory`) */
  noMemory?: boolean
  /** the memory ceiling killed a process of the step, whatever exit code it ended with */
  oomKilled?: boolean
  /** `tree` without the step's `returns` (`treeWithout`) */
  codeTree?: string | null
  /** the step's files were not copied back for their size: the step failed, and no other run is asked for */
  refused?: boolean
  /** the files a warm box's run changed outside `returns`, written or removed in the worktree */
  copied?: string[]
  /** with `hostFailed`: no other step host would do better, the step runs on the mini */
  stayHome?: boolean
}

/** The written files kept to name: more than this is "many". */
const MAX_WROTE = 20

/** The files the step left in `<run>/wrote` as the stats line carries them (tab-separated, `./` in front). */
export function parseWrote(raw: string): string[] {
  return raw
    .split('\t')
    .map((path) => path.trim().replace(/^\.\//, ''))
    .filter((path) => path !== '')
    .slice(0, MAX_WROTE)
}

/** The lines of a run's output kept to read a failure from: more than the tail stored, for the timeout a test names. */
export const OUTPUT_KEPT_LINES = 400
/** The lines of a red run's output stored when no failing test name parses: the last ones, and those around the first failure line. */
const DISAGREEMENT_TAIL_LINES = 40
const DISAGREEMENT_TAIL_CHARS = 8000
/** A line that marks a failure in a runner's output: bun's unhandled error between tests, or a failed test. */
const FAILURE_LINE = /Unhandled error|\(fail\)/
const FAILURE_LINES_BEFORE = 10
const FAILURE_LINES_AFTER = 30
const MAX_DISAGREEMENT_TESTS = 200
/** More failing files than this are named by their first ones: each can file a signal, and a run red all over is not theirs. */
const MAX_DISAGREEMENT_FILES = 5
/** What bun's JUnit and output call a failed `beforeAll` or `afterAll`: a testcase that is no test. */
const UNNAMED_TEST = '(unnamed)'
/** The line bun opens a test file's results with (`tests/a.test.ts:`), its path one a signal can carry. */
const FILE_HEADER = /^([^\s:][^:]{0,500}[._](?:test|spec)\.[cm]?[jt]sx?):$/
/** A failure of the file whose results are open: a failed test or hook, or an error no test caught. */
const FILE_FAILURE = /^(?:\(fail\) |# Unhandled error between tests)/
/** The lines after which no file's results are open: the summary repeats the failed tests without their files, and a run's end. */
const FILE_END = /^(?:\d+ tests? (?:failed|skipped|todo):|Ran \d+ tests? across \d+ files?\.)/

/** A test as the ledger names it: its suite and name. */
const testNameOf = (test: Pick<TestResult, 'suite' | 'name'>): string =>
  test.suite === '' ? test.name : `${test.suite} > ${test.name}`

/** The timeout a line says a test hit ("timed out after 5000ms", "5 s"), in ms. */
const TIMEOUT = /timed out after (\d+(?:\.\d+)?)\s*(ms|s)\b/i

/** How many lines either side of the one naming a test its timeout may stand on. */
const TIMEOUT_NEAR_LINES = 3

/** The kept output line that first says an error: the host's own words for what it lacked. */
const FIRST_ERROR = /\b(error|fatal|not found|no such file|cannot find|ENOENT|permission denied)\b/i

/** A runner's result line for one test: a passing test's own text is never the host's error line. */
const TEST_RESULT = /^\s*\((pass|fail|skip|todo)\)/

/**
 * The host's first error line: the first kept line before the first failing test that says an error and is no test's own
 * result line. A failing test's error comes after its `(fail)` line, so it is the test's, not the host's.
 */
function firstErrorOf(output: readonly string[]): string | undefined {
  const failing = output.findIndex((line) => /^\s*\(fail\)/.test(line))
  const before = failing === -1 ? output : output.slice(0, failing)
  return before
    .find((line) => !TEST_RESULT.test(line) && FIRST_ERROR.test(line))
    ?.trim()
    .slice(0, 1000)
}

/**
 * The lines to read a failure from when no failing test parses: the last `DISAGREEMENT_TAIL_LINES` lines, and the lines
 * around the first failure line (an unhandled error names nothing in JUnit), with a `…` where lines between them are left
 * out. Over the character cap, the lines before the failure's window go first and the window stays whole.
 */
function failureTail(output: readonly string[]): string {
  const from = Math.max(0, output.length - DISAGREEMENT_TAIL_LINES)
  const at = output.findIndex((line) => FAILURE_LINE.test(line))
  const around = new Set<number>()
  if (at !== -1)
    for (let i = Math.max(0, at - FAILURE_LINES_BEFORE); i < Math.min(output.length, at + FAILURE_LINES_AFTER); i++)
      around.add(i)
  const kept = new Set<number>(around)
  for (let i = from; i < output.length; i++) kept.add(i)
  const shown: { text: string; around: boolean }[] = []
  let previous = -1
  for (const i of [...kept].sort((x, y) => x - y)) {
    if (previous !== -1 && i !== previous + 1) shown.push({ text: '…', around: false })
    shown.push({ text: output[i] ?? '', around: around.has(i) })
    previous = i
  }
  let size = shown.reduce((sum, line) => sum + line.text.length + 1, 0)
  const dropped = new Set<number>()
  for (let i = 0; i < shown.length && size > DISAGREEMENT_TAIL_CHARS; i++) {
    const line = shown[i]
    if (line === undefined || line.around) continue
    size -= line.text.length + 1
    dropped.add(i)
  }
  if (size > DISAGREEMENT_TAIL_CHARS && at !== -1) return fromFailure(output, at)
  const text = shown
    .filter((_, i) => !dropped.has(i))
    .map((line) => line.text)
    .join('\n')
  return text.length > DISAGREEMENT_TAIL_CHARS ? text.slice(-DISAGREEMENT_TAIL_CHARS) : text
}

/** The lines from the failure line on, up to the cap: what a failure window longer than the cap leaves to read. */
function fromFailure(output: readonly string[], at: number): string {
  const lines: string[] = []
  let used = 0
  for (const line of output.slice(at)) {
    if (used + line.length + 1 > DISAGREEMENT_TAIL_CHARS) break
    lines.push(line)
    used += line.length + 1
  }
  return lines.length > 0 ? lines.join('\n') : (output[at] ?? '').slice(0, DISAGREEMENT_TAIL_CHARS)
}

/**
 * A reader of one stream's lines that adds to `found` each test file bun's output reports a failure under. It reads every
 * line as it comes: in a long run the file's header is gone from the lines kept.
 */
function fileScan(found: Set<string>): (line: string) => void {
  let open: string | null = null
  return (raw) => {
    const line = Bun.stripANSI(raw).trimEnd()
    const header = FILE_HEADER.exec(line)
    if (header !== null) open = header[1] ?? null
    else if (FILE_END.test(line)) open = null
    else if (open !== null && FILE_FAILURE.test(line)) found.add(open)
  }
}

/**
 * What a red run off the mini failed on: the failing tests from its JUnit results, each with its duration there and the
 * timeout an output line naming it gives. When no failing test is named (a failed hook, a runner that wrote no JUnit):
 * the files the output reports a failure under, and `failureTail` of the output.
 */
export function disagreementOf(input: {
  tests: readonly TestResult[]
  output: readonly string[]
  failedFiles: readonly string[]
}): StepDisagreement {
  const firstError = firstErrorOf(input.output)
  const named = firstError === undefined ? {} : { firstError }
  const failing = input.tests
    .filter((test) => test.status === 'fail' && test.name !== UNNAMED_TEST)
    .slice(0, MAX_DISAGREEMENT_TESTS)
  if (failing.length === 0) {
    const files = input.failedFiles.slice(0, MAX_DISAGREEMENT_FILES)
    return { tests: [], tail: failureTail(input.output), ...(files.length === 0 ? {} : { files }), ...named }
  }
  return {
    tests: failing.map((test) => {
      // a runner may print the timeout on the line above or below the one that names the test
      const at = input.output.findIndex((line) => line.includes(test.name))
      const said =
        at === -1
          ? undefined
          : input.output
              .slice(Math.max(0, at - TIMEOUT_NEAR_LINES), at + TIMEOUT_NEAR_LINES + 1)
              .find((l) => TIMEOUT.test(l))
      const match = said === undefined ? null : TIMEOUT.exec(said)
      const timeoutMs =
        match === null ? null : Math.round(Number(match[1]) * (match[2]?.toLowerCase() === 's' ? 1000 : 1))
      return { name: testNameOf(test).slice(0, 1000), durationMs: test.durationMs, timeoutMs }
    }),
    tail: null,
    ...named,
  }
}

/** The line the step's container writes to stderr just before the command (`stepWrapper`). */
export const STEP_STARTED_MARK = 'factory:step-started'

/** Cuts the first start mark out of a stream and says it was there; every other byte passes as it came. */
export function cutStartMark(
  onStart: () => void,
  line: string = STEP_STARTED_MARK,
): TransformStream<Uint8Array, Uint8Array> {
  const mark = new TextEncoder().encode(`${line}\n`)
  let held = new Uint8Array(0)
  let found = false
  return new TransformStream({
    transform(chunk, out) {
      if (found) return out.enqueue(chunk)
      const all = Buffer.concat([held, chunk])
      const at = all.indexOf(mark)
      if (at !== -1) {
        found = true
        held = new Uint8Array(0)
        onStart()
        const rest = Buffer.concat([all.subarray(0, at), all.subarray(at + mark.length)])
        if (rest.length > 0) out.enqueue(rest)
        return
      }
      // the longest end that may be the mark's beginning waits for the next chunk
      let keep = Math.min(all.length, mark.length - 1)
      while (keep > 0 && !all.subarray(all.length - keep).equals(mark.subarray(0, keep))) keep--
      if (all.length > keep) out.enqueue(all.subarray(0, all.length - keep))
      held = all.subarray(all.length - keep)
    },
    flush(out) {
      if (held.length > 0) out.enqueue(held)
    },
  })
}

/**
 * Copies a stream to `sink` as it comes, keeps its lines in `lines` (only the last `OUTPUT_KEPT_LINES`) and adds the test
 * files it reports a failure under to `failedFiles`, read from every line.
 */
export async function tee(
  stream: ReadableStream<Uint8Array> | undefined,
  sink: (chunk: Uint8Array) => void,
  lines: string[],
  failedFiles: Set<string>,
  seen: HostFaultsSeen = { full: false, noMemory: false, lacking: false },
): Promise<void> {
  if (stream === undefined) return
  const decoder = new TextDecoder()
  const files = fileScan(failedFiles)
  // every line, since the one that says it may be long gone from the lines kept
  const scan = (line: string): void => {
    files(line)
    seen.full ||= saysDiskFull(line)
    seen.noMemory ||= saysSpawnNoMemory(line)
    seen.lacking ||= saysLacking([line])
  }
  let pending = ''
  for await (const chunk of stream) {
    sink(chunk)
    pending += decoder.decode(chunk, { stream: true })
    const parts = pending.split('\n')
    pending = parts.pop() ?? ''
    for (const part of parts) scan(part)
    lines.push(...parts)
    if (lines.length > OUTPUT_KEPT_LINES * 2) lines.splice(0, lines.length - OUTPUT_KEPT_LINES)
  }
  if (pending !== '') {
    scan(pending)
    lines.push(pending)
  }
}

export const PREPARE_TIMEOUT_MS = 15 * 60_000
const PUSH_TIMEOUT_MS = 15 * 60_000
export const READ_TIMEOUT_MS = 30_000

/** What a grant settles before anything travels: refused paths, the bun and the image. */
export function stepSpecOf(input: {
  id: string
  grant: RemoteGrant
  root: string
}): { bun: string; image: { tag: string; dockerfile: string } } | { why: string } {
  const { grant } = input
  if (!(grant.returns ?? []).every((path) => RETURN_PATH.test(path)))
    return { why: 'the grant returns a path this CLI does not take' }
  if (!isStepId(input.id) || !isHostPath(grant.repo) || !isHostPath(grant.dir) || !isHostPath(rootOf(grant)))
    return { why: 'the grant names a slot or a path this CLI does not take' }
  const bun = grant.bun ?? repoBunOf(input.root)
  if (bun === null) return { why: 'no bun version: the step names none and package.json has no packageManager bun@' }
  let dockerfile: string | null = null
  if (grant.dockerfile !== null) {
    const path = join(input.root, grant.dockerfile)
    if (!existsSync(path)) return { why: `the step's dockerfile ${grant.dockerfile} is not in the worktree` }
    dockerfile = readFileSync(path, 'utf8')
  }
  const built = imageOf({ bun, dockerfile })
  // an image of another platform is another image
  const image = grant.platform ? { ...built, tag: `${built.tag}-${grant.platform.replace('/', '-')}` } : built
  return { bun, image }
}

/**
 * The snapshot to the host's bare repository, origin's default branch with it, so a step can compare against it. Pushed
 * once more when it fails: the parts of a split step push to one repository at once, and one can lose a ref's lock.
 */
export async function pushSnapshot(input: {
  id: string
  grant: RemoteGrant
  root: string
  ssh: readonly string[]
  sha: string
  defaultRef: string | null
  env: Readonly<Record<string, string | undefined>>
}): ReturnType<typeof collect> {
  const { grant, defaultRef } = input
  // the tree the last green check-fast tested (scripts/unit-since.sh): the step's unit tests read their changes against it.
  // Absent or unreadable, it stays behind, and the script says it reads against the merge base instead
  const green = await collect(['git', '-C', input.root, 'rev-parse', '-q', '--verify', 'refs/worktree/factory-green'], {
    timeoutMs: 10_000,
    env: input.env,
  })
  const refs = [
    `+${input.sha}:refs/steps/${input.id}`,
    ...(green.code === 0 ? [`+${green.stdout.trim()}:refs/steps/${input.id}-green`] : []),
    ...(defaultRef === null ? [] : [`+refs/remotes/${defaultRef}:refs/remotes/${defaultRef}`]),
  ]
  const push = () =>
    collect(
      [
        'git',
        '-C',
        input.root,
        'push',
        '--progress',
        '--no-verify',
        `--receive-pack=${stepGitEnv(shq(grant.repo))} git-receive-pack`,
        `${grant.target}:${grant.repo}`,
        ...refs,
      ],
      {
        timeoutMs: PUSH_TIMEOUT_MS,
        // `pushPart` reads git's progress, which a translated git words otherwise
        env: { ...input.env, LC_ALL: 'C', GIT_SSH_COMMAND: input.ssh.map(shq).join(' ') },
      },
    )
  const first = await push()
  // 1 is git's refused ref; a lost connection exits 128 and is the caller's to judge at once
  if (first.code !== 1) return first
  await Bun.sleep(1000)
  return push()
}

/**
 * A finished run with what its step returns copied into the worktree, from `dir` on the host; as it is where the step
 * returns nothing or the run was ended.
 */
export async function copyBack(input: {
  grant: RemoteGrant
  ssh: readonly string[]
  dir: string
  root: string
  tree: string
  returns: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  err: (line: string) => void
  finished: () => boolean
  finishedRun: RemoteRun
  /** what the run measured, kept on a result the copy back fails */
  measured: Partial<RemoteRun>
}): Promise<RemoteRun> {
  const { grant, ssh, returns, tree, finishedRun } = input
  const { exitCode } = finishedRun
  if (returns.length === 0 || !input.finished()) return finishedRun
  const codeTree = await treeWithout({ root: input.root, tree, paths: returns, env: input.env })
  const returned = await returnFiles({
    ssh,
    remoteShell: ssh.map(shq).join(' '),
    target: grant.target,
    dir: input.dir,
    root: input.root,
    tree,
    returns,
    green: exitCode === 0,
    env: input.env,
  })
  if ('lost' in returned)
    return { ...finishedRun, ...input.measured, hostFailed: true, why: returned.lost, exitCode: 255 }
  if ('refused' in returned) {
    input.err(`factory: ${returned.refused}\n`)
    return { ...finishedRun, exitCode: exitCode === 0 ? 1 : exitCode, refused: true }
  }
  for (const path of returned.kept)
    input.err(`factory: kept ${path} as the worktree has it (changed since the step left, or not writable)\n`)
  input.err(`factory: copied back ${returns.join(', ')}\n`)
  return { ...finishedRun, codeTree }
}

/** A run that is the host's failure, with nothing measured. */
export const hostFailedRun = (why: string): RemoteRun => ({
  exitCode: 255,
  hostFailed: true,
  why,
  peakRssMib: null,
  cpuSeconds: null,
  tree: null,
  output: [],
  failedFiles: [],
})

/** A failure between the host's preparation and the step's start: it counts towards the host's hold. */
const unstartedRun = (why: string, said: string): RemoteRun => ({
  ...hostFailedRun(why),
  started: false,
  startError: startErrorOf(said.split('\n'), why),
})

/** The time since the last call: the client's part of the phases. */
export function lapClock(started: number): () => number {
  let mark = started
  return () => {
    const now = Date.now()
    const ms = now - mark
    mark = now
    return ms
  }
}

/** The host's preparation: what it said is passed on, and a host that is not ready ends the run as its own failure. */
export async function prepareHost(input: {
  command: readonly string[]
  stdin?: string | undefined
  err: (line: string) => void
}): Promise<{ stderr: string } | { failed: RemoteRun }> {
  const prepared = await collect([...input.command], {
    timeoutMs: PREPARE_TIMEOUT_MS,
    ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
  })
  if (prepared.stderr.trim() !== '') input.err(`${prepared.stderr.trim()}\n`)
  // from here to the step's start every failure is the host's: it counts towards the host's hold
  if (prepared.code !== 0)
    return { failed: unstartedRun(`the step host was not ready (exit ${prepared.code})`, prepared.stderr) }
  return { stderr: prepared.stderr }
}

/** The worktree's snapshot taken and pushed to the prepared host, and the line saying it got there. */
export async function shipSnapshot(
  input: Parameters<typeof runRemoteStep>[0] & { ssh: readonly string[] },
  timed: { started: number; lap: () => number; prepareMs: number; preparedStderr: string },
): Promise<{ sha: string; tree: string; snapshotMs: number; pushMs: number } | { failed: RemoteRun }> {
  // what the step returns travels there too, git-ignored or not: the mirror back then deletes only what the step removed
  const snap = await snapshot({
    root: input.root,
    carry: [...input.grant.carry, ...(input.grant.returns ?? [])],
    env: input.env,
  })
  if ('failed' in snap) return { failed: hostFailedRun(snap.failed) }
  const base = await collect(['git', '-C', input.root, 'rev-parse', '--abbrev-ref', 'origin/HEAD'], {
    timeoutMs: 10_000,
    env: input.env,
  })
  const defaultRef = base.code === 0 && base.stdout.trim().startsWith('origin/') ? base.stdout.trim() : null
  const snapshotMs = timed.lap()
  const pushed = await pushSnapshot({ ...input, sha: snap.sha, defaultRef })
  if (pushed.code !== 0)
    return { failed: unstartedRun(`the snapshot push failed: ${lastLine(pushed.stderr)}`, pushed.stderr) }
  const pushMs = timed.lap()
  input.err(
    reachedLine(Date.now() - timed.started, [
      preparePart(timed.prepareMs, timed.preparedStderr),
      pushPart(pushMs, pushed.stderr),
    ]),
  )
  return { sha: snap.sha, tree: snap.tree, snapshotMs, pushMs }
}

/** The ssh that carries the step, to its end: the output reaches the caller as it comes, and its last lines are kept. */
export async function streamRun(
  proc: ReturnType<typeof Bun.spawn>,
  input: { redirect?: Redirect | null | undefined; cwd: string; err: (line: string) => void },
) {
  const output: string[] = []
  const failedFiles = new Set<string>()
  const disk = { full: false, noMemory: false, lacking: false }
  // opened after the snapshot: the file is no part of what travelled
  const sinks = openSinks(input.redirect ?? null, input.cwd, input.err)
  let startedAt: number | undefined
  const stderr = (proc.stderr as ReadableStream<Uint8Array> | undefined)?.pipeThrough(
    cutStartMark(() => {
      startedAt = Date.now()
    }),
  )
  const copied = Promise.all([
    tee(proc.stdout as ReadableStream<Uint8Array> | undefined, sinks.out, output, failedFiles, disk),
    tee(stderr, sinks.err, output, failedFiles, disk),
  ]).catch(() => undefined)
  const exitCode = await proc.exited
  // a process that outlives ssh and holds its pipe open must not hold the result back
  await Promise.race([copied, new Promise((resolve) => setTimeout(resolve, 2000))])
  sinks.close()
  return { exitCode, output, failedFiles, disk, startedAt }
}

/** The shell line, run in the step's `.run` directory, that prints what the host measured (read by `measuredRun`). */
export const STATS_LINE = `printf '%s|%s|%s|%s|%s|' "$(cat anon 2>/dev/null)" "$(cat cpu 2>/dev/null)" "$(cat phases 2>/dev/null | tr '\\n' ' ')" "$(cat wrote 2>/dev/null | tr '\\n' '\\t')" "$(cat oom 2>/dev/null)"`

/** What a run measured, from its stream and the words `STATS_LINE` printed; `phases` is filled with the host's part. */
export function measuredRun(input: {
  run: Awaited<ReturnType<typeof streamRun>>
  stats: string
  tree: string
  snapshotMs: number
  prepareMs: number
  pushMs: number
  resultsMs: number
}) {
  const { run, snapshotMs, prepareMs, pushMs } = input
  // without the run directory there are no words
  const fields = input.stats.split('|')
  const [anon = '', cpu = '', marks = '', wroteRaw = '', oom = ''] = fields.length >= 6 ? fields : []
  const phases: StepPhases = { snapshotMs, prepareMs, pushMs, ...parsePhases(marks), resultsMs: input.resultsMs }
  // no mark in the stream and a failed exit: the run ended before its command, whatever ended it (ssh, docker, the install)
  const reached = run.startedAt !== undefined ? true : run.exitCode !== 0 ? false : undefined
  return {
    ...(reached === undefined ? {} : { started: reached }),
    ...(reached === false ? { startError: startErrorOf(run.output, `the step host answered ${run.exitCode}`) } : {}),
    ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
    ...parseStats(anon, cpu),
    phases,
    tree: input.tree,
    output: run.output.slice(-OUTPUT_KEPT_LINES),
    failedFiles: [...run.failedFiles],
    full: run.disk.full,
    noMemory: run.disk.noMemory,
    lacking: run.disk.lacking,
    wrote: parseWrote(wroteRaw),
    ...(Number(oom) > 0 ? { oomKilled: true } : {}),
  }
}

/**
 * Runs the step on the step host: the image and the bare repository prepared, the snapshot pushed (only the objects the
 * host lacks travel; the default branch goes with it, so a step that diffs against it can), then the install and the
 * step with this process's stdout and stderr. `spawned` gets the ssh process that carries the container, so a signal or
 * the run limit ends it (the remote trap then removes the container). The stats and the JUnit files come back after.
 */
export async function runRemoteStep(input: {
  id: string
  grant: RemoteGrant
  root: string
  cwd: string
  command: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  junitDir: string | undefined
  err: (line: string) => void
  spawned: (proc: ReturnType<typeof Bun.spawn>) => void
  /** the redirect taken off the command (`splitRedirect`): done here, from the output that streams back */
  redirect?: Redirect | null | undefined
  /** asked after the run: false when it was ended (the run limit, a signal), and then nothing is copied back */
  finished: () => boolean
  /** the words that reach the host; absent: ssh with the step's options */
  ssh?: readonly string[] | undefined
}): Promise<RemoteRun> {
  const { grant } = input
  const ssh = input.ssh ?? ['ssh', ...sshOptions()]
  const returns = grant.returns ?? []
  const spec = stepSpecOf({ id: input.id, grant, root: input.root })
  if ('why' in spec) return hostFailedRun(spec.why)
  const { bun, image } = spec
  const started = Date.now()
  const lap = lapClock(started)
  const prepared = await prepareHost({
    command: [...ssh, grant.target, viaSh(prepareScript({ grant, tag: image.tag, bun }))],
    stdin: image.dockerfile,
    err: input.err,
  })
  if ('failed' in prepared) return prepared.failed
  const prepareMs = lap()
  const shipped = await shipSnapshot({ ...input, ssh }, { started, lap, prepareMs, preparedStderr: prepared.stderr })
  if ('failed' in shipped) return shipped.failed
  let proc: ReturnType<typeof Bun.spawn>
  try {
    const script = remoteScript({
      id: input.id,
      grant,
      sha: shipped.sha,
      image: image.tag,
      root: input.root,
      cwd: input.cwd,
      command: input.command,
      env: input.env,
      folders: nestedInstalls(input.root),
    })
    proc = Bun.spawn([...ssh, '-n', grant.target, viaSh(script)], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    })
  } catch (error) {
    return hostFailedRun(`ssh did not start: ${error instanceof Error ? error.message : String(error)}`)
  }
  input.spawned(proc)
  const run = await streamRun(proc, input)
  const { exitCode } = run
  lap() // the remote script ran; its own parts are timed on the host
  const stats = await collect(
    [
      ...ssh,
      grant.target,
      // An ssh session without a terminal gets no hangup when its client ends (a signal, the run limit), so the
      // containers are removed here whatever ended the run; after a normal end they are gone already (`--rm`).
      // `docker info` first: a daemon that does not answer (the MacBook's VM stopped) says the host went, not the step.
      viaSh(
        `${dockerHost(grant)
          .map((line) => `${line}; `)
          .join('')}if docker info >/dev/null 2>&1; then up=1; else up=0; fi; ` +
          // flushed first: a container this removes ends without its own flush (`FLUSH_ON_EXIT`)
          `sync; docker rm -f ${containerName(input.id)}-install ${containerName(input.id)} >/dev/null 2>&1; ` +
          `${stepGitEnv(shq(grant.repo))} git -C "$HOME"/${shq(grant.repo)} update-ref -d refs/steps/${input.id} 2>/dev/null; ` +
          `${stepGitEnv(shq(grant.repo))} git -C "$HOME"/${shq(grant.repo)} update-ref -d refs/steps/${input.id}-green 2>/dev/null; ` +
          `(cd "$HOME"/${shq(grant.dir)}.run 2>/dev/null && ${STATS_LINE}); printf '%s' "$up"`,
      ),
    ],
    { timeoutMs: READ_TIMEOUT_MS },
  )
  const up = stats.stdout.split('|').at(-1) ?? ''
  if (input.junitDir !== undefined)
    await collect(
      ['rsync', '-a', '-e', ssh.map(shq).join(' '), `${grant.target}:${grant.dir}.run/junit/`, `${input.junitDir}/`],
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
  if (isHostFailure(exitCode))
    return {
      ...hostFailedRun(`the step host answered ${exitCode} (ssh, docker or the install, not the step)`),
      ...measured,
      exitCode,
    }
  // a step that ended red where the host itself has gone since (it does not answer, or its docker does not): the host's failure, not a result
  if (exitCode !== 0 && hostGone({ code: stats.code, up }))
    return {
      ...hostFailedRun(`the step host went away during the step (the step ended ${exitCode})`),
      ...measured,
      exitCode: 255,
    }
  const finished = { exitCode, hostFailed: false, why: null, ...measured }
  const back = await copyBack({
    ...input,
    ssh,
    dir: grant.dir,
    returns,
    tree: shipped.tree,
    finishedRun: finished,
    measured,
  })
  // the copy back is part of reading the results; `back` holds this same object
  phases.resultsMs = (phases.resultsMs ?? 0) + lap()
  return back
}
