/** How many sessions start again at once: the resume of conversations on this host uses the same figure. */
const REVIVALS_AT_ONCE = 3

/**
 * The starts over shells, at most `REVIVALS_AT_ONCE` at a time across every pass of this process. A lead that already
 * waits for a place or starts is not queued again: passes overlap (`LEADS_LOOP`), and a second try behind a failed one
 * would spend the lead's tries in seconds.
 */
export class LeadRevivals {
  private readonly taken = new Set<string>()
  private readonly waiting: (() => void)[] = []
  private busy = 0

  /** Runs the step once a place is free; does nothing for a lead that already has its turn coming. */
  async run(lead: string, step: () => Promise<void>): Promise<void> {
    if (this.taken.has(lead)) return
    this.taken.add(lead)
    try {
      // A freed place is handed to the next in line, so `busy` stays as it is for them.
      if (this.busy < REVIVALS_AT_ONCE) this.busy++
      else await new Promise<void>((free) => this.waiting.push(free))
      try {
        await step()
      } finally {
        const next = this.waiting.shift()
        if (next) next()
        else this.busy--
      }
    } finally {
      this.taken.delete(lead)
    }
  }
}
