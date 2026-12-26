// The adapters behind the registry's host block (host.ts): the peer machine over ssh (and its herdr-core), the re-login ask
// command, the wake check's notification. None runs without the block; the code is the dotfiles picker's, as it was.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type HealthRow, type gradeMachine, healthSignature } from './health.ts'
import type { HostPeer, ReloginCandidate } from './policy.ts'
import { cacheDir } from './paths.ts'
import { renderCommand, shQuote } from './host.ts'
import {
  PEER_PUSH_INTERVAL_MS,
  type PeerStreak,
  bumpPeerStreak,
  claimStamp,
  clearPeerStreak,
  peerPushStampPath,
  readPeerStreak,
  releaseStamp,
} from './store.ts'
import { boundedSpawnSync, spawnDetached } from './spawn.ts'

export const HOME_BIN = '$HOME/.local/bin/claude-account'
export const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5']
export const sshBin = () => process.env.CLAUDE_ACCOUNTS_SSH ?? 'ssh' // test seam: ssh reads the real ~/.ssh/config whatever $HOME says
const PEER_USAGE_TIMEOUT_MS = 20_000

/** The peer's `claude-account usage --json` (a pure file read there: it never refreshes, so no loop). Throws when unreachable or garbled. */
export function fetchPeerUsage(peer: HostPeer): unknown {
  const r = boundedSpawnSync(
    sshBin(),
    [...SSH_OPTS, ...peer.ssh, peerCmd(peer, 'usage', `${peer.bin ?? HOME_BIN} usage --json`)],
    { timeoutMs: PEER_USAGE_TIMEOUT_MS },
  )
  if (r.error || r.status !== 0)
    throw new Error(`ssh ${peer.ssh.join(' ')} failed (${r.error?.message ?? `rc=${r.status}`})`)
  return JSON.parse(r.stdout)
}

/** From this many failed runs in a row the import takes the core path, pushes and shows in `health`. */
const PEER_STREAK_LIMIT = 3
const streakWords = (s: PeerStreak) =>
  `ssh failed ${s.count} runs since ${new Date(s.since).toISOString().slice(0, 16)}Z`

/**
 * The import's read of the peer: ssh first on every run (success ends the streak). From the third failed run in a row the
 * same call asks the peer's herdr-core, and a push goes out once per 6 h while the streak lasts. Throws the ssh error
 * when neither path answered.
 */
export function fetchPeerUsageResilient(
  peer: HostPeer,
  o: { now: number; dir?: string; push?: (message: string) => void; log?: (msg: string) => void },
): unknown {
  const dir = o.dir ?? cacheDir()
  try {
    const usage = fetchPeerUsage(peer)
    clearPeerStreak(dir)
    return usage
  } catch (e) {
    const streak = bumpPeerStreak(o.now, dir)
    if (streak.count < PEER_STREAK_LIMIT) throw e
    const usage = peer.herdrCore ? (peerViaCore(peer) ?? peerViaItsCore(peer))?.usage : null
    pushPeerStreak(
      { ...o, dir },
      `Peer ${peer.name}: ${streakWords(streak)}; ${usage ? 'samples now come through its core' : 'no samples this run'}.`,
    )
    if (!usage) throw e
    return usage
  }
}

/** A push is a courtesy: its failure gives the stamp back and never costs the import its samples. */
function pushPeerStreak(
  o: { now: number; dir: string; push?: (message: string) => void; log?: (msg: string) => void },
  message: string,
): void {
  if (!o.push) return
  const stamp = peerPushStampPath(o.dir)
  try {
    if (!claimStamp(stamp, o.now, PEER_PUSH_INTERVAL_MS)) return
    try {
      o.push(message)
    } catch (e) {
      releaseStamp(stamp)
      throw e
    }
  } catch (e) {
    o.log?.(`refresh: peer push failed: ${(e as Error).message}`)
  }
}

