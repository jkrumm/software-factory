/**
 * What a slot's command is told of the slot run above it (`FACTORY_SLOT_HOLDER`), for a `factory slot run` it starts itself:
 * `basalt-apple-slot` asks for the Apple class from inside the slot a lead's hook put around `make check-apple`, and drops
 * `FACTORY_SLOT_ACTIVE` to do it. Two rules come of it: an Apple step under a holder of the Apple class runs in that class
 * (it would otherwise wait for its own caller), one at a time, and the time a nested call waits in the line is not counted against the
 * holder's run limit. Both count only for a descendant of the holder: a process that left its tree (the late simulator
 * shutdown) holds nothing. A nested call also names the holder's server slot (`SlotBody.under`): while it waits or runs,
 * the holder takes no place, and it goes on without queueing when the call ends.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { releaseLock, tryTake } from './pid-lock.ts'
import { alivePid, readProcesses } from './process-tree.ts'

export const HOLDER_ENV = 'FACTORY_SLOT_HOLDER'

const Holder = z.object({
  pid: z.number().int().positive(),
  /**
   * Set where it, or a holder above it, holds the Apple class: the lock its Apple steps take one at a time, so two of
   * them under one holder (`make -j2`) never run at once. A step running in its turn hands its own command a new one.
   */
  turn: z.string().min(1).optional(),
  /** its server slot's id, which a nested call names so this holder takes no place meanwhile; none without a server grant */
  id: z.string().min(1).optional(),
  /** where the nested calls note their waits */
  waits: z.string().min(1),
})
export type Holder = z.infer<typeof Holder>

/** `unread`: a holder was told and whether this process is under it cannot be read, with why. */
export type Above = { kind: 'none' } | { kind: 'held'; holder: Holder } | { kind: 'unread'; why: string }

export async function holderAbove({
  env,
  list = readProcesses,
}: {
  env: Readonly<Record<string, string | undefined>>
  list?: typeof readProcesses
}): Promise<Above> {
  const told = env[HOLDER_ENV]
  if (!told) return { kind: 'none' }
  let holder: Holder
  try {
    holder = Holder.parse(JSON.parse(told))
  } catch {
    return { kind: 'unread', why: `${HOLDER_ENV} does not parse` }
  }
  const rows = await list()
  if (rows === null) return { kind: 'unread', why: 'ps failed' }
  const parents = new Map(rows.map((row) => [row.pid, row.ppid]))
  const seen = new Set<number>()
  for (let pid = parents.get(process.pid); pid !== undefined && pid > 1 && !seen.has(pid); pid = parents.get(pid)) {
    if (pid === holder.pid) return { kind: 'held', holder }
    seen.add(pid)
  }
  return { kind: 'none' }
}

/** The turn lock a holder of the Apple class makes for the steps under it. */
export const turnOf = (waits: string): string => join(waits, `apple-${process.pid}.lock`)

type Turn = { release: () => void } | { failed: string }

/**
 * Waits for the turn and takes it. This wait is no line wait and counts against the holder's run limit: it is the holder's
 * own step running, and leaving it out would let a hung one with another behind it run for ever. `onHeld` is asked while a
 * live process has the turn, or reclaims it: false ends the call with null.
 */
export function takeTurn(input: { lock: string; pollMs: number }): Promise<Turn>
export function takeTurn(input: { lock: string; pollMs: number; onHeld: () => boolean }): Promise<Turn | null>
export async function takeTurn({
  lock,
  pollMs,
  onHeld,
}: {
  lock: string
  pollMs: number
  onHeld?: () => boolean
}): Promise<Turn | null> {
  for (;;) {
    const tried = tryTake(lock)
    if (tried === 'taken') return { release: () => releaseLock(lock) }
    // released or retaken while we looked
    if (tried === 'retry') continue
    if ('failed' in tried && !tried.transient) return { failed: tried.failed }
    // another caller's reclaim counts as held
    if (onHeld?.() === false) return null
    await new Promise<void>((resolve) => setTimeout(resolve, pollMs))
  }
}

/** Notes that this process waits in the line from now; the returned call ends the note. */
export function noteWait({ dir, warn }: { dir: string; warn: (line: string) => void }): () => void {
  const path = join(dir, `${process.pid}-${crypto.randomUUID()}`)
  const from = Date.now()
  const write = (text: string): void => {
    try {
      writeFileSync(path, text)
    } catch (error) {
      warn(`factory: this wait is not noted, so it counts against the outer run limit (${String(error)})\n`)
    }
  }
  write(`${from}`)
  return () => write(`${from} ${Date.now()}`)
}

/**
 * For how long of `since`..`now` some nested call waited: waits that overlap count once, the open wait of a dead process
 * not at all. `unread`: the notes cannot be read, with why.
 */
export function queuedMs({
  dir,
  since,
  now,
}: {
  dir: string
  since: number
  now: number
}): { ms: number } | { unread: string } {
  const waits: [number, number][] = []
  try {
    // notes are `<pid>-<uuid>`; the turn locks beside them are no notes
    for (const name of readdirSync(dir).filter((entry) => /^\d/.test(entry))) {
      const [from, to] = readFileSync(join(dir, name), 'utf8').split(' ').map(Number)
      // a note caught between its creation and its text
      if (!from) continue
      const end = to ?? (alivePid(Number.parseInt(name, 10)) ? now : from)
      waits.push([Math.max(from, since), Math.min(end, now)])
    }
  } catch (error) {
    return { unread: String(error) }
  }
  let ms = 0
  let counted = since
  for (const [from, to] of waits.sort((a, b) => a[0] - b[0])) {
    if (to <= counted) continue
    ms += to - Math.max(from, counted)
    counted = to
  }
  return { ms }
}
