/**
 * The container of a lead on a lead host (`docs/plan/lh/plan.md` "Layout"): what the host has for it, its `docker run`
 * and the script it begins with. A host that lacks something is an error the start is tried again after, never the lead's end.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { QuiesceProcess } from '../../domains/leads/ports.ts'
import type { HostLinks } from '../../kernel/host-link.ts'
import {
  LEAD_ACCOUNT_ENV,
  LEAD_ACCOUNT_ID_ENV,
  LEAD_CONTAINER_PATHS as INSIDE,
  LEAD_HOST_PATHS as ON_HOST,
  LEAD_HOST_ROOT,
  LEAD_SOCKET_ENV,
  LEAD_SOCKET_FILE,
  LEAD_SPOOL_ENV,
  hostLacks,
  newestLines,
  signedInTest,
  leadKey as layoutKey,
} from '../../kernel/lead-layout.ts'
import { repoNameOf } from '../../kernel/repo-name.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import { INSTALL_MARKERS, installCommandOf } from '../git/worktrees.ts'
import { CannotExecute, GitTimeout, gitIn } from '../process.ts'
import { shq } from './trim.ts'

const NETWORK = 'factory-leads'
const SLICE = 'factoryleads.slice'
const CPUS = 4
const MEMORY = '4g'
const PIDS = 1024
/** a container of a lead, by its layout key; the cores it was given */
const LEAD_LABEL = 'factory.lead'
const CPUS_LABEL = 'factory.lead.cpus'

/** Linux takes 128 KiB for one argument: a longer prompt goes as a file. */
const MAX_PROMPT_BYTES = 100_000
const BRIEF_DIR = 'brief'
const BRIEF_FILE = 'brief.md'
const HOST_TIMEOUT_MS = 60_000
const GIT_TIMEOUT_MS = 10_000
/** How long a container that was just started may be missing from docker's list. */
const PICK_FRESH_MS = 120_000

/** The word in front of the program in the container's command: what follows it is the program's own arguments. */
const PROGRAM_MARK = 'factory-lead'

/** `docker run --init` puts this over the program: it is the container, not work of the lead's. */
const INIT_PROCESS = 'docker-init'

/** `docker top <name> -eo pid,ppid,comm`: every process of the container is the session's. */
function readProcesses(stdout: string, session: string): QuiesceProcess[] {
  return stdout.split('\n').flatMap((line) => {
    const [, pid, ppid, comm] = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line) ?? []
    return comm && comm !== INIT_PROCESS ? [{ pid: Number(pid), ppid: Number(ppid), comm, session }] : []
  })
}

/** The container's program and its arguments; null: the terminal runs no lead container. */
export function programOfContainer(argv: readonly string[]): string[] | null {
  if (argv[0] !== 'docker' || argv[1] !== 'run') return null
  const mark = argv.indexOf(PROGRAM_MARK)
  return mark < 0 ? null : argv.slice(mark + 1)
}

/** `elif` branches for each lockfile, from the one table of install commands. */
const installLines = INSTALL_MARKERS.filter((name) => name !== 'package.json').map(
  (name) => `  elif [ -f ${name} ]; then ${(installCommandOf(['package.json', name]) ?? []).join(' ')}`,
)

/**
 * What the container runs before the program, which follows as `$@`. A hook exits 0 when `factory` is not found, so a
 * lead would run unheard: the script ends instead. Claude Code opens a dialog for a folder it does not trust and for each
 * offer it has not made to the account yet, and nobody is there to answer it. Leads of one account share its config file.
 */
