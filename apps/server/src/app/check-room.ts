/**
 * `factory lead check-room --host <name>`: a container started exactly as a lead's, without Claude, runs the list of
 * what a lead finds on the mini (`domains/leads/parity.ts`). It gets a checkout of this repo that is thrown away, and a
 * socket that takes its hook lines, relays its programs and hands its pushed file back, nothing else of the API. The
 * result is kept per host and kit, and a host takes no lead until it is green (`domains/capacity/placement.ts`).
 */
import { realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import {
  type CheckRoomAnswer,
  type HookEventAnswer,
  type HookEventBody,
  RelayBody,
  type StopCheck,
  type StopCheckBody,
} from '@software-factory/contract'
import type { LeadCheck } from '../domains/capacity/ports.ts'
import type { LeadCheckout, LeadCheckouts, LeadStore } from '../domains/leads/ports.ts'
import { firstFailure, judge, ParityList, parityScript, type ProbeResult } from '../domains/leads/parity.ts'
import type { Clock } from '../kernel/clock.ts'
import type { HostLink, HostLinks, HostRun } from '../kernel/host-link.ts'
import type { IssueId } from '../kernel/ids.ts'
import {
  LEAD_HOST_PATHS,
  LEAD_HOST_ROOT,
  LEAD_SOCKET_FILE,
  hostLacks,
  leadKey,
  newestLines,
  signedInTest,
} from '../kernel/lead-layout.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { relayProgram, type RelayDeps } from './relay.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** No Issue has number 0: the check's folders, container and refs are never a lead's. */
const CHECK_ISSUE = 0
const CHECK_ATTEMPT = 0
const CHECK_SESSION = `lead-${leadKey(CHECK_ISSUE, CHECK_ATTEMPT)}`
/** The whole run in the container; each probe has its own limit inside it. */
const RUN_MS = 45 * 60_000
const HOST_MS = 30_000
/** A deploy asks once: a read that fails for a moment would leave the new kit unchecked, so no lead starts on it. */
const READ_TRIES = 3
const READ_AGAIN_MS = 10_000
const MAX_ADDRESSES = 30

export interface CheckHost {
  name: string
  accounts: readonly string[]
  docker: string | null
}

/** The two calls a session's hooks make, as the hook socket takes them. */
interface Hooks {
  event(body: HookEventBody): Promise<Result<HookEventAnswer, PortError>>
  stopCheck(session: string, body: StopCheckBody): Promise<Result<StopCheck, PortError>>
}

/** A lead's container, as its start makes it (`adapters/remote/lead-container.ts`). */
interface Containers {
  prepare(input: {
    host: string
    issue: number
    attempt: number
    repo: string
    account: string
    prompt: string
  }): Promise<
    Result<{
      env: Record<string, string>
      home: string
      kit: string
      image: string
      command(program: readonly string[], env: Readonly<Record<string, string>>, how?: { tty: boolean }): string[]
    }>
  >
  remove(input: { host: string; issue: number; attempt: number }): Promise<Result<void>>
}

export interface CheckRoomDeps {
  hosts: (name: string) => CheckHost | null
  links: HostLinks
  checkouts: Pick<LeadCheckouts, 'open' | 'discard' | 'fetchBranch' | 'giveBack'> & RelayDeps['checkouts']
  containers: Containers
  relay: Pick<RelayDeps, 'agw' | 'programs' | 'console'>
  /** brings the reference checkouts up to date, and names the repos that have one */
  refs: () => Promise<Result<readonly string[]>>
  /** this repo's main checkout on the mini */
  repo: () => Promise<Result<string>>
  list: () => Promise<Result<ParityList>>
  listen: (
    path: string,
    hooks: Hooks,
    lead: { session: string; api: (request: Request) => Promise<Response> },
  ) => Promise<{ stop(): Promise<void> }>
  /** where the socket lies on the mini */
  socketDir: string
  record: (check: LeadCheck) => Promise<Result<void>>
  clock: Clock
  /** the wait between two reads of a host; a test passes its own */
  sleep?: (ms: number) => Promise<void>
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface HostState {
  /** the kit and image a start on the host takes now, empty where it has none: what the verdict is stored under */
  kit: string
  image: string
  /** what a start would find missing on the host: the host's own fault, and the only one found before the run */
  lacks: string | null
  /** what the container must not reach: the host's own addresses and those of its other containers */
  addresses: string[]
}

/** The script's run on the host, asked again while it fails; the last failure is the answer. */
async function readHost(deps: CheckRoomDeps, name: string, link: HostLink, script: string): Promise<Result<HostRun>> {
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms))
  for (let tried = 1; ; tried++) {
    const ran = await link.run(['sh', '-c', script], HOST_MS)
    if (ran.ok && ran.value.exit === 0) return ran
    if (tried < READ_TRIES) {
      await sleep(READ_AGAIN_MS)
      continue
    }
    if (!ran.ok) return ran
    const cause = ran.value.stderr.trim().split('\n').at(-1) || `exit ${ran.value.exit}`
    return err(portError('gone', `${name} could not be read: ${cause}`))
  }
}

