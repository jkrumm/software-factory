/**
 * One full run of a batch (`project.yaml` `batch`) is allowed this long, beside the longest wait for it to start
 * (`batch.after`): what the Watch waits for a landed change, and when the landing rules count it overdue.
 */
export const RUN_MS = 60 * 60_000
