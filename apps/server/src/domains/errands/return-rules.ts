import { type ErrandRaised, raiseRefusal } from './errand.ts'
import { requestRefusal } from './request-refusal.ts'

/**
 * A return that passes new fields is a new ask in the old one's place: it is refused by the same shape rules as a raise
 * (an Issue's Errand) or a request (none). Null when none of them refuses.
 */
export function changedReturnRefusal(
  merged: ErrandRaised & { host: NonNullable<ErrandRaised['host']> | null },
  issueHeld: boolean,
  macbook: string | null,
): string | null {
  if (issueHeld) return raiseRefusal(merged, macbook)?.detail ?? null
  return requestRefusal({ ...merged, host: merged.host ?? 'any' }, macbook, false)?.detail ?? null
}
