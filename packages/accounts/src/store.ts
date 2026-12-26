// The per-account cache files under cacheDir() (packages/accounts/docs/accounts.md §Files) and the claim and stamp files beside them.
import {
  appendFileSync,
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import {
  type Backoff,
  type Blocked,
  type Cache,
  type EndpointCall,
  type ObservedReset,
  type Registry,
  type Sample,
  type ShortOrder,
  type FirstStop,
  REFRESH_MIN_MS,
  ID,
  dueIds,
  pollIds,
  DISPROOF_AFTER_MS,
  emptyCache,
  isBlocked,
  isEndpointCall,
  isNum,
  isSample,
  mergeSample,
  noSession,
  weeklyRefused,
  observedReset,
  required,
  settleWeekly,
  staleAfterReset,
} from './policy.ts'
import { type OverrideRecord, type OverrideState, overrideExpired, parseOverrides } from './modes.ts'
import { cacheDir, modesAuditPath, modesPath, orderPath } from './paths.ts'
import { type HistoryTarget, recordHistory } from './history-store.ts'
import { parseShortOrder } from './registry.ts'

export function writeAtomic(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  const fd = openSync(tmp, 'w')
  try {
    writeSync(fd, data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
}

// ── Per-account cache files ────────────────────────────────────────────────────────────────────────────────────
// <id>.sample.json · <id>.exhausted.json · <id>.auth.json · <id>.statusline.json (last statusline feed) · <id>.backoff.json · <id>.blocked.json · <id>.refresh.claim. Every writer replaces only its own
// small file atomically, so there is no lock: two accounts or two kinds never contend, and a lost update on one
// file only costs freshness (the next feed rewrites it).

export const file = (dir: string, id: string, kind: string) => {
  if (!ID.test(id)) throw new Error(`bad account id '${id}'`)
  return join(dir, `${id}.${kind}`)
}
export const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

export function loadCache(dir = cacheDir()): Cache {
  const c = emptyCache()
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return c
  }
  for (const name of names) {
    const [, id, kind] =
      /^([A-Za-z0-9_-]+)\.(sample|exhausted|auth|reset|endpoint|backoff|blocked)\.json$/.exec(name) ?? []
    if (!id || !kind) continue
    const j = readJson(join(dir, name)) as Record<string, unknown> | null
    if (!j) continue
    if (kind === 'sample') {
      if (isSample(j)) c.samples[id] = settleWeekly(j) // a malformed file is dropped, the next feed rewrites it
    } else if (kind === 'endpoint') {
      if (isEndpointCall(j)) (c.endpoint ??= {})[id] = j
    } else if (kind === 'blocked') {
      if (isBlocked(j)) (c.blocked ??= {})[id] = j
    } else if (kind === 'backoff') {
      if (isNum(j.until) && isNum(j.step)) (c.backoff ??= {})[id] = { until: j.until, step: j.step }
    } else if (kind === 'reset') {
      if (isNum(j.at)) (c.resets ??= {})[id] = j as unknown as ObservedReset
    } else if (kind === 'exhausted') {
      if (isNum(j.until) && j.until > 0) {
        c.exhausted[id] = j.until
        if (isNum(j.at)) (c.exhausted_at ??= {})[id] = j.at
      }
    } else if (kind === 'auth' && j.failed === true) {
      c.auth_failed[id] = true
      if (isNum(j.ts)) c.auth_failed_at[id] = j.ts
    }
  }
  return c
}

/** `sessionLimit` false (a plan without a 5 h window): the session half of both the incoming and the stored sample is discarded. */
export function saveSample(
  id: string,
  inc: Sample,
  dir = cacheDir(),
  sessionLimit = true,
  nowMs = Date.now(),
  history?: HistoryTarget,
): { weeklyRefused: boolean } {
  const path = file(dir, id, 'sample.json')
  const prev = readJson(path) as Sample | null
  const seen = readJson(file(dir, id, 'reset.json')) as ObservedReset | null
  // the weekly window a recorded reset closed, read late: kept out so one reset stays one reset
  const stale = isSample(prev) && staleAfterReset(prev, inc, seen ?? undefined)
  const incoming = stale ? { ...inc, w: null, w_reset: null, w_ts: null } : inc
  const before = sessionLimit || !prev ? prev : noSession(prev)
  const after = sessionLimit ? incoming : noSession(incoming)
  const merged = mergeSample(before, after)
  writeAtomic(path, JSON.stringify(merged))
  if (history) {
    try {
      recordHistory(id, isSample(prev) ? prev : null, merged, nowMs, history)
    } catch {
      // the history is a record, never a gate
    }
  }
  // the latest observed weekly reset: what ends an override `until: reset` (packages/accounts/docs/accounts.md §Expiry)
  if (isSample(prev) && observedReset(prev, merged)) {
    const r: ObservedReset = {
      at: nowMs,
      w_before: prev.w,
      w_reset_before: prev.w_reset,
      w_reset_after: merged.w_reset,
    }
    writeAtomic(file(dir, id, 'reset.json'), JSON.stringify(r))
  }
  return { weeklyRefused: weeklyRefused(before, after) }
}

/** What identifies the session behind one statusline feed (`feeds.jsonl`): enough to name it against a wrong reading. */
export interface FeedSource {
  /** `CLAUDE_CONFIG_DIR` as the feed's process had it; null = unset (the default `~/.claude`) */
  config_dir: string | null
  /** whether `CLAUDE_CONFIG_DIR` was set (`config-dir`) or unset, the default `~/.claude` (`default`); the account id is the feed's `--account`, so a mismatch with `config_dir` shows in the line */
  how: 'config-dir' | 'default'
  session: string | null
  claude_pid: string | null
  model: string | null
  cwd: string | null
}

/** Rotation size of the feed log: past it the file becomes `feeds.jsonl.1` (one generation), so the log stays small. */
export const FEED_LOG_MAX_BYTES = 256 * 1024

/**
 * One line per statusline feed: the account it was recorded for, what the feed said, who sent it and whether its weekly figure
 * was left out as impossible. A record, never a gate: the caller catches what this throws.
 */
export function logFeed(
  entry: {
    id: string
    part: { s?: number | null; w?: number | null; s_reset?: number | null; w_reset?: number | null }
    source: FeedSource
    weeklyRefused: boolean
  },
  nowMs: number,
  dir = cacheDir(),
): void {
  const path = join(dir, 'feeds.jsonl')
  try {
    if (statSync(path).size > FEED_LOG_MAX_BYTES) renameSync(path, `${path}.1`)
  } catch {
    // no log yet
  }
  const { id, part, source, weeklyRefused: refused } = entry
  mkdirSync(dir, { recursive: true })
  appendFileSync(
    path,
    `${JSON.stringify({ ts: new Date(nowMs).toISOString(), id, ...source, s: part.s ?? null, w: part.w ?? null, s_reset: part.s_reset ?? null, w_reset: part.w_reset ?? null, w_refused: refused })}\n`,
  )
}

// ── Mode overrides (packages/accounts/docs/accounts.md §Modes) ─────────────────────────────────────────────────────────────────────

/** The override state; a missing or unreadable file is an empty state. */
export const loadOverrides = (path = modesPath()): OverrideState => parseOverrides(readJson(path))

/**
 * Write one account's record (a set, a clear's tombstone, or one adopted from the peer) and its audit line. Each writer
 * replaces the whole small file atomically; two writers at once lose one update at worst, as with the cache files.
 */
export function writeOverride(
  id: string,
  record: OverrideRecord,
  o: { action: 'set' | 'clear' | 'adopt' | 'end'; machine: string; nowMs: number; path?: string },
): void {
  const path = o.path ?? modesPath()
  const state = loadOverrides(path)
  const prev = state.accounts[id] ?? null
  state.accounts[id] = record
  writeAtomic(path, `${JSON.stringify(state, null, 2)}\n`)
  try {
    appendFileSync(
      modesAuditPath(path),
      `${JSON.stringify({ ts: new Date(o.nowMs).toISOString(), machine: o.machine, id, action: o.action, record, prev })}\n`,
    )
  } catch {
    // the audit line is a record, never a gate
  }
}

/**
 * Writes down the overrides that ended (a time that passed, a reset observed): each becomes a tombstone (stamped as the record it ends) with an `end`
 * audit line in modes.jsonl, so the ending is recorded once and `mode` reads the same. Returns the ids it ended.
 */
export function endOverrides(cache: Cache, nowMs: number, o: { machine: string; path?: string }): string[] {
  const state = loadOverrides(o.path)
  const ended: string[] = []
  for (const [id, r] of Object.entries(state.accounts)) {
    if (r.cleared || !overrideExpired(r, cache.samples[id], cache, id, nowMs)) continue
    try {
      writeOverride(
        id,
        { cleared: true, set_at: r.set_at, set_on: r.set_on }, // the record's own stamp: a record set later still wins, and the peer's copy is no newer
        { action: 'end', machine: o.machine, nowMs, path: o.path },
      )
      ended.push(id)
    } catch {
      // the next run tries again
    }
  }
  return ended
}

/** `<id>.exhausted.json`: the mark and when it was made (`at`, epoch ms; absent in a file of an older version), or `until` 0 and when it was disproved. */
interface ExhaustedFile {
  until?: number
  at?: number
  disproved_at?: number
}

const readExhausted = (id: string, dir: string): ExhaustedFile =>
  (readJson(file(dir, id, 'exhausted.json')) as ExhaustedFile | null) ?? {}

/** The later end wins, and the later refusal: `disproveExhausted` counts from the last one. */
export function markExhausted(id: string, untilS: number, dir = cacheDir(), atMs = Date.now()): void {
  const { until = 0, at = 0 } = readExhausted(id, dir)
  writeAtomic(
    file(dir, id, 'exhausted.json'),
    JSON.stringify({ until: Math.max(untilS, until), at: Math.max(atMs, at) }),
  )
}

/**
 * The peer's mark, unless this machine disproved it: the two machines import each other's marks, so a cleared one would come
 * straight back. A mark the peer made after the proof counts; a peer of an older version sends no time, and its mark reads as the old one.
 */
export function importExhausted(
  id: string,
  untilS: number,
  atMs: number | null,
  dir = cacheDir(),
  nowMs = Date.now(),
): void {
  const { until = 0, disproved_at: disproved } = readExhausted(id, dir)
  if (disproved !== undefined && (atMs === null || atMs <= disproved)) return
  // an undated copy of the standing mark is no new refusal
  if (atMs === null && until >= untilS) return
  markExhausted(id, untilS, dir, atMs ?? nowMs)
}

/** Every window of the answer must stand below this: an account at a wall reads 100 there. */
const DISPROOF_BELOW = 90

/**
 * Ends a limit mark the endpoint's own answer contradicts. A session refused for another reason (a throttle, or a stop booked
 * on the account its lead had just left) marked an account at 58 % out for three days while it answered every prompt
 * (2026-12-20). Only the endpoint counts here: a lagging session's statusline figure is what the mark is there to overrule.
 */
export function disproveExhausted(id: string, answer: Sample, nowMs: number, dir = cacheDir()): boolean {
  const { until = 0, at = 0 } = readExhausted(id, dir)
  if (until * 1000 <= nowMs || nowMs - at < DISPROOF_AFTER_MS) return false
  const used = [answer.s, answer.w, ...(answer.limits ?? []).map((l) => l.percent)].filter(isNum)
  if (used.length === 0 || used.some((percent) => percent >= DISPROOF_BELOW)) return false
  writeAtomic(file(dir, id, 'exhausted.json'), JSON.stringify({ until: 0, disproved_at: nowMs }))
  return true
}

/** When this machine last proved the account's login (a sample from its own token, or `loggedIn: true`); null = never. */
export function readVerified(id: string, dir = cacheDir()): number | null {
  const ts = (readJson(file(dir, id, 'verified.json')) as { ts?: unknown } | null)?.ts
  return isNum(ts) ? ts : null
}

export function markVerified(id: string, nowMs: number, dir = cacheDir()): void {
  writeAtomic(file(dir, id, 'verified.json'), JSON.stringify({ ts: nowMs }))
}

/** How this machine's last usage-endpoint call for `id` ended: what `usage --json` and `health` say instead of guessing at the token. */
export function recordEndpoint(id: string, call: EndpointCall, dir = cacheDir()): void {
  writeAtomic(file(dir, id, 'endpoint.json'), JSON.stringify(call))
}

/** The closure of a refused subscription (`<id>.blocked.json`): the first 403 keeps its time, a later one only refreshes the excerpt. */
export function writeBlocked(id: string, b: Blocked, dir = cacheDir()): void {
  writeAtomic(file(dir, id, 'blocked.json'), JSON.stringify(b))
}

export function clearBlocked(id: string, dir = cacheDir()): void {
  try {
    unlinkSync(file(dir, id, 'blocked.json'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

export function writeBackoff(id: string, b: Backoff, dir = cacheDir()): void {
  writeAtomic(file(dir, id, 'backoff.json'), JSON.stringify(b))
}

export function clearBackoff(id: string, dir = cacheDir()): void {
  try {
    unlinkSync(file(dir, id, 'backoff.json'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

/** Records the auth verdict; a no-op when it already says the same. */
export function setAuthFailed(id: string, failed: boolean, nowMs: number, dir = cacheDir()): void {
  const path = file(dir, id, 'auth.json')
  const cur = (readJson(path) as { failed?: boolean } | null)?.failed === true
  if (!failed && !cur) return // a repeated failure still rewrites the mark: its ts restarts the retry cooldown
  writeAtomic(path, JSON.stringify({ failed, ts: nowMs }))
}

/** When a statusline last fed the account (`<id>.statusline.json`); null when never or unreadable. */
export function lastFeedAt(id: string, dir = cacheDir()): number | null {
  try {
    const { ts } = JSON.parse(readFileSync(file(dir, id, 'statusline.json'), 'utf8')) as { ts?: unknown }
    return typeof ts === 'number' ? ts : null
  } catch {
    return null
  }
}

/**
 * Statusline feed: a window the payload omits keeps its previous value and timestamp (so it is never presented as
 * fresh). A live statusline proves the login works, so it also clears a recorded auth failure.
 */
export function recordSample(
  id: string,
  part: { s?: number | null; w?: number | null; s_reset?: number | null; w_reset?: number | null },
  nowMs: number,
  dir = cacheDir(),
  sessionLimit = true,
  history?: HistoryTarget,
): { weeklyRefused: boolean } {
  const has = (v: number | null | undefined): v is number => typeof v === 'number'
  const { weeklyRefused: refused } = saveSample(
    id,
    {
      s: part.s ?? null,
      s_reset: has(part.s) ? (part.s_reset ?? null) : null,
      s_ts: has(part.s) ? nowMs : null,
      w: part.w ?? null,
      w_reset: has(part.w) ? (part.w_reset ?? null) : null,
      w_ts: has(part.w) ? nowMs : null,
      src: 'statusline',
    },
    dir,
    sessionLimit,
    nowMs,
    history,
  )
  setAuthFailed(id, false, nowMs, dir)
  // The sample's `src` flips to "oauth" when a refresh lands later, so the verify suite reads this stamp for "a statusline fed it".
  writeAtomic(file(dir, id, 'statusline.json'), JSON.stringify({ ts: nowMs }))
  return { weeklyRefused: refused }
}

export const RELOGIN_ASK_INTERVAL_MS = 24 * 3600_000
export const RELOGIN_CAP_INTERVAL_MS = 3600_000
export const RELOGIN_PUSH_INTERVAL_MS = 6 * 3600_000
export const reloginStampPath = (dir: string, id: string) => file(dir, id, 'relogin-ask.json')
export const reloginPushStampPath = (dir: string, id: string) => file(dir, id, 'relogin-push.json')
export const reloginCapPath = (dir: string) => join(dir, 'relogin-ask.cap')

// The peer import's failed ssh runs, one file per machine (not per account), and the stamp of its push.
export const PEER_PUSH_INTERVAL_MS = 6 * 3600_000
export const peerPushStampPath = (dir: string) => join(dir, 'peer-push.json')
const peerStreakPath = (dir: string) => join(dir, 'peer-streak.json')
export interface PeerStreak {
  count: number
  /** the first failed run of the streak, ms */
  since: number
}
export function readPeerStreak(dir = cacheDir()): PeerStreak | null {
  const v = readJson(peerStreakPath(dir)) as Partial<PeerStreak> | null
  return isNum(v?.count) && isNum(v.since) ? { count: v.count, since: v.since } : null
}
export function bumpPeerStreak(nowMs: number, dir = cacheDir()): PeerStreak {
  const cur = readPeerStreak(dir)
  const next = { count: (cur?.count ?? 0) + 1, since: cur?.since ?? nowMs }
  writeAtomic(peerStreakPath(dir), JSON.stringify(next))
  return next
}
export function clearPeerStreak(dir = cacheDir()): void {
  releaseStamp(peerStreakPath(dir))
}

/**
 * Claim a time stamp file atomically: exclusive create (private temp file hard-linked into place, so a reader never
 * sees a stamp without its time). A stamp younger than `intervalMs` means someone already holds the slot; an older,
 * unreadable or future one is replaced (unlink + exclusive create: of two racing replacers exactly one wins).
 */
export function claimStamp(path: string, nowMs: number, intervalMs: number): boolean {
  mkdirSync(dirname(path), { recursive: true })
  const create = (): boolean => {
    const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    writeFileSync(tmp, JSON.stringify({ ts: nowMs }))
    try {
      linkSync(tmp, path)
      return true
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      return false
    } finally {
      unlinkSync(tmp)
    }
  }
  if (create()) return true
  const ts = (readJson(path) as { ts?: unknown } | null)?.ts
  if (isNum(ts) && nowMs - ts >= 0 && nowMs - ts < intervalMs) return false
  try {
    unlinkSync(path)
  } catch {
    return false // someone else replaced it first
  }
  return create()
}
export const releaseStamp = (path: string) => {
  try {
    unlinkSync(path)
  } catch {
    // already gone
  }
}

/**
 * Claim the per-account refresh: exclusive create of <id>.refresh.claim (content = claim time). A claim younger than
 * REFRESH_MIN_MS is the 5-min budget; an older one is stale and replaced. Racing replacers may both win: one
 * duplicate refresh at worst.
 */
export function claimRefresh(
  reg: Registry,
  ids: string[],
  nowMs: number,
  cache: Cache,
  dir = cacheDir(),
  manualRetry = false,
  all = false,
  poll = false,
): string[] {
  mkdirSync(dir, { recursive: true })
  // Exclusive create WITH content: write a private temp file, then hard-link it into place (fails with EEXIST if
  // the claim exists), so a concurrent reader never sees a claim without its timestamp.
  const create = (path: string) => {
    const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    writeFileSync(tmp, String(nowMs))
    try {
      linkSync(tmp, path)
    } finally {
      unlinkSync(tmp)
    }
  }
  // `all` (the daily login keepalive): every enabled account, whatever its sample age; the claim budget still applies.
  const candidates = all
    ? Object.keys(reg.accounts).filter((id) => required(reg.accounts, id).enabled)
    : poll
      ? pollIds(reg, cache, nowMs) // the poller: its cadence replaces the freshness test, the retry blocks still hold
      : dueIds(reg, cache, nowMs, manualRetry)
  return candidates.filter((id) => {
    if (!ids.includes(id)) return false
    const path = file(dir, id, 'refresh.claim')
    try {
      create(path)
      return true
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    let at: number
    try {
      at = Number(readFileSync(path, 'utf8').trim())
    } catch {
      return false // the claim vanished or is unreadable: someone else is on it
    }
    if (Number.isFinite(at) && nowMs - at <= REFRESH_MIN_MS) return false
    try {
      unlinkSync(path)
      create(path)
      return true
    } catch {
      return false // lost the replacement race
    }
  })
}

export function releaseClaim(id: string, dir = cacheDir()): void {
  try {
    unlinkSync(file(dir, id, 'refresh.claim'))
  } catch {
    // already gone
  }
}

/**
 * The order as last set, {} when it never was. A file that does not parse throws: an order switched off must not read as
 * the default, which is on.
 */
export function loadOrder(path = orderPath()): Partial<ShortOrder> {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw cause
  }
  const parsed = parseShortOrder(JSON.parse(text))
  if (typeof parsed === 'string') throw new Error(`${path}: ${parsed}`)
  return parsed
}

export const writeOrder = (order: ShortOrder, path = orderPath()) => writeAtomic(path, `${JSON.stringify(order)}\n`)

const firstStopPath = (order: string) => join(dirname(order), 'order-first-stop.json')

/** The first time the order stopped something on this machine; null when it never did. */
export function loadFirstStop(order = orderPath()): FirstStop | null {
  let text: string
  try {
    text = readFileSync(firstStopPath(order), 'utf8')
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw cause
  }
  return JSON.parse(text) as FirstStop
}

export const writeFirstStop = (stop: FirstStop, order = orderPath()) =>
  writeAtomic(firstStopPath(order), `${JSON.stringify(stop)}\n`)
