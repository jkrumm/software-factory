import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { BOX_DIR_LABEL, BOX_LABEL, BOX_PROTOCOL, type RemoteGrant } from '@software-factory/contract'
import { collect } from '../collect.ts'
import {
  containerArgs,
  dockerHost,
  installMounts,
  installWrapper,
  passwdLines,
  pinLine,
  platformArgs,
  repoGit,
  shq,
  viaSh,
  volumeLines,
  worktreeGit,
} from '../remote-step.ts'
import { agentBundle } from './bundle.ts' with { type: 'macro' }
import { type BoxClient, boxClient, BoxPipeCut } from './client.ts'
import type { BytePipe } from './frames.ts'

/**
 * Starting and reusing the warm boxes of a step host (plan `of`, docs/operations.md "Steps off the mini"). A box is one
 * container for one worktree, image, platform and network rule, named from their hash, with the mounts, user, caches and
 * ceilings of a step's own container. It takes one run at a time: a caller that finds it busy takes the next one of the
 * same worktree (a split step's parts, two steps side by side). It holds a checkout of its own beside the slot copies (`<project>/box-<hash>`) and
 * runs the agent; later changes of the tree come through it. A box is no place in any line: it only idles until a run.
 * The server ends it (`adapters/remote/boxes.ts`) once its worktree is gone, it idles for 30 minutes, or the host's
 * memory or disk line trips.
 */

/** The host of a box: shell scripts run on it, and a pipe into a command of it. */
export interface BoxHost {
  run(script: string, stdin?: string): Promise<{ code: number; stdout: string; stderr: string }>
  /** `fresh`: a connection of its own, past the shared one, which may be the thing that hangs */
  pipe(script: string, fresh?: boolean): BytePipe
  /** starts a script that outlives this process and is not waited for */
  leave(script: string): void
}

/** A step host by the words that reach it (`['ssh', …options]`) and its ssh target. */
export function sshHost(ssh: readonly string[], target: string): BoxHost {
  return {
    run: (script, stdin) =>
      collect([...ssh, target, viaSh(script)], {
        timeoutMs: START_TIMEOUT_MS,
        ...(stdin === undefined ? {} : { stdin }),
      }),
    leave: (script) => {
      // detached and with no stream of ours: the caller's process ends without it, and so does whoever reads its output
      Bun.spawn([...ssh, target, viaSh(script)], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        detached: true,
      }).unref()
    },
    pipe: (script, fresh = false) => {
      const [program = 'ssh', ...options] = ssh
      // ssh takes the first value of an option it is given twice
      const own = fresh ? ['-o', 'ControlPath=none'] : []
      // detached: a signal to the caller's process group must not cut the pipe before the run is cancelled over it
      const proc = Bun.spawn([program, ...own, ...options, target, viaSh(script)], {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'ignore',
        detached: true,
      })
      return {
        chunks: proc.stdout,
        write: async (bytes) => {
          void proc.stdin.write(bytes)
          await proc.stdin.flush()
        },
        close: () => proc.kill(),
      }
    },
  }
}

/** A box whose agent says nothing for this long is replaced. */
const ANSWER_MS = 20_000
/** The install is the longest thing a start does. */
const START_TIMEOUT_MS = 600_000
/** A lock older than this is a caller that died: a living one refreshes it. */
const LOCK_STALE_MINUTES = 30
const LOCK_REFRESH_MS = 10 * 60_000
/** Boxes one worktree may have per image on a host: a split step has at most this many parts. */
const SEATS = 8
/** How long a new agent may take to listen: it reads the whole worktree first, at the lowest cpu priority. */
const LISTEN_S = 60
/** Where the agent listens, in the container's own /tmp. */
const SOCKET = '/tmp/box.sock'
const AGENT = '/factory/agent.js'
/**
 * The pipe into the agent's socket, as words for `bun -e`: loading the agent's whole file for it costs a warm run 0.3 s.
 */
export const CONNECT = [
  "const pipe = require('node:net').connect(process.argv[1])",
  "pipe.on('error', (error) => { console.error('factory box: ' + error.message); process.exit(1) })",
  "pipe.on('close', () => process.exit(0))",
  'process.stdin.pipe(pipe)',
  'pipe.pipe(process.stdout)',
].join('\n')
/** How long a look waits for a lock that the box's last run is still giving back. */
const RELEASING_S = 0.5

/** Another caller holds the box: it is being started, installed or run in. */
export class BoxBusy extends Error {
  override name = 'BoxBusy'
}

/** `seat` counts the boxes of one worktree from 1. */
export function boxName(input: {
  root: string
  image: string
  platform: string
  network: boolean
  seat?: number
}): string {
  const { seat = 1 } = input
  // the first seat's words carry no number
  const words = [input.root, input.image, input.platform, String(input.network), ...(seat > 1 ? [seat] : [])].join('\n')
  return `factory-box-${createHash('sha256').update(words).digest('hex').slice(0, 16)}`
}