const ENTRY = [
  'set -eu',
  `export PATH=${INSIDE.kitBin}:"$PATH"`,
  `[ "$(command -v factory)" = ${INSIDE.kitBin}/factory ] || { echo 'the kit has no factory: no hook would report' >&2; exit 1; }`,
  // Claude Code makes this folder for skills it fetches; the bundle's link takes its place
  `skills="$${LEAD_ACCOUNT_ENV}/skills"`,
  `if [ -d "$skills" ] && [ ! -L "$skills" ] && [ "$(ls -A "$skills")" = synced ]; then rm -rf "$skills"; fi`,
  `sh ${INSIDE.agent}/link-account "$${LEAD_ACCOUNT_ENV}"`,
  `seed() (`,
  '  umask 077',
  `  config="$${LEAD_ACCOUNT_ENV}/.claude.json"`,
  // every container counts its processes from 1: the session names the files
  '  was="$config.$FACTORY_SESSION.was" new="$config.$FACTORY_SESSION.new"',
  `  [ -f "$config" ] || echo '{}' >"$config"`,
  '  for _ in 1 2 3 4 5; do',
  '    cp "$config" "$was"',
  // the offers and warnings the mini's accounts have answered; the bundle turns Code Mode on
  `    jq --arg dir "$PWD" '. + {hasCompletedOnboarding: true, hasSeenAutoDefaultNudge: true,`,
  '        codeModeCaveatsAcceptedV1: true, codeModeAutoModeCaveatAcceptedV1: true}',
  '      | .theme = (.theme // "dark")',
  '      | .fullscreenUpsellSeenCount = ([.fullscreenUpsellSeenCount // 0, 3] | max)',
  '      | .oauthAccount.accountUuid as $id',
  '      | .lowerAutoWindowAskedOf = (((.lowerAutoWindowAskedOf | arrays) // []) + [$id // empty] | unique)',
  `      | .projects[$dir] = ((.projects[$dir] // {}) + {hasTrustDialogAccepted: true})' "$was" >"$new"`,
  '    if cmp -s "$config" "$was"; then mv "$new" "$config"; rm -f "$was"; return 0; fi',
  '  done',
  '  rm -f "$was" "$new"',
  `  echo 'the account config changes too fast to seed it' >&2`,
  '  return 1',
  ')',
  'seed',
  'install() {',
  '  if [ ! -f package.json ]; then return 0',
  ...installLines,
  `  else ${(installCommandOf(['package.json']) ?? []).join(' ')}; fi`,
  '}',
  `install || echo 'the install failed: the lead starts without its packages' >&2`,
  'exec "$@"',
].join('\n')

export interface LeadContainerStart {
  host: string
  issue: number
  attempt: number
  /** the mini's checkout: its git identity is the lead's */
  repo: string
  account: string
  prompt: string
}

export interface PreparedContainer {
  /** the prompt to start the program with: the words, or where the file with them lies */
  prompt: string
  /** `docker run` of the program with these arguments and variables; `tty: false`: for a run that is no terminal's */
  command(program: readonly string[], env: Readonly<Record<string, string>>, options?: { tty: boolean }): string[]
  /** the host's home, and the kit and image the container is made of */
  home: string
  kit: string
  image: string
  /** the variables of `docker` itself */
  env: Record<string, string>
}

export interface LeadContainers {
  /** since when the host can be asked; null: it cannot now */
  upSince(host: string): number | null
  /** the layout keys of the leads whose containers run on the host */
  running(host: string): Promise<Result<Set<string>>>
  /** Removes a container left under the attempt's key and gathers what a new one needs. */
  prepare(input: LeadContainerStart): Promise<Result<PreparedContainer>>
  /** What runs in the lead's container, each process tagged with `session`. */
  processes(input: { host: string; issue: number; attempt: number; session: string }): Promise<Result<QuiesceProcess[]>>
  /** the lead's own save of its worktree, run in its container as its `Stop` hook runs it */
  save(input: { host: string; issue: number; attempt: number }): Promise<Result<void>>
  /** none left is what was asked for */
  remove(input: { host: string; issue: number; attempt: number }): Promise<Result<void>>
}

/** What the host's answer says, one `<word> <value>` a line. */
interface HostFacts {
  home: string
  kit: string | null
  image: string | null
  account: boolean
  cores: number
  /** by container name, the cores it was given */
  given: Map<string, number[]>
  /** by core, the share of the last second it was busy; empty on a host that does not say */
  busy: Map<number, number>
}

/** A core's busy and total time so far, off its line in `/proc/stat`. */
const coreTime = (line: string): { core: number; busy: number; total: number } | null => {
  const match = /^cpu(\d+) (.+)$/.exec(line)
  if (!match?.[1] || !match[2]) return null
  const times = match[2].split(' ').map(Number)
  const total = times.slice(0, 8).reduce((sum, time) => sum + time, 0)
  return { core: Number(match[1]), busy: total - (times[3] ?? 0) - (times[4] ?? 0), total }
}

