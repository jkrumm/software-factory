import {
  ANSWER_MS,
  ASK_TEXT,
  askId,
  codeLines,
  type EndingFacts,
  holdsOf,
  type Lines,
  linesId,
  linesText,
  mayEnd,
} from '../domains/threads/ending.ts'
import type { PlanLook } from '../domains/threads/news.ts'
import { ENDED_QUIET, isTalk, type ThreadStore } from '../domains/threads/thread.ts'
import { storeAnswer } from './thread-answer.ts'

/**
 * Closing a chat (`docs/architecture.md` "Chats"), on the caller's transaction and under the chat's lock: what the
 * three lines have to say is stored, the ask to close is answered, and the chat ends. A second closing finds it ended.
 */
export async function finish(
  store: ThreadStore,
  thread: number,
  input: { at: Date; why: string; lines: Lines; author: 'thread' | 'factory'; ask: { n: number } | null },
): Promise<string | null> {
  const text = linesText(input.lines) || null
  if (text !== null)
    await store.add({
      id: linesId(thread, input.at),
      thread,
      plan: null,
      author: input.author,
      kind: 'news',
      to: null,
      text,
      at: input.at,
    })
  const asked = input.ask && (await store.get(input.ask.n))
  if (asked && !asked.answeredAt) await storeAnswer(store, asked, { text: text ?? 'This chat ended.', at: input.at })
  await store.end(thread, { at: input.at, why: input.why, words: text })
  return text
}

/**
 * What the pass makes of one open chat: nothing, the ask to its agent, or, after an hour without an answer (at once with
 * no account to run it on), the closing by code. True when a message was stored.
 */
export async function endingStep(
  store: ThreadStore,
  thread: number,
  looks: ReadonlyMap<string, PlanLook>,
  now: Date,
): Promise<boolean> {
  await store.lock(thread)
  const chat = await store.thread(thread)
  if (chat?.endedAt !== null) return false
  // a talk is never asked to close; a probe's is, so one a broken run left open does not stay
  if (isTalk(chat) && !(await store.probe(thread))) return false
  // a chat nobody has written in waits for him: asking it to close would start its agent
  if (!(await store.spoken(thread))) return false
  const { facts, ask } = await store.endingFacts(thread)
  if (!mayEnd(facts, looks, now)) return false
  const asked = ask && ask.storedAt >= facts.since ? ask : null
  if (!asked) {
    const added = await store.add({
      id: askId(thread, facts.since),
      thread,
      plan: null,
      author: 'factory',
      kind: 'message',
      to: null,
      text: ASK_TEXT,
      at: now,
    })
    return added !== null
  }
  const noAccount = asked.heldWhy?.startsWith('no account') === true
  if (!noAccount && now.getTime() - asked.storedAt.getTime() < ANSWER_MS) return false
  await finish(store, thread, {
    at: now,
    why: ENDED_QUIET,
    lines: codeLines(facts, looks),
    author: 'factory',
    ask: asked,
  })
  return true
}

/** What keeps a chat from ending, in words, for the agent that asks to end it itself. */
export const keptBy = (facts: EndingFacts, looks: ReadonlyMap<string, PlanLook>, now: Date): string[] => [
  ...(facts.pinned ? ['he pinned it'] : []),
  ...holdsOf(facts, looks, now),
]
