import { WENT_ON } from '@software-factory/contract'
import { ASKED_KINDS, type ThreadMessage } from './thread.ts'

/**
 * Splitting, joining and passing on (`app/thread-moves.ts`). Pure: what each may be done with.
 */

/** A joined chat can be put back this long. */
export const UNDO_MS = 60 * 60_000

/** What a join moved, kept on the joined chat so that it can be put back. */
export interface JoinMoved {
  messages: number[]
  plans: string[]
  rhythm: boolean
  /** the message that carried both notes to the other agent */
  note: number
}

/** Why the message cannot be passed on or split off; null when it can. */
export function moveRefusal(message: Pick<ThreadMessage, 'author' | 'kind' | 'n'>, passed: boolean): string | null {
  // the factory's own asks (to close, a join's pages) belong to their chat
  if (!ASKED_KINDS.includes(message.kind) || message.author === 'factory')
    return `message ${message.n} is not one to the agent`
  return passed ? `message ${message.n} went on to another chat already` : null
}

export const joinText = (input: { from: number; title: string; theirs: string; ours: string }): string =>
  [
    `Chat ${input.from} "${input.title}" was joined into this one. Its plans, rhythm and open messages are here now.`,
    'Write one page of notes from both (factory thread notes --write) and name what contradicts.',
    '',
    'Its notes:',
    input.theirs,
    '',
    'Your notes:',
    input.ours,
  ].join('\n')

export const wentOnWords = (title: string): string => `${WENT_ON}${title}`
