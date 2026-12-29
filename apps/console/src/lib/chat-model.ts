import { ChatEffort, ChatTier, type ThreadSeatView, type ThreadTiersView } from '@software-factory/contract'
import * as z from 'zod'

/** What he chose for a chat to answer with; null stands for the factory's own choice, which may change later. */
export const ModelChoice = z.object({ tier: ChatTier, effort: ChatEffort })
export type ModelChoice = z.infer<typeof ModelChoice>

/** The choice a pick makes: the factory's own tier and effort together are its choice, not his. */
export const choiceOf = (picked: ModelChoice, factory: ThreadTiersView['default']): ModelChoice | null =>
  picked.tier === factory.tier && picked.effort === factory.effort ? null : picked

/** What answers a chat's next message, as the choice an Undo goes back to. */
export const choiceBefore = ({ next }: ThreadSeatView): ModelChoice | null => {
  const read = ModelChoice.safeParse({ tier: next.tier, effort: next.effort })
  return next.default || !read.success ? null : read.data
}

/** The line under the menu: what a change does to the chat as it stands. */
export function modelNote(chat?: { working: boolean; fresh: boolean }): string {
  if (!chat) return 'From your first message on'
  if (chat.fresh) return 'A fresh agent goes on with the notes'
  if (chat.working) return 'From your next message on. What it does now keeps its model.'
  return 'From your next message on'
}