/** The content of the lockfiles an install of the worktree at `root` reads (its own and `folders`'); '' when it has none. */
export function lockfileOf(root: string, folders: readonly string[] = []): string {
  const paths = ['.', ...folders].flatMap(
    (folder) => ['bun.lock', 'bun.lockb'].map((name) => join(root, folder, name)).find(existsSync) ?? [],
  )
  if (paths.length === 0) return ''
  const hash = createHash('sha256')
  // the folder too: the same lockfile installed somewhere else is another install
  for (const path of paths) hash.update(`${path.slice(root.length)}\0`).update(readFileSync(path))
  return hash.digest('hex')
}

export interface BoxRequest {
  host: BoxHost
  grant: RemoteGrant
  /** the image's tag, already on the host unless `push` makes it */
  image: string
  /** the worktree on the mini, which is its path in the box too */
  root: string
  /** `lockfileOf` the worktree */
  lockfile: string
  /** `nestedInstalls` of the worktree */
  folders?: readonly string[]
  /** brings the worktree to the host's bare repository and answers the commit; called only for a box that has no tree */
  push: () => Promise<string>
  /** applies what differs between the box's tree and the worktree, the lockfile too; an install in place reads it there */
  send: (client: BoxClient, had: BoxHas | null) => Promise<void>
  /** the branch of origin's default (`origin/master`), whose commit a box that is up is asked for */
  defaultRef?: string | null
  /** how long the agent of a box that is up may take to answer; absent: `ANSWER_MS` */
  answerMs?: number
}

/** The commits a box that was up holds: the parent of its HEAD, and origin's default branch ('' where it has none). */
export interface BoxHas {
  head: string
  base: string
}

export interface OpenBox {
  name: string
  /** the box's checkout, relative to the remote user's home; `<dir>.run` beside it is `/factory` in the box */
  dir: string
  how: 'started' | 'reused' | 'reinstalled'
  client: BoxClient
  /** another pipe to the same box, after `client`'s was cut */
  reconnect: () => BoxClient
  /** from the call to a box ready for a run */
  ms: number
  /**
   * Gives the box's lock back. The caller holds it until the run's results are read: the box's directory is the next
   * run's too. It is not waited for: `after` are lines run behind it, in the same script, from the remote user's home.
   */
  release: (after?: readonly string[]) => void
}

/** The grant with the box's own checkout in place of the slot's. */
const boxGrant = (grant: RemoteGrant, name: string): RemoteGrant => ({
  ...grant,
  dir: `${dirname(grant.dir)}/${name.replace('factory-', '')}`,
})

const header = (grant: RemoteGrant): string[] => ['cd "$HOME" || exit 125', ...dockerHost(grant)]

/**
 * The grant's memory ceiling on a container that is up: a run's limits are its own grant's, not the start's. No cpu cap, as
 * on a step's own container: the lowest cpu priority lets production win, and `grant.cores` is what the step is told
 * (`FACTORY_STEP_CORES`). Held to the idle cores, a suite of 4 workers was throttled for a whole run and ran into timeouts.
 * A box capped before is set back to all the daemon's cores.
 */
const limitLine = (grant: RemoteGrant, name: string): string => {
  // asked of docker only where they differ from the last run's: the call costs a warm run its time
  const file = `${shq(grant.dir)}.run/limits`
  const limits = shq(`all ${grant.memoryMib}`)
  return (
    `[ "$(cat ${file} 2>/dev/null)" = ${limits} ] || { ` +
    `docker update --cpus "$(docker info --format '{{.NCPU}}')" ` +
    `--memory ${grant.memoryMib}m --memory-swap ${grant.memoryMib}m ${name} >/dev/null && echo ${limits} > ${file} || exit 125; }`
  )
}

