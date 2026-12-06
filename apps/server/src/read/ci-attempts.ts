/**
 * The ledger keeps a run once per attempt (`factory.ci_runs`, one row each). A figure that counts runs or their
 * durations reads each run once, as its newest attempt; a figure that counts failures reads every attempt.
 *
 * The SQL condition on the row `alias` of `factory.ci_runs`: no later attempt of its run is stored.
 */
export const newestAttempt = (alias: string): string =>
  `NOT EXISTS (SELECT 1 FROM factory.ci_runs later
    WHERE later.repo = ${alias}.repo AND later.run_id = ${alias}.run_id AND later.run_attempt > ${alias}.run_attempt)`

/** The SQL condition of the runs a CI figure counts: finished green, red or timed out, and not the stand-in of a head's green run. */
export const COUNTED_RUN = `conclusion IN ('success', 'failure', 'timed_out') AND NOT coalesce(stood_in, false)`