function readFacts(stdout: string): HostFacts {
  const facts: HostFacts = {
    home: '',
    kit: null,
    image: null,
    account: false,
    cores: 0,
    given: new Map(),
    busy: new Map(),
  }
  const first = new Map<number, { busy: number; total: number }>()
  for (const line of stdout.split('\n')) {
    const at = line.indexOf(' ')
    const [word, value] = [line.slice(0, at), line.slice(at + 1).trim()]
    if (word === 'home') facts.home = value
    if (word === 'kit') facts.kit = value
    if (word === 'image') facts.image = value
    if (word === 'account') facts.account = true
    if (word === 'cores') facts.cores = Number(value)
    if (word === 'given') {
      const [name = '', cpus = ''] = value.split(' ')
      facts.given.set(name, cpus.split(',').filter(Boolean).map(Number))
    }
    const core = word === 'was' || word === 'now' ? coreTime(value) : null
    if (!core) continue
    const before = first.get(core.core)
    if (word === 'was') first.set(core.core, core)
    else if (before && core.total > before.total) {
      facts.busy.set(core.core, (core.busy - before.busy) / (core.total - before.total))
    }
  }
  return facts
}

/** The cores the fewest leads were given, the least busy of them first. */
function leastUsedCores(facts: Pick<HostFacts, 'cores' | 'busy'>, given: Iterable<readonly number[]>): number[] {
  const leads = new Map<number, number>()
  for (const cores of given) for (const core of cores) leads.set(core, (leads.get(core) ?? 0) + 1)
  return Array.from({ length: facts.cores }, (_, core) => core)
    .toSorted(
      (a, b) => (leads.get(a) ?? 0) - (leads.get(b) ?? 0) || (facts.busy.get(a) ?? 0) - (facts.busy.get(b) ?? 0),
    )
    .slice(0, CPUS)
    .toSorted((a, b) => a - b)
}

const containerName = (key: string): string => `factory-lead-${key}`

const removeLines = (name: string): string[] => [
  `left() { docker ps -aq --filter ${shq(`name=^/${name}$`)}; }`,
  'found=$(left)',
  // one whose program just ended is on its way out by itself, and docker refuses a second removal
  'if [ -n "$found" ] && ! docker rm -f "$found" >/dev/null; then sleep 2; found=$(left); [ -z "$found" ]; fi',
]

const STAT_LINES = ['was', 'now'].map((word) => `sed -n 's/^cpu[0-9]/${word} &/p' /proc/stat`)

/** The host's side of a start: every folder the container mounts, and what the choice reads. */
const factLines = (key: string, account: string): string[] => {
  const dir = shq(ON_HOST.account(account))
  return [
    `cd "$HOME"/${LEAD_HOST_ROOT}`,
    'umask 077',
    `mkdir -p kit ${[ON_HOST.projects, ON_HOST.cache, ON_HOST.ref, ON_HOST.spool(key), ON_HOST.sock(key)].map(shq).join(' ')}`,
    ...removeLines(containerName(key)),
    // the lead writes in its spool folder, and a link it left here would lead the brief anywhere on the host
    `rm -rf ${shq(`${ON_HOST.spool(key)}/${BRIEF_DIR}`)}`,
    'echo "home $HOME"',
    ...newestLines('kit', 'image'),
    // docker would make a missing mount point as root
    `if ${signedInTest(account)}; then mkdir -p ${dir}/projects; echo 'account yes'; fi`,
    `echo "cores $(docker info --format '{{.NCPU}}')"`,
    `docker ps --filter label=${LEAD_LABEL} --format 'given {{.Names}} {{.Label "${CPUS_LABEL}"}}'`,
    `if [ -r /proc/stat ]; then ${STAT_LINES[0]}; sleep 1; ${STAT_LINES[1]}; fi`,
  ]
}

const briefNote = `Your brief is too long for the command line: it is the file ${INSIDE.spool}/${BRIEF_DIR}/${BRIEF_FILE}. Read all of it before anything else, then do what it says.`