/** Takes the box's lock, and says whether it is up and with which lockfile installed; a box that is up gets the limits. */
function lookScript(grant: RemoteGrant, name: string, defaultRef: string | null): string {
  const dir = shq(grant.dir)
  const has = (git: string, rev: string): string => `${git} rev-parse -q --verify ${shq(rev)} 2>/dev/null || echo -`
  return [
    ...header(grant),
    `mkdir -p ${shq(dirname(grant.dir))} || exit 125`,
    `[ -z "$(find ${dir}.lock -maxdepth 0 -mmin +${LOCK_STALE_MINUTES} 2>/dev/null)" ] || rmdir ${dir}.lock`,
    // the run before may still be giving it back (`release` is not waited for)
    `mkdir ${dir}.lock 2>/dev/null || { sleep ${RELEASING_S}; mkdir ${dir}.lock 2>/dev/null; } || exit 75`,
    // a look that fails gives the lock back at once
    `trap '[ $? -eq 0 ] || rmdir "$HOME"/${grant.dir}.lock' EXIT`,
    // a box whose `.run` was removed under it is started anew
    `if [ "$(docker inspect -f '{{.State.Running}}' ${name} 2>/dev/null)" = true ] && [ -d ${dir}.run ]; then`,
    // before anything touches the box: another caller's run keeps its ceilings and its container
    `  for run in ${dir}.run/state/runs/*/; do [ ! -f "$run/running" ] || exit 75; done`,
    `  touch ${dir}.run/used`,
    `  ${limitLine(grant, name)}`,
    `  echo "up $(cat ${dir}.run/lockfile 2>/dev/null || echo -) $(${has(worktreeGit(grant), 'HEAD^')}) $(${has(repoGit(grant), defaultRef === null ? '-' : `refs/remotes/${defaultRef}`)})"`,
    'else echo down; fi',
  ].join('\n')
}

/** The second container, with the network: `bun install` into the box's checkout; then the lockfile it was for. */
function installLines(
  grant: RemoteGrant,
  input: { name: string; image: string; root: string; lockfile: string; folders?: readonly string[] | undefined },
): string[] {
  const words = [
    'docker run',
    `--name ${input.name}-install`,
    ...containerArgs({ grant, root: input.root, name: [`--label ${BOX_LABEL}.install=${input.name}`] }),
    ...installMounts(grant),
    input.image,
    'sh -c',
    shq(installWrapper(input.folders)),
  ]
  return [
    pinLine(grant),
    `docker rm -f ${input.name}-install >/dev/null 2>&1`,
    `${words.join(' ')} || exit 125`,
    `printf %s ${shq(input.lockfile)} > ${shq(grant.dir)}.run/lockfile || exit 125`,
    `touch ${shq(grant.dir)}.run/used`,
  ]
}

/**
 * The agent is run by the image's own bun. A repo's dockerfile may have none: its container would end at once and `--rm`
 * take it and its logs away, so the image is asked first. 127 is docker's word for a command the image has not.
 */
function bunLines(grant: RemoteGrant, image: string): string[] {
  const ask = ['docker run --rm', ...platformArgs(grant), `--network none --entrypoint bun ${image} --version`]
  return [
    `said=$(${ask.join(' ')} 2>&1 >/dev/null) || {`,
    `  if [ $? -eq 127 ]; then echo "factory: the step's image has no bun, which a warm box's agent runs on" >&2`,
    `  else printf '%s\\n' "$said" >&2; fi; exit 125; }`,
  ]
}

/** A checkout, the install and the agent's container; its standard input is the agent. */
function startScript(
  grant: RemoteGrant,
  input: {
    name: string
    image: string
    root: string
    lockfile: string
    folders?: readonly string[] | undefined
    sha: string
  },
): string {
  const { name } = input
  const dir = shq(grant.dir)
  const agent = [
    'docker run -d',
    `--name ${name}`,
    ...containerArgs({
      grant,
      root: input.root,
      name: [`--label ${BOX_LABEL}=${name}`, `--label ${BOX_DIR_LABEL}=${shq(grant.dir)}`],
    }),
    grant.network ? '' : '--network none',
    '-e FACTORY_SLOT_ACTIVE=1 -e FACTORY_JUNIT_DIR=/factory/junit',
    input.image,
    `bun ${AGENT} serve ${shq(input.root)} /factory/state ${SOCKET}`,
  ]
    .filter((part) => part !== '')
    .join(' ')
  return [
    ...header(grant),
    `trap sync EXIT`,
    ...bunLines(grant, input.image),
    `docker rm -f ${name} ${name}-install >/dev/null 2>&1`,
    `rm -rf ${dir}.run && mkdir -p ${dir}.run/junit ${dir}.run/state || exit 125`,
    `cat > ${dir}.run/agent.js || exit 125`,
    `printf %s ${shq(input.root)} > ${dir}.run/worktree && touch ${dir}.run/used || exit 125`,
    `if [ -e ${dir}/.git ]; then ${worktreeGit(grant)} checkout -q -f --detach ${input.sha} && ${worktreeGit(grant)} clean -q -fdx -e node_modules`,
    `else ${repoGit(grant)} worktree add -f -f -q --detach "$HOME"/${dir} ${input.sha}; fi || exit 125`,
    ...volumeLines(grant, input.image),
    ...passwdLines(grant, input.image),
    ...installLines(grant, input),
    `${agent} >/dev/null || exit 125`,
    `until_s=$(($(date +%s) + ${LISTEN_S}))`,
    `until docker exec ${name} test -S ${SOCKET} 2>/dev/null; do`,
    // a container that died will never listen
    `  [ "$(docker inspect -f '{{.State.Running}}' ${name} 2>/dev/null)" = true ] && [ "$(date +%s)" -lt "$until_s" ] ||`,
    `    { echo "factory: the box's agent did not listen" >&2; docker logs ${name} >&2; exit 125; }`,
    '  sleep 0.1',
    'done',
    limitLine(grant, name),
  ].join('\n')
}

