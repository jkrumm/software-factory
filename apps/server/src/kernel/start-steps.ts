/**
 * The steps of a lead's start whose failure does not name its own command (a git or wtp failure does: `git fetch origin
 * failed (exit 128): ...`). `start_lead` puts the step before such a failure's detail, and self-watch reads it back to
 * group the failing starts by their cause (`domains/improve/start-faults.ts`).
 */
export const START_STEPS = {
  repo: 'the repo lookup',
  account: 'the account seat',
  roles: 'the role table',
  worktree: 'the worktree setup',
  record: "the factory's record of the start",
  terminal: 'the terminal host',
} as const
export type StartStep = (typeof START_STEPS)[keyof typeof START_STEPS]

const COMMAND = /^(git fetch origin|git rev-parse|git worktree list|git worktree add|wtp add) (?:failed|did not finish)/

/** The git or `wtp` command a failure's detail begins with, if it names one. */
export const startCommandOf = (detail: string): string | undefined => COMMAND.exec(detail)?.[1]