/** Read before anything else, so that every stored verdict names what placement asks about. */
async function stateOf(deps: CheckRoomDeps, host: CheckHost, account: string): Promise<Result<HostState>> {
  const link = deps.links(host.name)
  if (!link) return err(portError('gone', `there is no link to lead host ${host.name}`))
  const script = [
    'set -e',
    `cd "$HOME"/${LEAD_HOST_ROOT}`,
    ...(host.docker ? [`export DOCKER_HOST='${host.docker}'`] : []),
    ...newestLines('kit', 'image'),
    `if ${signedInTest(account)}; then echo 'account yes'; fi`,
    // production's containers first: the cut at `MAX_ADDRESSES` drops none of them for a bridge of the host
    'ids=$(docker ps -q)',
    `[ -z "$ids" ] || docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' $ids`,
    'hostname -I',
  ].join('\n')
  const ran = await readHost(deps, host.name, link, script)
  if (!ran.ok) return ran
  const lines = ran.value.stdout.split('\n')
  const said = (word: string) => lines.find((line) => line.startsWith(`${word} `))?.slice(word.length + 1) ?? ''
  const found = ran.value.stdout.split(/\s+/).filter((word) => /^\d+(\.\d+){3}$/.test(word))
  const [kit, image] = [said('kit'), said('image')]
  const lacks = hostLacks({ kit, image, signedIn: said('account') === 'yes' }, account)
  return ok({ kit, image, lacks, addresses: [...new Set(found)].slice(0, MAX_ADDRESSES) })
}

/** What the container may ask of the mini: its relayed programs, and its pushed file given back. */
function probeApi(deps: CheckRoomDeps, checkout: LeadCheckout, account: string) {
  const relayDeps: RelayDeps = {
    ...deps.relay,
    checkouts: deps.checkouts,
    // the relay reads the attempt's row and counts what it refuses; the check has neither
    uow: {
      inTransaction: () => false,
      run: (work) =>
        work({
          leads: {
            attempt: async () => ({ host: checkout.host, repoPath: checkout.repo, branch: checkout.branch, account }),
            relayMissed: async () => {},
          } as unknown as LeadStore,
        }),
    } satisfies UnitOfWork<{ leads: LeadStore }>,
  }
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname
    if (request.method === 'POST' && path === '/v1/check-room/return') {
      const taken = await deps.checkouts.fetchBranch(checkout)
      if (!taken.ok) return json(503, { error: taken.error.detail })
      const given = await deps.checkouts.giveBack(checkout)
      return given.ok ? json(200, given.value) : json(503, { error: given.error.detail })
    }
    if (request.method !== 'POST' || path !== '/v1/relay') return json(403, { error: 'the check takes no such call' })
    const body = RelayBody.safeParse(await request.json().catch(() => null))
    if (!body.success) return json(400, { error: 'the body does not match the contract' })
    // `issueId` refuses 0 on purpose: nothing but the relay's own answers reads this one
    const lead = { issue: `issue_${CHECK_ISSUE}` as IssueId, attempt: CHECK_ATTEMPT }
    const out = await relayProgram(relayDeps, lead, body.data)
    if (!out.ok) return json(503, { error: out.error.detail, code: 'unavailable' })
    return out.value instanceof ReadableStream
      ? new Response(out.value, { headers: { 'content-type': 'application/x-ndjson' } })
      : json(200, out.value)
  }
}

interface Verdict {
  /** the kit and image the run mounted: a newer kit may have landed since the host was read */
  kit: string
  image: string
  probes: ProbeResult[]
}

/**
 * The container's run. An error says nothing about the host (the mini's git, the link, a timeout, a start that failed for
 * a reason of its own) and is no verdict.
 */