/**
 * A box ready for a run: reused while it is up and its lockfile is the worktree's, reinstalled in place when only the
 * lockfile changed, else started. Throws `BoxBusy` where other callers have every seat, and an `Error` where the host
 * will not give one: the caller runs its step the old way.
 */
export async function openBox(request: BoxRequest): Promise<OpenBox> {
  const began = Date.now()
  for (let seat = 1; ; seat++) {
    try {
      return await openSeat(request, { seat, began })
    } catch (error) {
      if (!(error instanceof BoxBusy) || seat === SEATS) throw error
    }
  }
}

async function openSeat(request: BoxRequest, { seat, began }: { seat: number; began: number }): Promise<OpenBox> {
  const { host, image, root, lockfile, folders } = request
  const name = boxName({ root, image, platform: request.grant.platform ?? '', network: request.grant.network, seat })
  const grant = boxGrant(request.grant, name)
  const script = async (words: string, stdin?: string): Promise<string> => {
    const done = await host.run(words, stdin)
    if (done.code === 75)
      throw new BoxBusy(`the box of ${basename(root)} is another caller's: being set up, or running`)
    if (done.code !== 0) throw new Error(`the step host answered ${done.code}: ${done.stderr.trim().slice(-600)}`)
    return done.stdout.trim()
  }
  const connect = (fresh?: boolean): BoxClient =>
    boxClient(
      host.pipe([...header(grant), `exec docker exec -i ${name} bun -e ${shq(CONNECT)} ${SOCKET}`].join('\n'), fresh),
    )
  const start = async (): Promise<BoxClient> => {
    const sha = await request.push()
    await script(startScript(grant, { name, image, root, lockfile, folders, sha }), agentBundle())
    return connect()
  }

  // the pipe starts with the look, so a box that is up costs one wait for both; one that is not up drops it
  let client: BoxClient | null = connect()
  const status = client.status().catch((error: unknown) => {
    if (error instanceof BoxPipeCut) return null
    throw error
  })
  status.catch(() => {})
  let look: string
  try {
    look = await script(lookScript(grant, name, request.defaultRef ?? null))
  } catch (error) {
    client.close()
    throw error
  }
  const [state = '', lock = '', head = '', base = ''] = look.split('\n').at(-1)?.split(' ') ?? []
  const installed = lock === '-' ? '' : lock
  const unlock = (after: readonly string[] = []): string =>
    [...header(grant), `rmdir ${shq(grant.dir)}.lock 2>/dev/null`, ...after, 'true'].join('\n')
  try {
    let how: OpenBox['how'] = 'reused'
    let timer: ReturnType<typeof setTimeout> | undefined
    const silent = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), request.answerMs ?? ANSWER_MS)
    })
    // a container up with no agent answering is as useless as one with no tree (only a fresh checkout gives it one)
    const said = state === 'up' ? await Promise.race([status, silent]) : null
    // an agent of another protocol is from before this CLI's version: replaced like a silent one
    const up = said?.protocol === BOX_PROTOCOL && said.tree ? client : null
    clearTimeout(timer)
    if (up === null) {
      client.close()
      client = null
      how = 'started'
      client = await start()
    }
    await request.send(client, how === 'reused' ? { head, base: base === '-' ? '' : base } : null)
    if (how === 'reused' && installed !== lockfile) {
      how = 'reinstalled'
      await script(
        [...header(grant), 'trap sync EXIT', ...installLines(grant, { name, image, root, lockfile, folders })].join(
          '\n',
        ),
      )
    }
    // a run may outlast the age at which a lock counts as left behind, by this look's and the retention's rule alike
    const refresh = setInterval(
      () => void host.run([...header(grant), `touch -c ${shq(grant.dir)}.lock`].join('\n')),
      LOCK_REFRESH_MS,
    )
    refresh.unref()
    const done = (after?: readonly string[]): void => {
      clearInterval(refresh)
      host.leave(unlock(after))
    }
    const reconnect = (): BoxClient => connect(true)
    return { name, dir: grant.dir, how, client, reconnect, ms: Date.now() - began, release: done }
  } catch (error) {
    client?.close()
    // waited for: the step goes the old way next, and may ask for this box again
    await host.run(unlock())
    throw error
  }
}
