import type { VerbEntry } from './verb-docs.ts'

/** The verbs a lead's session calls, by command (`issue show`). Filled by plan row cli-verb-docs-lead. */
export const VERB_DOCS_LEAD: Readonly<Record<string, VerbEntry>> = {
  'errand show': {
    task: 'read',
    line: 'one Errand: what is needed and how it ended',
    example: 'factory errand show errand_0199',
    index: ['agent', 'orchestrator', 'owner'],
  },
}