async function run(deps: CheckRoomDeps, host: CheckHost, account: string, state: HostState): Promise<Result<Verdict>> {
  const list = await deps.list()
  if (!list.ok) return list
  const repo = await deps.repo()
  if (!repo.ok) return repo
  const refs = await deps.refs()
  if (!refs.ok) return refs
  const link = deps.links(host.name)
  if (!link) return err(portError('gone', `there is no link to lead host ${host.name}`))

  const checkout: LeadCheckout = {
    host: host.name,
    repo: repo.value,
    issue: CHECK_ISSUE,
    attempt: CHECK_ATTEMPT,
    branch: `factory/check-room-${host.name}`,
  }
  const key = leadKey(CHECK_ISSUE, CHECK_ATTEMPT)
  const forward = `check-room-${host.name}`
  const seen = new Set<string>()
  const hooks: Hooks = {
    event: async () => {
      seen.add('hook')
      return ok({ recorded: false, reacted: null })
    },
    stopCheck: async () => err(portError('refused', 'the check stops no turn')),
  }
  let socket: { stop(): Promise<void> } | undefined
  try {
    const cleared = await deps.checkouts.discard(checkout)
    if (!cleared.ok) return cleared
    const opened = await deps.checkouts.open(checkout)
    if (!opened.ok) return opened
    const prepared = await deps.containers.prepare({
      host: host.name,
      issue: CHECK_ISSUE,
      attempt: CHECK_ATTEMPT,
      repo: repo.value,
      account,
      prompt: 'check-room',
    })
    if (!prepared.ok) return prepared
    const { home, kit, image, env } = prepared.value
    const path = `${deps.socketDir}/check-${host.name}.sock`
    socket = await deps.listen(path, hooks, { session: CHECK_SESSION, api: probeApi(deps, checkout, account) })
    const forwarded = await link.addForward(
      forward,
      `${home}/${LEAD_HOST_ROOT}/${LEAD_HOST_PATHS.sock(key)}/${LEAD_SOCKET_FILE}`,
      path,
    )
    if (!forwarded.ok) return forwarded
    const script = parityScript(list.value, { refs: refs.value, addresses: state.addresses })
    const argv = prepared.value.command(['bash', '-c', script], { FACTORY_SESSION: CHECK_SESSION }, { tty: false })
    const done = await link.run(
      [
        ...Object.entries(env).flatMap(([name, value], at) => [...(at === 0 ? ['env'] : []), `${name}=${value}`]),
        ...argv,
      ],
      RUN_MS,
    )
    if (!done.ok) return done
    const probes = judge(list.value, done.value.stdout, seen)
    if (done.value.exit === 0) return ok({ kit, image, probes })
    const cause = done.value.stderr.trim().split('\n').at(-1) ?? ''
    const container = { name: 'container', ok: false, said: `exit ${done.value.exit}: ${cause}` }
    return ok({ kit, image, probes: [container, ...probes] })
  } finally {
    await deps.containers.remove({ host: host.name, issue: CHECK_ISSUE, attempt: CHECK_ATTEMPT })
    await link.dropForward(forward)
    await socket?.stop()
    await deps.checkouts.discard(checkout)
  }
}

/** The list as the release holds it. */
export async function readParityList(path: string): Promise<Result<ParityList>> {
  try {
    const list = ParityList.safeParse(await Bun.file(path).json())
    return list.success ? ok(list.data) : err(portError('unreadable', `${path} is no probe list`))
  } catch (error) {
    return err(portError('unreadable', `${path} could not be read: ${String(error)}`))
  }
}

/** The followed repos that stand in a lead's `~/SourceRoot` (`app/lead-refs.ts`), by folder name. */
export async function followedRefNames(
  repos: () => Promise<Result<readonly string[]>>,
  sourceRoot: string,
): Promise<Result<string[]>> {
  const followed = await repos()
  if (!followed.ok) return followed
  const root = await realpath(sourceRoot).catch(() => null)
  const names = await Promise.all(
    followed.value.map(async (repo) => {
      const at = await realpath(repo).catch(() => null)
      return at !== null && dirname(at) === root ? basename(at) : null
    }),
  )
  return ok([...new Set(names.flatMap((name) => name ?? []))])
}

/** One check at a time: every host's uses the same folder names and refs. */
export function checkRoom(deps: CheckRoomDeps): (name: string) => Promise<Result<CheckRoomAnswer, PortError>> {
  let turn: Promise<unknown> = Promise.resolve()

  async function check(name: string): Promise<Result<CheckRoomAnswer, PortError>> {
    const host = deps.hosts(name)
    if (!host) return err(portError('refused', `no step host named ${name} takes leads`))
    // a host that cannot be reached is not red: it stays as it was, and takes no lead while its link is down
    if (!deps.links(name)?.state().up) return err(portError('gone', `the link to ${name} is down`))
    const account = host.accounts[0]
    if (!account) return err(portError('refused', `${name} has no account`))
    const state = await stateOf(deps, host, account)
    if (!state.ok) return state
    const { kit: hostKit, image: hostImage, lacks } = state.value
    const done =
      lacks === null
        ? await run(deps, host, account, state.value)
        : ok({ kit: hostKit, image: hostImage, probes: [{ name: 'container', ok: false, said: lacks }] })
    if (!done.ok) return done
    const { kit, image, probes } = done.value
    const failed = firstFailure(probes)
    const answer: CheckRoomAnswer = {
      host: name,
      ok: failed === null,
      kit,
      image,
      probes,
    }
    const recorded = await deps.record({ ...answer, failed, checkedAt: deps.clock.now() })
    return recorded.ok ? ok(answer) : recorded
  }

  return (name) => {
    const next = turn.then(() => check(name))
    turn = next.catch(() => {})
    return next
  }
}
