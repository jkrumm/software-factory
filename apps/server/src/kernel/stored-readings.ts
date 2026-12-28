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
}

export type Reading<T> = (key: string) => Promise<T | null>

export function storedReadings(options: { store: ReadingStore; now?: () => number }) {
  const { store } = options
  const now = options.now ?? Date.now
  const renewals: (() => Promise<void>)[] = []

  const reading = <T>(spec: ReadingSpec<T>): Reading<T> => {
    const kept = new Map<string, { value: T; at: number; writes: number }>()
    /** the keys asked for or found stored: what the loop keeps warm. One nobody has asked is never read ahead. */
    const known = new Set<string>()
    const know = (key: string) => {
      if (only) known.clear()
      known.add(key)
    }
    const running = new Map<string, { run: Promise<T | null>; writes: number }>()
    const writes = () => (spec.freshAfterWrite ? writeGeneration() : 0)
    /** when each key was last read, whatever came of it: a source that is away is not asked again before it is due */
    const tried = new Map<string, { at: number; writes: number; value: T | null }>()
    const recent = (key: string) => {
      const last = tried.get(key)
      return last?.writes === writes() && now() - last.at < spec.everyMs ? last : null
    }
    const only = spec.keys === undefined
    const holds = (key: string) => only || spec.keys?.includes(key) === true

    const loaded = (async () => {
      try {
        const text = await store.load(spec.name)
        if (text === null) return
        const entries = JSON.parse(text) as [string, { value: unknown; at: number }][]
        for (const [key, one] of entries) {
          if (!holds(key)) continue
          // known before it is parsed: one of an older shape is read again at once
          know(key)
          kept.set(key, { value: spec.parse(one.value), at: one.at, writes: writes() })
        }
      } catch (error) {
        reportLine('warn', `the stored reading ${spec.name} is not used: ${String(error)}`, 'reading.load_failed')
      }
    })()

    const keep = (key: string, value: T, written: number) => {
      if (only) kept.clear()
      kept.set(key, { value, at: now(), writes: written })
      void store.save(spec.name, JSON.stringify([...kept])).catch((error: unknown) => {
        reportLine('warn', `the reading ${spec.name} is not stored: ${String(error)}`, 'reading.save_failed')
      })
    }

    const renew = (key: string): Promise<T | null> => {
      const written = writes()
      const joined = running.get(key)
      if (joined?.writes === written) return joined.run
      const attempt = { at: now(), writes: written, value: null as T | null }
      tried.set(key, attempt)
      const run = spec
        .read(key)
        .then((value) => {
          if (value === null) return value
          if (spec.keeps?.(value) === false) attempt.value = value
          else keep(key, value, written)
          return value
        })
        .finally(() => {
          if (running.get(key)?.run === run) running.delete(key)
        })
      running.set(key, { run, writes: written })
      return run
    }

    const behind = (key: string) => {
      renew(key).catch((error: unknown) => {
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
        const one = kept.get(key)
        if (one?.writes === writes() && now() - one.at < spec.everyMs) continue
        if (recent(key)) continue
        await renew(key).catch((error: unknown) => {
          reportLine('warn', `renewing ${spec.name} failed: ${String(error)}`, 'reading.failed')
        })
      }
    })

    const get = async (key: string): Promise<T | null> => {
      if (!holds(key)) return (spec.other ?? spec.read)(key)
      await loaded
      know(key)
      // one answer for the last key asked: another key's is served once while its own is read
      const one = kept.get(key) ?? (only ? [...kept.values()][0] : undefined)
      const waits = one?.writes !== writes() && !(spec.behindAfterWrite === true && kept.has(key))
      if (!one || waits || now() - one.at >= SERVE_AT_MOST_MS) return recent(key)?.value ?? renew(key)
      const due = one.writes !== writes() || !kept.has(key) || now() - one.at >= spec.everyMs
      if (due && !recent(key)) behind(key)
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
