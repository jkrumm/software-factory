import type { VerbEntry } from './verb-docs.ts'

/** The verbs of the owner and the orchestrator, by command (`queue order`). Filled by plan row cli-verb-docs-owner. */
export const VERB_DOCS_OWNER: Readonly<Record<string, VerbEntry>> = {
  'read open-for-you': {
    task: 'read',
    line: 'the artifacts addressed to the owner that are open',
    example: 'factory read open-for-you --format plain',
    index: ['owner', 'orchestrator'],
  },
  'read team': {
    task: 'read',
    line: 'each team member: figure, last line, referrals, wakes',
    example: 'factory read team --format plain',
    index: ['owner', 'orchestrator', 'member'],
  },
}
