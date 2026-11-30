/**
 * The steps of a lead's start whose failure does not name its own command (a git or wtp failure does: `git fetch origin
 * failed (exit 128): ...`). `start_lead` puts the step before such a failure's detail, and self-watch reads it back to
 * group the failing starts by their cause (`domains/improve/start-faults.ts`).
 */
export const START_STEPS = {
  repo: 'the repo lookup',
  account: 'the account seat',
  roles: 'the role table',
  terminal: 'the terminal host',
} as const
export type StartStep = (typeof START_STEPS)[keyof typeof START_STEPS]
