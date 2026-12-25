/**
 * One holder at a time for each lead, in this process: passes of the lead tick overlap (`LEADS_LOOP`), and a note
 * (`noteLead`), a start over a shell (`reviveShell`) and quiescing (`quiesceLeads`) of the same lead must not interleave.
 * `finalizeLead` and the API-error `continue` do not take it. Keyed by the lead's name (`leadKey`). The process is the only
 * one (`adapters/postgres/locks.ts`), so nothing is stored.
 */
export class LeadGuard {
  private readonly tails = new Map<string, Promise<void>>()

  /** Runs the step once every earlier holder of the lead is done. */
  async hold<T>(lead: string, step: () => Promise<T>): Promise<T> {
    const run = (this.tails.get(lead) ?? Promise.resolve()).then(step)
    const tail = run.then(
      () => {},
      () => {},
    )
    this.tails.set(lead, tail)
    try {
      return await run
    } finally {
      if (this.tails.get(lead) === tail) this.tails.delete(lead)
    }
  }

  /** Runs the step unless the lead is held: then nothing runs and the answer is null. */
  async tryHold<T>(lead: string, step: () => Promise<T>): Promise<T | null> {
    return this.tails.has(lead) ? null : this.hold(lead, step)
  }
}
