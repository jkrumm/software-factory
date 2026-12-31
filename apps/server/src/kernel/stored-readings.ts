import { writeGeneration } from './fresh-for.ts'
import { reportLine } from './telemetry.ts'

/**
 * Sums too slow for a first look, kept as their last answer: a loop renews each one, so a poll is answered from memory, and
 * the answer is stored outside the process, so the first poll after a restart is too. An answer says its own time.
 * Only a Console poll is answered from here; without a store (as in a test) every route reads as it is asked.
 */

/** Where the last answers outlive the process (`adapters/files/reading-files.ts`). */
export interface ReadingStore {
  /** null: none stored */
  load(name: string): Promise<string | null>
  save(name: string, text: string): Promise<void>
}

/** An answer older than this is not served: the caller waits for a new one, as before there was a store. */
const SERVE_AT_MOST_MS = 3_600_000

export interface ReadingSpec<T> {
  /** the name in the store */
  name: string
  /** how old an answer grows before it is renewed */
  everyMs: number
  /** the keys kept; absent, one answer is kept for whatever key was asked last */
  keys?: readonly string[]
  /** with one answer kept: whether it may be given to another key while that key is read; absent, to any */
  serves?: (kept: string, asked: string) => boolean
  /** a stored value back from JSON; throws on one of an older shape */
  parse: (value: unknown) => T
  /** null: not wired, which is never kept */
  read: (key: string) => Promise<T | null>
  /** how a key that is not kept is read; absent, `read` */
  other?: (key: string) => Promise<T | null>
  /** false: the value is given to its caller and never replaces a kept one (a source that was away) */
  keeps?: (value: T) => boolean
  /** a write of a person's side changes what it says: after one, the next ask reads anew */
  freshAfterWrite?: boolean
  /**
   * With `freshAfterWrite`: the kept answer of the same key is given to the first ask after a write and read anew behind it,
   * so that ask does not wait. For what no click of a person moves by much.
   */
  behindAfterWrite?: boolean
  /**
   * A cheap mark of the rows the answer lists, asked at every ask: a kept answer made under another mark is never served,
   * the ask waits for a new one. For what must not miss a thing that was just written by anyone, the server's own passes too.
   */
  stamp?: () => Promise<string>
}

export type Reading<T> = (key: string) => Promise<T | null>

export function storedReadings(options: { store: ReadingStore; now?: () => number }) {
  const { store } = options
  const now = options.now ?? Date.now
  const renewals: (() => Promise<void>)[] = []

  const reading = <T>(spec: ReadingSpec<T>): Reading<T> => {
    const kept = new Map<string, { value: T; at: number; writes: number; stamp: string }>()
    const stampOf = spec.stamp ?? (() => Promise.resolve(''))
    /** the keys asked for or found stored: what the loop keeps warm. One nobody has asked is never read ahead. */
    const known = new Set<string>()
    const know = (key: string) => {
      if (only) known.clear()
      known.add(key)
    }
    const running = new Map<string, { run: Promise<T | null>; writes: number; stamp: string }>()
    const writes = () => (spec.freshAfterWrite ? writeGeneration() : 0)
    /** when each key was last read, whatever came of it: a source that is away is not asked again before it is due */
    const tried = new Map<string, { at: number; writes: number; stamp: string; value: T | null }>()
    const recent = (key: string, stamp: string) => {
      const last = tried.get(key)
      return last?.writes === writes() && last.stamp === stamp && now() - last.at < spec.everyMs ? last : null
    }
    const only = spec.keys === undefined
    const holds = (key: string) => only || spec.keys?.includes(key) === true

    const loaded = (async () => {
      try {
        const text = await store.load(spec.name)
        if (text === null) return
        const entries = JSON.parse(text) as [string, { value: unknown; at: number; stamp?: string }][]
        for (const [key, one] of entries) {
          if (!holds(key)) continue
          // known before it is parsed: one of an older shape is read again at once
          know(key)
          kept.set(key, { value: spec.parse(one.value), at: one.at, writes: writes(), stamp: one.stamp ?? '' })
        }
      } catch (error) {
        reportLine('warn', `the stored reading ${spec.name} is not used: ${String(error)}`, 'reading.load_failed')
      }
    })()

    const keep = (key: string, value: T, written: number, stamp: string) => {
      if (only) kept.clear()
      kept.set(key, { value, at: now(), writes: written, stamp })
      void store.save(spec.name, JSON.stringify([...kept])).catch((error: unknown) => {
        reportLine('warn', `the reading ${spec.name} is not stored: ${String(error)}`, 'reading.save_failed')
      })
    }

    /** `stamp` is the mark asked before the read, so a row written while it runs makes the next ask read again */
    const renew = (key: string, stamp: string): Promise<T | null> => {
      const written = writes()
      const joined = running.get(key)
      if (joined?.writes === written && joined.stamp === stamp) return joined.run
      const attempt = { at: now(), writes: written, stamp, value: null as T | null }
      tried.set(key, attempt)
      const run = spec
        .read(key)
        .then((value) => {
          if (value === null) return value
          if (spec.keeps?.(value) === false) attempt.value = value
          else keep(key, value, written, stamp)
          return value
        })
        .finally(() => {
          if (running.get(key)?.run === run) running.delete(key)
        })
      running.set(key, { run, writes: written, stamp })
      return run
    }

    const behind = (key: string, stamp: string) => {
      renew(key, stamp).catch((error: unknown) => {
        reportLine(
          'warn',
          `renewing ${spec.name} failed, the kept answer is served: ${String(error)}`,
          'reading.failed',
        )
      })
    }

    renewals.push(async () => {
      await loaded
      for (const key of known) {
        const failed = (error: unknown) => {
          reportLine('warn', `renewing ${spec.name} failed: ${String(error)}`, 'reading.failed')
        }
        const stamp = await stampOf().catch(failed)
        if (stamp === undefined) continue
        const one = kept.get(key)
        if (one?.writes === writes() && one.stamp === stamp && now() - one.at < spec.everyMs) continue
        if (recent(key, stamp)) continue
        await renew(key, stamp).catch(failed)
      }
    })

    const get = async (key: string): Promise<T | null> => {
      if (!holds(key)) return (spec.other ?? spec.read)(key)
      await loaded
      know(key)
      const stamp = await stampOf()
      // one answer for the last key asked: another key's is served once while its own is read
      const other = only ? [...kept].find(([held]) => spec.serves?.(held, key) !== false)?.[1] : undefined
      const one = kept.get(key) ?? other
      const waits = one?.writes !== writes() && !(spec.behindAfterWrite === true && kept.has(key))
      if (!one || waits || one.stamp !== stamp || now() - one.at >= SERVE_AT_MOST_MS)
        return recent(key, stamp)?.value ?? renew(key, stamp)
      const due = one.writes !== writes() || !kept.has(key) || now() - one.at >= spec.everyMs
      if (due && !recent(key, stamp)) behind(key, stamp)
      return one.value
    }
    return get
  }

  return {
    reading,
    /** Renews what is due, one after another so it never loads the host side by side. The server's pass calls it. */
    async renewDue(): Promise<void> {
      for (const renewal of renewals) await renewal()
    },
  }
}

export type StoredReadings = ReturnType<typeof storedReadings>
