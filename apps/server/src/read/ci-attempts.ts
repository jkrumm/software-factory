/**
 * The ledger keeps a run once per attempt (`factory.ci_runs`, one row each once the primary key is gone; one row, the
 * newest attempt's, before). A figure that counts runs or their durations reads each run once, as its newest attempt; a
 * figure that counts failures reads every attempt. Both read right under either key.
 *
 * The SQL condition on the row `alias` of `factory.ci_runs`: no later attempt of its run is stored.
 */
export const newestAttempt = (alias: string): string =>
  `NOT EXISTS (SELECT 1 FROM factory.ci_runs later
    WHERE later.repo = ${alias}.repo AND later.run_id = ${alias}.run_id AND later.run_attempt > ${alias}.run_attempt)`
