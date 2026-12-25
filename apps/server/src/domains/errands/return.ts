import { z } from 'zod'
import type { CollabActor } from '../../kernel/events.ts'
import type { IssueId } from '../../kernel/ids.ts'
import { scrub } from '../../kernel/scrub.ts'
import type { ErrandRecord, ExchangeLine } from './ports.ts'

/** How many lines of the chain an Errand carries. */
const EXCHANGE_MAX = 6

/** Who returns an Errand: the lead of an Issue that raised or joined it, the asker of a request by its key, or a person or their delegate. */
export type Returner =
  | { kind: 'lead'; issueId: IssueId }
  | { kind: 'asker'; key: string }
  | { kind: 'actor'; by: CollabActor }

/** What the caller says: what he tried (`I tried: …`), or words of his own. Exactly one. */
export const ReturnWords = z
  .object({ tried: z.string().trim().min(1).max(2000).optional(), say: z.string().trim().min(1).max(2000).optional() })
  .refine((body) => (body.tried === undefined) !== (body.say === undefined), {
    message: 'an errand return needs exactly one of --tried "<what you ran and what it said>" or --say "<words>"',
  })

export const whoOf = (returner: Returner, errand: ErrandRecord): string => {
  if (returner.kind === 'lead') return `lead of ${returner.issueId}`
  if (returner.kind === 'asker') return errand.source ?? 'asker'
  return returner.by
}

/**
 * Why this caller may not return this Errand, or null. The owner returns any closed one (a check closed it: still
 * needed); everyone else one that was handed back or answered.
 */
export function returnRefusal(
  errand: ErrandRecord,
  returner: Returner,
  mine: boolean,
): { kind: 'not_yours' | 'invalid'; detail: string } | null {
  if (returner.kind === 'lead' && !mine)
    return {
      kind: 'not_yours',
      detail: `Errand ${errand.id} is not ${returner.issueId}'s: a lead returns only an Errand its own Issue raised or joined`,
    }
  if (returner.kind === 'asker' && !(errand.issueId === null && errand.requestKey === returner.key))
    return {
      kind: 'not_yours',
      detail: `Errand ${errand.id} is not the request under key ${JSON.stringify(returner.key)}`,
    }
  if (!errand.doneAt)
    return { kind: 'invalid', detail: `Errand ${errand.id} is still open: there is nothing to return` }
  const owner = returner.kind === 'actor' && (returner.by === 'owner' || returner.by === 'owner:hermes')
  if (!owner && errand.closedKind !== 'turned_back' && !errand.answered)
    return {
      kind: 'invalid',
      detail: `Errand ${errand.id} was not handed back or answered (${errand.closedKind ?? 'closed'}): only the owner returns such a one. Raise a new one if the need is real.`,
    }
  return null
}

/** The chain's words after this return: what the closed one carried, how it was closed, and what is said now. */
export function exchangeAfter(errand: ErrandRecord, now: { who: string; at: Date; words: string }): ExchangeLine[] {
  const closing =
    errand.doneNote && errand.doneAt
      ? [{ who: errand.closedBy ?? 'factory', at: errand.doneAt.toISOString(), words: errand.doneNote }]
      : []
  return [
    ...(errand.exchange ?? []),
    ...closing,
    { who: now.who, at: now.at.toISOString(), words: scrub(now.words) },
  ].slice(-EXCHANGE_MAX)
}
