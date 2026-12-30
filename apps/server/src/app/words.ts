import { cutSentences, numberSentences, parseRange, passageOf, type Sentence } from '../domains/words/sentences.ts'
import {
  type HermesWrite,
  memoRefusal,
  type MemoPort,
  rangeText,
  type SpokenMemo,
  type Word,
  type WordStore,
} from '../domains/words/word.ts'
import type { Clock } from '../kernel/clock.ts'
import { reportLine } from '../kernel/telemetry.ts'

export type MemoRead =
  | { kind: 'read'; memo: SpokenMemo; sentences: Sentence[]; refusal: string | null }
  /** Iris is not set up here, or did not answer */
  | { kind: 'unset' | 'down' | 'unknown' }

/** What a write's named memo came to: his word, none and why, or a range the memo does not have. */
export type Said =
  | { kind: 'word'; word: Word; note: string }
  /** `unread`: Iris was not set up or did not answer, so another try may count it */
  | { kind: 'none'; why: string; unread?: true }
  | { kind: 'outside'; why: string }

const UNREAD = {
  unset: 'cannot be read: Iris is not set up',
  down: 'cannot be read: Iris did not answer',
  unknown: 'is unknown to Iris',
} as const

export interface Words {
  read(id: string): Promise<MemoRead>
  say(input: { memo: string; sentences: string | undefined }): Promise<Said>
  record(write: Omit<HermesWrite, 'at'>): Promise<void>
  list(limit: number): Promise<HermesWrite[]>
}

/** An id of Iris's; anything else is no memo, and is never put into a path. */
const MEMO_ID = /^[\w-]{1,64}$/

export function words(deps: {
  iris: MemoPort | null
  devices: readonly string[]
  store: WordStore
  clock: Clock
}): Words {
  const { iris, devices, store, clock } = deps

  const read = async (id: string): Promise<MemoRead> => {
    if (!MEMO_ID.test(id)) return { kind: 'unknown' }
    if (!iris) return { kind: 'unset' }
    const found = await iris.memo(id)
    if (!found.ok) {
      reportLine('warn', `memo not read: ${found.error.detail}`, 'words.memo_unread')
      return { kind: 'down' }
    }
    const memo = found.value
    if (!memo) return { kind: 'unknown' }
    return {
      kind: 'read',
      memo,
      sentences: numberSentences(memo.transcript ?? ''),
      refusal: memoRefusal(memo, { devices, now: clock.now() }),
    }
  }

  return {
    read,

    async say({ memo, sentences }) {
      const none = (why: string): Extract<Said, { kind: 'none' }> => ({
        kind: 'none',
        why: `no word of his: memo ${memo} ${why}`,
      })
      const found = await read(memo)
      if (found.kind !== 'read')
        return found.kind === 'unknown' ? none(UNREAD.unknown) : { ...none(UNREAD[found.kind]), unread: true }
      if (found.refusal !== null) return none(found.refusal)
      const range = sentences === undefined ? null : parseRange(sentences)
      const cut = sentences !== undefined && !range ? null : cutSentences(found.sentences, range)
      if (!cut)
        return {
          kind: 'outside',
          why: `sentences ${sentences} are not in memo ${memo}: it has ${found.sentences.length} (factory word show ${memo})`,
        }
      if (cut.text === '') return none(`holds only quoted material in sentences ${rangeText(cut)}`)
      const widened = cut.widenedTo === null ? '' : `, widened to ${cut.widenedTo} by a correction that follows`
      return {
        kind: 'word',
        word: {
          memo,
          sentences: rangeText(cut),
          text: cut.text,
          passage: cut.before + cut.after === 0 ? (found.memo.transcript ?? '') : passageOf(found.sentences, cut),
          before: cut.before,
          after: cut.after,
          conversation: found.memo.threadId ?? null,
        },
        note: `his word: sentences ${rangeText(cut)} of memo ${memo}${widened}; ${cut.before} before, ${cut.after} after`,
      }
    },

    record: (write) => store.add({ ...write, at: clock.now() }),
    list: (limit) => store.list(limit),
  }
}
