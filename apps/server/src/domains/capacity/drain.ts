/** A host the owner drained: no new lead and no new step there until it is returned. */
export interface HostDrain {
  host: string
  reason: string
  drainedAt: Date
  /** from then a lead's turn still running is interrupted; null: a turn takes as long as it takes */
  interruptAt: Date | null
}
