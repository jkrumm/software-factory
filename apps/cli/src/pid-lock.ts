import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { isFixEntry, QUEUE_ENTRY } from '@software-factory/contract'
import { join } from 'node:path'

/** A lock path that reads EINVAL (not yet a readable symlink) is read again this often, for at most ~1 s. */
const READ_RETRIES = 100
const READ_RETRY_MS = 10

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * When the process with this pid started, as `ps` prints it (one second apart at best), or undefined when it is gone or
 * `ps` cannot tell. A pid the system gave to another process later has another start time. `ps` prints the time in its
 * caller's zone, so it runs without `TZ` (the host's zone): two callers must read one process alike, or a live holder
 * reads as dead.
 */
export function startTimeOf(pid: number): string | undefined {
  try {
    const { TZ: _callersZone, ...env } = process.env
    const out = Bun.spawnSync(['ps', '-o', 'lstart=', '-p', String(pid)], {
      env: { ...env, LC_ALL: 'C' },
      stdout: 'pipe',
      stderr: 'ignore',
    })
    if (out.exitCode !== 0) return undefined
    return out.stdout.toString().trim().replace(/\s+/g, ' ') || undefined
  } catch {
    return undefined
  }
}

/** A process named by its pid and, when known, its start time: `<pid>` or `<pid>@<start>`. */
interface Identity {
  pid: number
  start?: string
}

const identityText = (identity: Identity): string =>
  identity.start === undefined ? String(identity.pid) : `${identity.pid}@${identity.start}`

/** The identity a lock or entry text names: a bare pid (written before start times) or `<pid>@<start>`; undefined otherwise. */
function parseIdentity(text: string): Identity | undefined {
  const match = /^([0-9]+)(?:@([^/]+))?$/.exec(text)
  const pid = Number(match?.[1])
  if (!match || !(pid > 0)) return undefined
  return match[2] === undefined ? { pid } : { pid, start: match[2] }
}

let self: Identity | undefined
/** This process: its pid and start time, read once. */
function selfIdentity(): Identity {
  if (self) return self
  const start = startTimeOf(process.pid)
  self = start === undefined ? { pid: process.pid } : { pid: process.pid, start }
  return self
}

/**
 * Whether the named process is still the one that named itself: its pid is alive and, when both start times are known,
 * they are the same. A start time that cannot be read now counts for the holder (never reclaim on a guess); a bare pid
 * has no start time and is judged by the pid alone.
 */
function identityAlive(identity: Identity): boolean {
  if (!alive(identity.pid)) return false
  if (identity.start === undefined) return true
  const now = startTimeOf(identity.pid)
  return now === undefined || now === identity.start
}

const exists = (path: string): boolean => {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

export const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The process a lock names, `gone` when it was released a moment ago, or why it cannot be read (never reclaimed). */
function holderOf(lock: string): { identity: Identity } | { gone: true } | { unreadable: string } {
  let target: string | undefined
  // EINVAL ("not a symlink") on a path another process just created or replaced is transient under load: the link is
  // not readable yet. Read again for a moment; one that stays a non-link is unreadable, never reclaimed.
  for (let attempt = 0; target === undefined; attempt++) {
    try {
      target = readlinkSync(lock)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return { gone: true }
      if (code !== 'EINVAL' || attempt >= READ_RETRIES) return { unreadable: reason(error) }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, READ_RETRY_MS)
    }
  }
  const identity = parseIdentity(target)
  return identity ? { identity } : { unreadable: `its target is "${target}", not a pid` }
}

/** A reclaim takes milliseconds: a `.reclaim` directory this old belongs to a reclaimer that died. */
const STALE_RECLAIM_MS = 30_000