export function leadContainers(options: {
  links: HostLinks
  /** the docker endpoint of a host; null: its own */
  docker: (host: string) => string | null
  now?: () => number
}): LeadContainers {
  const now = options.now ?? Date.now
  /** by host and container, the cores given lately: a container is in docker's list only once it is up */
  const picked = new Map<string, { host: string; name: string; cores: number[]; at: number }>()

  async function onHost(host: string, lines: readonly string[]): Promise<Result<string>> {
    const link = options.links(host)
    if (!link) return err(portError('gone', `there is no link to lead host ${host}`))
    const endpoint = options.docker(host)
    const script = ['set -eu', ...(endpoint ? [`export DOCKER_HOST=${shq(endpoint)}`] : []), ...lines].join('\n')
    const ran = await link.run(['sh', '-c', script], HOST_TIMEOUT_MS)
    if (!ran.ok) return ran
    if (ran.value.exit === 0) return ok(ran.value.stdout)
    const cause = scrub(ran.value.stderr).trim().split('\n').at(-1)?.slice(0, 300)
    return err(portError('gone', `lead host ${host} failed (exit ${ran.value.exit})${cause ? `: ${cause}` : ''}`))
  }

  async function identity(repo: string): Promise<Result<Record<string, string>>> {
    const read = async (name: string): Promise<string> => {
      const { exitCode, stdout } = await gitIn(repo, ['config', '--get', name], { timeoutMs: GIT_TIMEOUT_MS })
      return exitCode === 0 ? stdout.trim() : ''
    }
    try {
      const [name, email] = [await read('user.name'), await read('user.email')]
      if (!name || !email) return err(portError('gone', `${repo} has no git user.name and user.email for the lead`))
      return ok({
        GIT_AUTHOR_NAME: name,
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: name,
        GIT_COMMITTER_EMAIL: email,
      })
    } catch (error) {
      if (error instanceof GitTimeout) return err(portError('timeout', error.message))
      if (error instanceof CannotExecute) return err(portError('gone', error.message))
      throw error
    }
  }

  /** Sent over the link and not in the command: the way to the host has the same limit. */
  async function sendBrief(host: string, home: string, key: string, text: string): Promise<Result<string>> {
    const link = options.links(host)
    if (!link) return err(portError('gone', `there is no link to lead host ${host}`))
    const dir = await mkdtemp(join(tmpdir(), 'factory-brief-'))
    try {
      await Bun.write(join(dir, BRIEF_FILE), text)
      const to = `${home}/${LEAD_HOST_ROOT}/${ON_HOST.spool(key)}/${BRIEF_DIR}`
      const sent = await link.copy(dir, to, 'to_host', HOST_TIMEOUT_MS)
      return sent.ok ? ok(briefNote) : err(portError('gone', sent.error.detail))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  function pickCores(host: string, name: string, facts: HostFacts): number[] {
    for (const [at, pick] of picked) if (now() - pick.at > PICK_FRESH_MS) picked.delete(at)
    const given = new Map(facts.given)
    for (const pick of picked.values()) {
      if (pick.host === host && pick.name !== name) given.set(pick.name, pick.cores)
    }
    const cores = leastUsedCores(facts, given.values())
    picked.set(`${host} ${name}`, { host, name, cores, at: now() })
    return cores
  }

  return {
    upSince(host) {
      const state = options.links(host)?.state()
      return state?.up ? state.since.getTime() : null
    },

    async running(host) {
      const listed = await onHost(host, [
        `docker ps --no-trunc --filter label=${LEAD_LABEL} --format '{{.Label "${LEAD_LABEL}"}}'`,
      ])
      return listed.ok ? ok(new Set(listed.value.split('\n').filter(Boolean))) : listed
    },

    async prepare(input) {
      const { host } = input
      const key = layoutKey(input.issue, input.attempt)
      const name = containerName(key)
      const read = await onHost(host, factLines(key, input.account))
      if (!read.ok) return read
      const facts = readFacts(read.value)
      const lacks =
        hostLacks({ kit: facts.kit, image: facts.image, signedIn: facts.account }, input.account) ??
        (facts.cores > 0 ? null : 'no core docker names')
      if (lacks !== null || !facts.kit || !facts.image) return err(portError('gone', `lead host ${host} has ${lacks}`))
      const git = await identity(input.repo)
      if (!git.ok) return git
      const long = Buffer.byteLength(input.prompt) > MAX_PROMPT_BYTES
      const prompt = long ? await sendBrief(host, facts.home, key, input.prompt) : ok(input.prompt)
      if (!prompt.ok) return prompt

      const project = repoNameOf(input.repo)
      const root = `${facts.home}/${LEAD_HOST_ROOT}`
      const mounts: [from: string, to: string, mode?: 'readonly'][] = [
        [ON_HOST.hub(project), INSIDE.hub(project), 'readonly'],
        [ON_HOST.out(key), INSIDE.out(key)],
        [ON_HOST.work(key), INSIDE.work(key)],
        [ON_HOST.sock(key), INSIDE.sock],
        [ON_HOST.ref, INSIDE.ref, 'readonly'],
        [ON_HOST.spool(key), INSIDE.spool],
        [ON_HOST.kit(facts.kit), INSIDE.kit, 'readonly'],
        [ON_HOST.kitAgent(facts.kit), INSIDE.agent, 'readonly'],
        [ON_HOST.account(input.account), INSIDE.account],
        [ON_HOST.projects, INSIDE.projects],
        [ON_HOST.cache, INSIDE.cache],
      ]
      const fixed = {
        ...git.value,
        ...Object.fromEntries(LEAD_SOCKET_ENV.map((variable) => [variable, `${INSIDE.sock}/${LEAD_SOCKET_FILE}`])),
        [LEAD_SPOOL_ENV]: INSIDE.spool,
        [LEAD_ACCOUNT_ID_ENV]: input.account,
        BUN_INSTALL_CACHE_DIR: `${INSIDE.cache}/bun`,
        npm_config_cache: `${INSIDE.cache}/npm`,
        TERM: 'xterm-256color',
      }
      const cpus = pickCores(host, name, facts).join(',')
      const { image } = facts
      // none of these holds a space
      const flags = (tty: boolean) =>
        [
          `docker run${tty ? ' -it' : ''} --rm --init --name ${name} --hostname ${name} --label ${LEAD_LABEL}=${key} --label ${CPUS_LABEL}=${cpus}`,
          `--cap-drop ALL --security-opt no-new-privileges --network ${NETWORK} --cgroup-parent ${SLICE}`,
          `--cpuset-cpus ${cpus} --memory ${MEMORY} --memory-swap ${MEMORY} --pids-limit ${PIDS} --workdir ${INSIDE.work(key)}`,
        ].join(' ')
      const { kit } = facts
      const endpoint = options.docker(host)
      const own: Record<string, string> = endpoint ? { DOCKER_HOST: endpoint } : {}
      return ok({
        prompt: prompt.value,
        env: own,
        home: facts.home,
        kit,
        image,
        command: (program, env, how) => [
          ...flags(how?.tty ?? true).split(' '),
          // a source that is not there is refused, where `--volume` would make it as root
          ...mounts.flatMap(([from, to, mode]) => [
            '--mount',
            `type=bind,src=${root}/${from},dst=${to}${mode ? `,${mode}` : ''}`,
          ]),
          ...Object.entries({ ...env, ...fixed }).flatMap(([variable, value]) => ['--env', `${variable}=${value}`]),
          image,
          'sh',
          '-c',
          ENTRY,
          PROGRAM_MARK,
          ...program,
        ],
      })
    },

    async processes(input) {
      const name = containerName(layoutKey(input.issue, input.attempt))
      const listed = await onHost(input.host, [`docker top ${name} -eo pid,ppid,comm`])
      return listed.ok ? ok(readProcesses(listed.value, input.session)) : listed
    },

    async save(input) {
      const name = containerName(layoutKey(input.issue, input.attempt))
      // the container's working directory is the worktree, and its environment the session's
      const hook = `printf "{\\"cwd\\":\\"%s\\"}" "$PWD" | ${INSIDE.kitBin}/factory hook save`
      const saved = await onHost(input.host, [`docker exec ${name} sh -c '${hook}'`])
      return saved.ok ? ok(undefined) : saved
    },

    async remove(input) {
      const removed = await onHost(input.host, removeLines(containerName(layoutKey(input.issue, input.attempt))))
      return removed.ok ? ok(undefined) : removed
    },
  }
}
