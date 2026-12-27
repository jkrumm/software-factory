import type { Key } from '../kernel/keys.ts'
import { answerId, type ThreadMessage, type ThreadStore } from '../domains/threads/thread.ts'

/** Stores the agent's answer to a message and closes it. A message has one: false when it has one already. */
export async function storeAnswer(
  store: ThreadStore,
  asked: Pick<ThreadMessage, 'n' | 'thread' | 'plan'>,
  said: { text: string; at: Date; sourceSha?: string; id?: Key },
): Promise<boolean> {
  const added = await store.add({
    ...said,
    id: said.id ?? answerId(asked.n),
    thread: asked.thread,
    plan: asked.plan,
    author: 'thread',
    kind: 'answer',
    to: asked.n,
  })
  if (added) await store.answered(asked.n, said.at)
  return added !== null
}
