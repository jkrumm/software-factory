import type { PortError, Result } from '../../kernel/result.ts'
import type { Cut } from './sentences.ts'

/** What Iris holds of a memo, as far as a word needs it. */
export interface SpokenMemo {
  device: string
  transcript: string | null
  createdAt: string
  /** the sender of a post; absent on what he said */
  from?: string | undefined
  kind?: string | undefined
  /** the conversation it is in */
  threadId?: string | undefined
}

export interface MemoPort {
  /** null: Iris has no such memo */
  memo(id: string): Promise<Result<SpokenMemo | null, PortError>>
}

/** His words behind a write: cut by the factory from his memo, never text the caller sent. */
export interface Word {
  memo: string
  /** `3` or `3-5`, as cut */
  sentences: string
  text: string
  /** what a chat stores: the transcript as it is for the whole memo, else the cut with its quoted lines marked */
  passage: string
  /** sentences of the memo left out before and after; both 0: the whole memo */
  before: number
  after: number
  conversation: string | null
}

/** What the factory keeps of a word on a write. */
export type RecordedWord = Pick<Word, 'memo' | 'sentences' | 'text' | 'conversation'>

export interface HermesWrite {
  at: Date
  route: string
  target: string
  word: RecordedWord | null
}

export interface WordStore {
  add(write: HermesWrite): Promise<void>
  /** newest first */
  list(limit: number): Promise<HermesWrite[]>
}

/** A memo older than this is not his word on what is being written. */
const MEMO_MAX_AGE_MS = 24 * 3_600_000

/** Why a memo is not his word, as a phrase after "memo X"; null when it counts. */
export function memoRefusal(memo: SpokenMemo, rule: { devices: readonly string[]; now: Date }): string | null {
  if (memo.from !== undefined) return 'is a post, not something he said'
  if (memo.kind === 'call') return 'is a call'
  if (!rule.devices.includes(memo.device)) return 'was not spoken on a device of his'
  const at = Date.parse(memo.createdAt)
  if (!(rule.now.getTime() - at < MEMO_MAX_AGE_MS)) return 'is older than 24 hours'
  if (!memo.transcript?.trim()) return 'has no transcript'
  return null
}

export const rangeText = (cut: Pick<Cut, 'from' | 'to'>): string =>
  cut.from === cut.to ? String(cut.from) : `${cut.from}-${cut.to}`
