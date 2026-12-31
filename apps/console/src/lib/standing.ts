import { NOW_WORDS, REASON_COUNT_WORDS, type ReasonCount, REASONS, type Standing } from '@software-factory/contract'

export const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`

/** A count as the table words it, with a capital: Queued, At work, Proving. */
export const countLabel = (count: ReasonCount): string => capital(REASON_COUNT_WORDS[count])

/** What a lozenge shows of an open Issue: Running when a lead works on it now, else the count it is in; null for a closed one (no `stands`). */
export const standingState = (stands: Standing | null | undefined): 'running' | ReasonCount | null =>
  !stands ? null : stands.count === 'inWork' && stands.reason === REASONS.working.word ? 'running' : stands.count

/** "paused by you: argo set to drain": the owner's drain, naming what it pauses. */
export const drainWords = (scope: string): string => `${NOW_WORDS.pausedByYou.word}: ${scope} set to drain`
