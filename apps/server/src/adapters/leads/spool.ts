import { readdir, rename, rm, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { HookEventBody } from '@software-factory/contract'
import {
  isRetiredKind,
  parseSpool,
  parseSummary,
  type SpoolLine,
  summarize,
  tryLock,
} from '@software-factory/contract/spool'
import { parseLeadKey } from '../../domains/leads/names.ts'
import { reportLine } from '../../kernel/telemetry.ts'

/** The sessions a spool directory holds, as the database names them: a file is its session, encoded. */
function sessionsOf(files: readonly string[]): string[] {
  const sessions: string[] = []
  for (const file of files) {
    const match = /^(.+)\.jsonl(\.retired)?$/.exec(file)
    if (!match?.[1]) continue
    try {
      sessions.push(decodeURIComponent(match[1]))
    } catch {
      // Not a name a hook wrote: its lines are not skipped, they go to the sink as before.
    }
  }
  return sessions
}

/** An acknowledged spool larger than this is rotated once its session has been quiet for `QUIET_MS`. */
const ROTATE_BYTES = 64 * 1024
const QUIET_MS = 60_000
/** An acknowledged spool this long quiet is rotated whatever its size, so the walk holds only the sessions of late. */
const IDLE_MS = 6 * 3_600_000
/** How long a rotation waits for a hook that holds a session's lock. */
const LOCK_WAIT_MS = 500
/**
 * The lines of a spool no hook has written for this long go: they are in the database, and without this the directory
 * only grows. A lead's sums go with them, since its name is one attempt's and by then Claude Code has deleted the
 * transcript a resume would need. Any other name is used again (a team member's `team-<member>`), so its sums stay, or
 * its next session would reissue keys the database holds.
 */
const KEEP_MS = 30 * 24 * 3_600_000
/** The age check stats every file, so it does not run on every pass. */
const EXPIRE_EVERY_MS = 3_600_000

export interface ReplayResult {
  /** spool files walked */
  files: number
  /** lines read, whether they were new to the database or not */
  lines: number
  /** lines skipped for good: not an event, not valid, or refused by the database as data it can never store */
  rejected: number
  rotated: string[]
  /** spools whose lines went for age */
  expired: string[]
}

/** A statement the database refused because of the data itself (SQLSTATE class 22: a NUL, a lone surrogate, ...): retrying cannot help. */
function isDataError(error: unknown): boolean {
  const errno = (error as { errno?: unknown } | null)?.errno
  return typeof errno === 'string' && errno.startsWith('22')
}

/** The sink lost the database, or it did not answer in time: no line of any file can be stored now. */
function isDown(error: unknown): boolean {
  const kind = (error as { kind?: unknown } | null)?.kind
  return kind === 'timeout' || kind === 'gone'
}

/**
 * Reads the spool directory the hooks append to and stores what the server has not yet acknowledged. A hook that
 * could not reach the server (or ran while it was down) lost nothing: its line is here. The unique key makes the
 * live post and the replay of the same line one event.
 *
 * "Acknowledged" is a byte offset per file, in memory: a restart starts again from zero, and its first pass skips the lines
 * whose keys the database already holds (one read of them, `knownKeys`). Rotation keeps what is re-read small. A rotated file leaves `<file>.base` behind, the
 * hook's count of turns and of the current turn's events, so numbering carries on where it was.
 */
export class SpoolReplayer {
  private readonly acked = new Map<string, number>()
  /** the keys the database held when the first pass began; null after that pass, and when none was asked for */
  private known: ReadonlySet<string> | null = null
  private primed = false
  private expiredAt = 0
  private running: Promise<ReplayResult> | null = null

  /**
   * `sink` stores a batch of lines and throws if it could not: the offset only moves past lines it took. An error of kind
   * `timeout` or `gone` says the database is not there.
   */
  constructor(
    private readonly options: {
      dir: string
      sink: (lines: SpoolLine[]) => Promise<void>
      /** the keys stored for these sessions: read once, by the first pass after a start; it throws when it cannot read */
      knownKeys?: (sessions: string[]) => Promise<ReadonlySet<string>>
      now: () => Date
      rotateBytes?: number
      quietMs?: number
      idleMs?: number
    },
  ) {}

  /** One walk at a time: a call made while one runs gets that one's result. */
  replay(): Promise<ReplayResult> {
    this.running ??= this.walk().finally(() => {
      this.running = null
    })
    return this.running
  }

  private async walk(): Promise<ReplayResult> {
    const result: ReplayResult = { files: 0, lines: 0, rejected: 0, rotated: [], expired: [] }
    const files = await readdir(this.options.dir).catch(() => [] as string[])
    // A failed read leaves the first pass for the next one: nothing has been replayed yet.
    if (!this.primed) this.known = this.options.knownKeys ? await this.options.knownKeys(sessionsOf(files)) : null
    try {
      // A rotation that died between moving the file and storing its tail leaves `.retired`: store it, then let it go.
      for (const left of files.filter((f) => f.endsWith('.jsonl.retired'))) await this.recover(left, result)
      for (const file of files.filter((f) => f.endsWith('.jsonl')).sort()) {
        result.files++
        try {
          await this.replayFile(file, result)
        } catch (error) {
          if (isDown(error)) throw error
          // One unreadable file, or one line the database refuses, must not hold up the others.
          console.error('spool replay failed', { file, error: error instanceof Error ? error.message : String(error) })
        }
      }
    } catch (error) {
      // Down: the next pass is a first pass again, with the keys read anew.
      this.known = null
      this.primed = false
      throw error
    }
    this.known = null
    this.primed = true
    await this.expireIfDue(result)
    return result
  }

  private async expireIfDue(result: ReplayResult): Promise<void> {
    const now = this.options.now().getTime()
    if (now - this.expiredAt < EXPIRE_EVERY_MS) return
    this.expiredAt = now
    const files = await readdir(this.options.dir).catch(() => [] as string[])
    // A rotated spool is its `.base` alone, so both names count.
    const spools = new Set(files.map((f) => f.replace(/\.base$/, '')).filter((f) => f.endsWith('.jsonl')))
    for (const file of spools) {
      try {
        await this.expire(file, now, result)
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        reportLine('error', `spool expiry failed: ${file}: ${why}`, 'leads.spool_expiry_failed')
      }
    }
  }

  private async expire(file: string, now: number, result: ReplayResult): Promise<void> {
    const path = join(this.options.dir, file)
    const size = async () => (await stat(path).catch(() => null))?.size
    const lead = parseLeadKey(file.slice(0, -'.jsonl'.length)) !== null
    const before = await size()
    // sums that stay: nothing left to remove
    if (before === undefined && !lead) return
    const written = await stat(before === undefined ? `${path}.base` : path)
    if (now - written.mtimeMs < KEEP_MS) return
    // Lines the database has not taken stay.
    if (before !== undefined && this.acked.get(file) !== before) return

    const release = await tryLock(path, LOCK_WAIT_MS)
    if (!release) return
    try {
      // A hook may have written while the lock was awaited.
      if ((await size()) !== before) return
      if (!lead) await this.sum(path, await Bun.file(path).text())
      await rm(path, { force: true })
      if (lead) await rm(`${path}.base`, { force: true })
    } finally {
      release()
    }
    this.acked.delete(file)
    result.expired.push(file)
  }

  private async recover(left: string, result: ReplayResult): Promise<void> {
    try {
      await this.ingest(left, join(this.options.dir, left), 0, result)
      await unlink(join(this.options.dir, left))
    } catch (error) {
      if (isDown(error)) throw error
      console.error('spool recovery failed', {
        file: left,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private async replayFile(file: string, result: ReplayResult): Promise<void> {
    const path = join(this.options.dir, file)
    const info = await stat(path)
    this.acked.set(file, await this.ingest(file, path, Math.min(this.acked.get(file) ?? 0, info.size), result))
    await this.rotateIfDue(file, path, result)
  }

  /** Stores the whole lines from `from` on and returns the offset they end at. */
  private async ingest(file: string, path: string, from: number, result: ReplayResult): Promise<number> {
    const size = (await stat(path)).size
    if (size <= from) return from
    const text = await Bun.file(path).slice(from, size).text()
    // Only whole lines: a write in flight ends without its newline and is read on the next pass.
    const whole = text.slice(0, text.lastIndexOf('\n') + 1)
    // One line at a time: a line that can never be stored is skipped (counted, logged without its payload), so it cannot
    // hold the offset and the lines behind it. Any other failure (the database gone) stops here and the offset stays.
    const raws = whole.split('\n')
    for (const [index, raw] of raws.entries()) {
      if (!raw) continue
      const [event] = parseSpool(raw)
      // A kind a release removed, written by a session that started before it: nothing to store, and no fault to log.
      if (event && isRetiredKind(event.kind)) continue
      if (!event || !HookEventBody.safeParse(event).success) {
        await this.reject(path, from, index, 'not a valid event', result)
        continue
      }
      result.lines++
      // The first pass: a key the database holds is an event stored already, so the sink would store nothing.
      if (this.known?.has(event.key)) continue
      try {
        await this.options.sink([event])
      } catch (error) {
        if (!isDataError(error)) throw error
        await this.reject(path, from, index, `refused by the database (${(error as { errno: string }).errno})`, result)
      }
    }
    return from + Buffer.byteLength(whole)
  }

  private async reject(path: string, from: number, index: number, why: string, result: ReplayResult): Promise<void> {
    result.rejected++
    const before = from ? (await Bun.file(path).slice(0, from).text()).split('\n').length - 1 : 0
    console.error('spool line rejected', { file: path, line: before + index + 1, why })
  }

  /** Adds the lines to the sums in `<path>.base`. */
  private async sum(path: string, text: string): Promise<void> {
    const base = parseSummary(
      await Bun.file(`${path}.base`)
        .text()
        .catch(() => ''),
    )
    await Bun.write(`${path}.base.tmp`, JSON.stringify(summarize(base, parseSpool(text))))
    await rename(`${path}.base.tmp`, `${path}.base`)
  }

  /**
   * Fully acknowledged, and quiet for a minute when large or for hours at any size: its sums go to `.base` and the file
   * is retired.
   */
  private async rotateIfDue(file: string, path: string, result: ReplayResult): Promise<void> {
    const info = await stat(path)
    const { rotateBytes = ROTATE_BYTES, quietMs = QUIET_MS, idleMs = IDLE_MS } = this.options
    if (this.acked.get(file) !== info.size) return
    if (this.options.now().getTime() - info.mtimeMs < (info.size < rotateBytes ? idleMs : quietMs)) return

    // Under the hooks' lock: no hook counts or appends between the sums and the move. Busy means try again next pass.
    const release = await tryLock(path, LOCK_WAIT_MS)
    if (!release) return
    const retired = `${path}.retired`
    try {
      const whole = await Bun.file(path).text()
      // Every line in the file is summed; one written since the acknowledgement (by a hook that went without the lock)
      // is stored below, before the file goes.
      await this.sum(path, whole)
      await rename(path, retired)
      // The offset was the old file's: a new one starts at zero, whether or not the tail below is stored.
      this.acked.delete(file)
      // A hook that had the file open when it moved may still have appended: its line is counted too.
      const after = await Bun.file(retired).text()
      if (after.length > whole.length) await this.sum(path, after.slice(whole.length))
    } finally {
      release()
    }
    // Out of the lock: the hooks are writing the new file while the database takes the old one's tail.
    await this.ingest(file, retired, info.size, result)
    await unlink(retired)
    result.rotated.push(file)
  }
}
