import type { VerbEntry } from './verb-docs.ts'

/** The edge verbs of the owner, the orchestrator and the team, by command. */
export const VERB_DOCS_EDGES: Readonly<Record<string, VerbEntry>> = {
  hook: {
    task: 'steer',
    line: 'the Claude Code hook of a factory session',
    example: 'factory hook session-start',
    callers: ['agent'],
  },
  'plan merge': {
    task: 'plan',
    line: 'git merge driver for docs/plan.yaml',
    example: 'factory plan merge base.yaml ours.yaml theirs.yaml',
    callers: ['owner', 'agent'],
  },
  'plan merge-blocks': {
    task: 'plan',
    line: 'git merge driver for a file with generated blocks',
    example: 'factory plan merge-blocks base.md ours.md theirs.md 7',
    callers: ['owner', 'agent'],
  },
  'issue link': {
    task: 'plan',
    line: 'add an edge to a queued Issue, or relax a needs edge',
    example: 'factory issue link 12 --needs 10 --reason "builds on its schema"',
    index: ['owner', 'orchestrator', 'hermes', 'member'],
  },
  'issue unlink': {
    task: 'plan',
    line: 'remove an edge from a queued Issue',
    example: 'factory issue unlink 12 --after 10',
    index: ['owner', 'orchestrator', 'hermes', 'member'],
  },
  'issue supersede': {
    task: 'plan',
    line: "move a closed Issue's dependents to the one replacing it",
    example: 'factory issue supersede 10 --by 14',
    index: ['owner', 'orchestrator', 'hermes', 'member'],
  },
}
