/**
 * Which chat an act or a trace belongs to. Pure: the caller reads the candidates, each list holding only chats that are
 * on and open, the best first.
 */

/** How long a chat the owner wrote in stays the one that is found for its product. */
export const TALK_DAYS = 14

export interface ChatCandidates {
  /** the chat that holds the plan concerned */
  holder: number | null
  /** of the machine: the Factory's chats with a rhythm, the newest first; else empty */
  rhythm?: readonly number[]
  /** the product's chats he wrote in within TALK_DAYS, the last first */
  talked: readonly number[]
}

/** The first that fits; null: none, so what he says opens a new chat and a trace opens none. */
export const ownerChat = ({ holder, rhythm = [], talked }: ChatCandidates): number | null =>
  holder ?? rhythm[0] ?? talked[0] ?? null