/**
 * The peer's rows with the streak on them: a reach row (warn) from the third failed run. A peer that is unreachable
 * already has its (fail) reach row, which takes the words: readers key a row by machine and check.
 */
export function withPeerStreak(rows: HealthRow[], machine: string, dir = cacheDir()): HealthRow[] {
  const streak = readPeerStreak(dir)
  if (!streak || streak.count < PEER_STREAK_LIMIT) return rows
  const words = streakWords(streak)
  const since = new Date(streak.since).toISOString()
  if (rows.some((r) => r.check === 'reach'))
    return rows.map((r) => (r.check === 'reach' ? { ...r, detail: `${r.detail}; ${words}`, since } : r))
  return [{ machine, id: '-', check: 'reach', state: 'warn', detail: words, fix: null, since }, ...rows]
}

/** A peer whose key runs fixed verbs only (word-split, no shell syntax) gets the verb; any other peer takes the shell command. */
const FIXED_VERBS = { usage: 'account-usage', snapshot: 'account-snapshot', core: 'account-snapshot-core' } as const
function peerCmd(peer: HostPeer, verb: keyof typeof FIXED_VERBS, shellCmd: string): string {
  return peer.fixedVerbs ? FIXED_VERBS[verb] : shellCmd
}

const peerScript = (bin: string) => `${bin} usage --json; echo '@@'; ${bin} expiry --json; echo '@@'`
export const PEER_SCRIPT = peerScript(HOME_BIN)

export const parseJson = (t: string) => {
  try {
    return JSON.parse(t)
  } catch {
    return null
  }
}
const hcBin = () => process.env.CLAUDE_ACCOUNTS_HC ?? 'hc' // test seam, like CLAUDE_ACCOUNTS_SSH
const hcOk = (args: string[]) => spawnSync(hcBin(), args, { encoding: 'utf8', timeout: 5_000 })
/**
 * Why a core and not ssh: an ssh session cannot read the mini's login Keychain (rc=36); the core is a launchd GUI-session
 * child and can. Two ways to reach the peer's: (1) this machine's core lists the peer connected (`hc exec --on`), else
 * (2) one ssh hop to the peer and that machine's own core (`hc exec` there). Neither ever starts a core: (1) asks
 * `server status` first, (2) checks launchd on the peer before it runs `hc` (an `hc` call starts a stray core otherwise).
 */
export function peerViaCore(peer: HostPeer) {
  const name = peer.name
  const status = hcOk(['server', 'status', '--json'])
  if (status.error || status.status !== 0) return null
  const ls = hcOk(['machine', 'ls', '--json'])
  if (ls.error || ls.status !== 0) return null
  const machines = (parseJson(ls.stdout) as { machines?: { name: string; state: string }[] } | null)?.machines ?? []
  if (!machines.some((m) => m.name === name && m.state === 'connected')) return null
  const script = `PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"; export PATH; ${peerScript(peer.bin ?? HOME_BIN)}`
  const r = spawnSync(hcBin(), ['exec', '--on', name, '--timeout', '30', 'sh', '-c', script], {
    encoding: 'utf8',
    timeout: 35_000,
  })
  if (r.error || !r.stdout.includes('@@\n')) return null
  return parseSnapshot(r.stdout)
}
/** (2) of the above: ssh to the peer, then its own core. null when the hop, the core (lib/core-up.sh: not up) or the read fails. */
export function peerViaItsCore(peer: HostPeer) {
  const script = `PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"; export PATH; ${peerScript(peer.bin ?? HOME_BIN)}`
  const remote = `PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"; export PATH; bash "$HOME/SourceRoot/dotfiles/scripts/lib/core-up.sh" >/dev/null 2>&1 || exit 99; hc exec --timeout 30 sh -c ${shQuote(script)}`
  const r = spawnSync(sshBin(), [...SSH_OPTS, ...peer.ssh, peerCmd(peer, 'core', remote)], {
    encoding: 'utf8',
    timeout: 40_000,
  })
  if (r.error || r.status !== 0 || !r.stdout.includes('@@\n')) return null
  return parseSnapshot(r.stdout)
}
export function parseSnapshot(stdout: string): Snapshot {
  const [u = '', e = ''] = stdout.split('@@\n')
  return { usage: parseJson(u), expiry: parseJson(e) }
}
/** One machine's `usage` and `expiry` via a shell (local sh, or the peer's core, else ssh); null usage = unreachable. */
export function machineSnapshot(peer: HostPeer | null): ReturnType<typeof parseSnapshot> & { via?: 'core' | 'ssh' } {
  if (!peer) {
    const r = spawnSync('sh', ['-c', PEER_SCRIPT.replaceAll(HOME_BIN, `"${process.execPath}" "${process.argv[1]}"`)], {
      encoding: 'utf8',
      timeout: 30_000,
    })
    return r.status !== 0 && !r.stdout ? { usage: null, expiry: null } : parseSnapshot(r.stdout)
  }
  const viaCore = peer.herdrCore ? (peerViaCore(peer) ?? peerViaItsCore(peer)) : null
  if (viaCore) return { ...viaCore, via: 'core' }
  const r = spawnSync(
    sshBin(),
    [...SSH_OPTS, ...peer.ssh, peerCmd(peer, 'snapshot', peerScript(peer.bin ?? HOME_BIN))],
    {
      encoding: 'utf8',
      timeout: 30_000,
    },
  )
  if (r.status !== 0 && !r.stdout) return { usage: null, expiry: null, via: 'ssh' }
  return { ...parseSnapshot(r.stdout), via: 'ssh' }
}

