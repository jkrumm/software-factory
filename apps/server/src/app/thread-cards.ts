import { CARD_WORDS, cardId, type ThreadMessage, type ThreadStore } from '../domains/threads/thread.ts'

/** The message that shows the card of `ref`, once in a chat; null when the chat showed it before. */
export const addCard = (store: ThreadStore, thread: number, ref: string, at: Date): Promise<ThreadMessage | null> =>
  store.add({
    id: cardId(thread, ref),
    thread,
    plan: null,
    author: 'thread',
    kind: 'news',
    to: null,
    text: ref.startsWith('artifact_') ? CARD_WORDS.document : CARD_WORDS.shipped,
    card: ref,
    at,
  })
