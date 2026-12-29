import type { ChatTier, Effort, ThreadSeatView, ThreadTiersView, Tier } from '@software-factory/contract'
import { CHAT_EFFORTS, CHAT_TIERS } from '@software-factory/contract'

/**
 * Which tier and effort a chat answers with. A chat holds the owner's choice or none (the factory's own, the `thread`
 * row of the role table); a session keeps what it started on. Tiers stay words here: the launcher maps one to a model.
 */
export interface ChatSeat {
  tier: Tier
  effort: Effort
}

/** What one session holds that a read of the seat needs. */
export interface SeatedSession {
  /** null: it started before a chat could be set, on the factory's own choice */
  seat: ChatSeat | null
  transcript: string | null
}

const NAMES: Readonly<Record<Tier, string>> = {
  open: 'Open',
  'open-light': 'Open light',
  'open-lead': 'Open lead',
  'open-strong': 'Open strong',
  haiku: 'Haiku',
  sonnet: 'Sonnet',
  opus: 'Opus',
}

const LINES: Readonly<Record<ChatTier, string>> = {
  haiku: 'Fastest and lightest, for short questions and lookups.',
  sonnet: 'Everyday work: most questions, planning and filing work.',
  opus: 'Strongest, for hard judgment and long conversations.',
}

export const shownSeat = ({ tier, effort }: ChatSeat) => ({ tier, effort, name: `${NAMES[tier]}, ${effort}` })

export const sameSeat = (a: ChatSeat, b: ChatSeat): boolean => a.tier === b.tier && a.effort === b.effort

export function seatView(input: {
  chosen: ChatSeat | null
  session: SeatedSession | null
  factory: ChatSeat
}): ThreadSeatView {
  const { chosen, session, factory } = input
  const next = chosen ?? factory
  const now = session ? (session.seat ?? factory) : null
  return {
    now: now && shownSeat(now),
    next: { ...shownSeat(next), default: chosen === null },
    switch: now && !sameSeat(now, next) ? (session?.transcript ? 'same_talk' : 'fresh_agent') : null,
  }
}

/** The tiers a chat may be set to; `unavailable`: why no account can serve one now. */
export const tiersView = (factory: ChatSeat, unavailable: string | null): ThreadTiersView => ({
  tiers: CHAT_TIERS.map((tier) => ({
    tier,
    name: NAMES[tier],
    line: LINES[tier],
    default: tier === factory.tier,
    unavailable,
  })),
  efforts: [...CHAT_EFFORTS],
  default: shownSeat(factory),
})