const NOTIFY_TIMEOUT_MS = 30_000

/**
 * Runs the `notify` command of the wake block ({message}) when the picture of non-ok rows changed, at most once per 12 h
 * for the same one. Only a command that exits 0 within the time limit is stamped: a failed one runs again next time.
 */
export function notifyIfChanged(
  rows: HealthRow[],
  nowMs: number,
  notify: string,
  o: { dir?: string; timeoutMs?: number } = {},
) {
  const sig = healthSignature(rows)
  const stamp = join(o.dir ?? cacheDir(), 'health-notified.json')
  const prev = parseJson(
    (() => {
      try {
        return readFileSync(stamp, 'utf8')
      } catch {
        return ''
      }
    })(),
  ) as { sig?: string; ts?: number } | null
  if (!sig || (prev?.sig === sig && nowMs - (prev.ts ?? 0) < 12 * 3600_000)) return
  const bad = rows
    .filter((r) => r.state !== 'ok')
    .map((r) => `${r.machine}/${r.id}: ${r.detail}`)
    .join('; ')
  const sent = boundedSpawnSync('sh', ['-c', renderCommand(notify, { message: bad.slice(0, 200) })], {
    timeoutMs: o.timeoutMs ?? NOTIFY_TIMEOUT_MS,
  })
  if (sent.error || sent.status !== 0) {
    console.error(`claude-account: wake notice not sent (${sent.error?.message ?? `rc=${sent.status}`})`)
    return
  }
  try {
    mkdirSync(dirname(stamp), { recursive: true })
    writeFileSync(stamp, JSON.stringify({ sig, ts: nowMs }))
  } catch {
    // suppressing a repeat is best-effort
  }
}

type Graded = Parameters<typeof gradeMachine>[1]
export type Snapshot = {
  usage: Graded['usage']
  expiry: Graded['expiry']
}

/** The `reloginAsk` command of the host block ({id}, {reason}), started detached: whatever asks the human is the command's business. */
export const reloginAsk = (command: string) => (c: ReloginCandidate) =>
  spawnDetached(['sh', '-c', renderCommand(command, { id: c.id, reason: c.reason })])

/** The `push` command of the host block ({message}, cut at 300 characters), started detached like the ask. */
export const pushNotice = (command: string) => (message: string) =>
  spawnDetached(['sh', '-c', renderCommand(command, { message: message.slice(0, 300) })])
