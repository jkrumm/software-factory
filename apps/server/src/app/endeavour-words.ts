import type { AgwPort } from '../kernel/agw.ts'
import { type Key } from '../kernel/keys.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { WORKFLOWS } from '../kernel/workflows.ts'
import { NIGHT_ID, shaOf, type EndeavourReading, type StoredWords } from '../read/endeavours.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** A paragraph is rewritten at most this often, however its figures move. */
export const WORDS_GAP_MS = 3_600_000
/** After a failed call the same call is not made again for this long (the view shows the figures alone meanwhile). */
export const WORDS_RETRY_MS = 10 * 60_000
/** A paragraph is cut here: the model was asked for two or three sentences. */
const WORDS_MAX_CHARS = 700
/** agw takes at most 64 items in one call; the night is always one of them. */
const BATCH = 64

const ENDEAVOUR_ASK =
  "Two or three plain sentences for the owner's morning look at one long-running endeavour: what moved, what waits and why, when the next thing is released. Use only the figures and titles given; invent nothing; no markup."
const NIGHT_ASK =
  'Three plain sentences for the owner: what happened while he was away (shipped, regressed, dropped, filed, incidents). Use only the figures and titles given; invent nothing; no markup.'

/** One paragraph to store. */
export interface WrittenWords {
  id: string
  sha: string
  words: string
  at: Date
}

export interface EndeavourWordsStore {
  save(entries: readonly WrittenWords[]): Promise<void>
}

export interface EndeavourWordsDeps {
  agw: AgwPort
  uow: UnitOfWork<{ endeavourWords: EndeavourWordsStore }>
  /** the paragraphs stored so far (`read/endeavours.ts`) */
  stored: () => Promise<Map<string, StoredWords>>
  now: () => Date
}

/** An id the paragraph is stored under, and its figures' hash: what decides whether it is written. */
interface Subject {
  id: string
  sha: string
  text: string
  context: string
}

/**
 * Writes the living summaries: for each endeavour (and the night) whose figures differ from those its stored paragraph was
 * written from, and whose paragraph is an hour old or missing, one `agw digest` call for all of them together, then stores
 * what came back. A failed call, or an item agw answered with an error, stores nothing: the view shows the figures alone
 * and the call is made again after ten minutes. Never throws, never runs twice at once, and is never awaited by a read.
 */
export function endeavourWords(deps: EndeavourWordsDeps): { refresh(reading: EndeavourReading): Promise<void> } {
  let running = false
  const failedAt = new Map<string, number>()

  async function write(reading: EndeavourReading): Promise<void> {
    const now = deps.now()
    const stored = await deps.stored()
    const subjects: Subject[] = [
      { id: NIGHT_ID, sha: reading.night.sha, text: reading.night.brief, context: NIGHT_ASK },
      ...reading.endeavours.map((e) => ({ id: e.id, sha: e.sha, text: e.brief, context: ENDEAVOUR_ASK })),
    ]
    const due = subjects
      .filter((subject) => {
        const had = stored.get(subject.id)
        if (had?.sha === subject.sha) return false
        if (had && now.getTime() - had.writtenAt.getTime() < WORDS_GAP_MS) return false
        const failed = failedAt.get(subject.id)
        return failed === undefined || now.getTime() - failed >= WORDS_RETRY_MS
      })
      .slice(0, BATCH)
    if (due.length === 0) return

    const items = due.map((subject, n) => ({
      id: `i${n}`,
      kind: 'window' as const,
      text: subject.text,
      context: subject.context,
    }))
    // the retry bucket keeps a call made again after a failure from being the failed run agw already holds
    const call: Key = WORKFLOWS.endeavourWords.key(
      shaOf(due.map((subject) => `${subject.id}=${subject.sha}`).join('\n')),
      Math.floor(now.getTime() / WORDS_RETRY_MS),
    )
    const answer = await deps.agw.run('endeavourWords', items, call)
    if (!answer.ok) {
      for (const subject of due) failedAt.set(subject.id, now.getTime())
      return
    }
    const written: WrittenWords[] = []
    due.forEach((subject, n) => {
      const paragraph = answer.value.results.find((result) => result.id === `i${n}`)?.paragraph?.trim()
      if (!paragraph) {
        failedAt.set(subject.id, now.getTime())
        return
      }
      failedAt.delete(subject.id)
      written.push({ id: subject.id, sha: subject.sha, words: paragraph.slice(0, WORDS_MAX_CHARS), at: now })
    })
    if (written.length === 0) return
    const saved: Result<null, PortError> = await deps.uow.run(async ({ endeavourWords: store }) => {
      await store.save(written)
      return ok(null)
    })
    if (!saved.ok) for (const entry of written) failedAt.set(entry.id, now.getTime())
  }

  return {
    async refresh(reading) {
      if (running) return
      running = true
      try {
        await write(reading)
      } catch {
        // the words are decoration: any failure leaves the figures alone
      } finally {
        running = false
      }
    },
  }
}