/** Removes a stale reclaim directory; true when it did (or another caller just had). */
function staleReclaim(reclaim: string): boolean {
  try {
    if (Date.now() - statSync(reclaim).mtimeMs < STALE_RECLAIM_MS) return false
    rmdirSync(reclaim)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

/**
 * One try at a lock, a symlink to our pid and start time (`symlinkSync` is atomic and the holder is in place from the first
 * moment). `taken`: ours. `held`: a live process has it (`holder` names it, pid and start time). `retry`: it was released or retaken while we looked, look again at once.
 * `failed`: it cannot be created or read; `transient` marks a reclaim another caller is in the middle of, which a later
 * try may find done.
 * A holder that is dead is reclaimed, one reclaimer at a time (`<lock>.reclaim`, a `mkdir`).
 */
export function tryTake(
  lock: string,
): 'taken' | 'retry' | { held: number; holder: string } | { failed: string; transient?: true } {
  const mine = identityText(selfIdentity())
  try {
    symlinkSync(mine, lock)
    return 'taken'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return { failed: `cannot create ${lock}: ${reason(error)}` }
  }
  const holder = holderOf(lock)
  if ('gone' in holder) return 'retry'
  if ('unreadable' in holder) return { failed: `cannot read ${lock}: ${holder.unreadable}` }
  if (identityAlive(holder.identity)) return { held: holder.identity.pid, holder: identityText(holder.identity) }

  const reclaim = `${lock}.reclaim`
  try {
    mkdirSync(reclaim)
  } catch (error) {
    // A reclaimer killed between its mkdir and rmdir leaves the directory behind for good: one far older than any
    // reclaim takes is removed, and the lock looked at again.
    if (staleReclaim(reclaim)) return 'retry'
    return {
      failed: `cannot reclaim ${lock}: ${reclaim} (${reason(error)}); someone else is reclaiming, or a crashed reclaim needs a manual rm`,
      transient: true,
    }
  }
  try {
    // Under the reclaim lock: look again, and remove the lock only if its holder is still dead.
    if (exists(lock)) {
      const again = holderOf(lock)
      if ('unreadable' in again) return { failed: `cannot read ${lock}: ${again.unreadable}` }
      if ('identity' in again) {
        if (identityAlive(again.identity)) return { held: again.identity.pid, holder: identityText(again.identity) }
        rmSync(lock, { force: true })
      }
    }
    symlinkSync(mine, lock)
    return 'taken'
  } catch (error) {
    // Taking needs no reclaim lock, so another caller may have taken it since the removal: look again.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'retry'
    return { failed: `cannot take ${lock}: ${reason(error)}` }
  } finally {
    rmdirSync(reclaim)
  }
}

/** The pid a lock names; undefined when it is free or unreadable. */
export function lockPid(lock: string): number | undefined {
  const holder = holderOf(lock)
  return 'identity' in holder ? holder.identity.pid : undefined
}

/** Removes the lock only while it still names this process. */
export function releaseLock(lock: string): void {
  const holder = holderOf(lock)
  if (!('identity' in holder) || holder.identity.pid !== process.pid) return
  const { start } = holder.identity
  if (start === undefined || start === selfIdentity().start) rmSync(lock, { force: true })
}

/**
 * The line of waiters for a lock: one entry file per waiter in a directory beside it. An entry's name is its request
 * time (ms, 15 digits), pid and a random suffix, so the names sort in the order the waiters asked; its text is the
 * waiter's pid and start time. Written under a dot name and renamed in, so a reader never sees half of one.
 */
/** A dot file a crashed waiter left half-written. */
const STALE_TMP_MS = 30_000

/** Joins the line with an entry naming the request time; `failed` is why it cannot (the caller refuses, never guesses). */
export function enterLine(dir: string, requestedAt: number): { entry: string } | { failed: string } {
  const entry = `${String(requestedAt).padStart(15, '0')}-${process.pid}-${Math.random().toString(16).slice(2, 10)}`
  const tmp = join(dir, `.${entry}`)
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(tmp, identityText(selfIdentity()), { flag: 'wx' })
    renameSync(tmp, join(dir, entry))
    return { entry }
  } catch (error) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      // nothing was written
    }
    return { failed: `cannot join the line in ${dir}: ${reason(error)}` }
  }
}

/** Leaves the line (an entry of this process, already gone is fine). */
export function leaveLine(dir: string, entry: string): void {
  rmSync(join(dir, entry), { force: true })
}

/**
 * The entries of live waiters that asked before `entry`, oldest first. An entry whose process is dead (gone, or its pid
 * under another start time) is removed on the way, by whoever sees it. `failed`: the directory or an entry is unreadable,
 * or ours is gone.
 */
export function waitersAhead(dir: string, entry: string): { ahead: string[] } | { failed: string } {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (error) {
    return { failed: `cannot read the line in ${dir}: ${reason(error)}` }
  }
  const ahead: string[] = []
  let found = false
  for (const name of names.sort()) {
    if (name.startsWith('.')) {
      removeStaleTmp(join(dir, name))
      continue
    }
    if (!QUEUE_ENTRY.test(name)) return { failed: `cannot read the line in ${dir}: ${name} is not an entry` }
    if (name === entry) {
      found = true
      break
    }
    let text: string
    try {
      text = readFileSync(join(dir, name), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      return { failed: `cannot read entry ${join(dir, name)}: ${reason(error)}` }
    }
    const identity = parseIdentity(text)
    if (!identity) return { failed: `cannot read entry ${join(dir, name)}: ${JSON.stringify(text)} is not a pid` }
    if (identityAlive(identity)) ahead.push(name)
    else rmSync(join(dir, name), { force: true })
  }
  return found ? { ahead } : { failed: `our entry ${entry} is gone from ${dir}` }
}

/** Whether a live landing that fixes a red default branch stands in the line in `dir`; a line that is not there holds none. */
export function fixInLine(dir: string): boolean {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  return names.some((name) => isFixEntry(name) && entryAlive(dir, name))
}

/** Whether the entry `name` of the line in `dir` is there and its process still runs; nothing is removed. */
export function entryAlive(dir: string, name: string): boolean {
  try {
    const identity = parseIdentity(readFileSync(join(dir, name), 'utf8'))
    return identity !== undefined && identityAlive(identity)
  } catch {
    return false
  }
}

function removeStaleTmp(path: string): void {
  try {
    if (Date.now() - statSync(path).mtimeMs >= STALE_TMP_MS) rmSync(path, { force: true })
  } catch {
    // gone already
  }
}
