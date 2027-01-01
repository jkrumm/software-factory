import type { ChangeKind } from './read.ts'

/**
 * What a change moves. The server drops a kept answer by this table (`sharedRun`, `movedBy`) and the Console reads a list
 * again by it (`lib/policy.ts`), so the two never disagree about whether an answer is still good.
 */
export type ChangeGroup = Exclude<ChangeKind, 'place'> | 'team' | 'chat-agent' | 'load' | 'account'

/** An agent's shift, a chat's agent at a hook of its session, and the two readings of a place are apart from their kind. */
const GROUP_OF: Record<ChangeKind, (subject: string | null) => ChangeGroup | null> = {
  issue: () => 'issue',
  session: () => 'session',
  decision: () => 'decision',
  artifact: () => 'artifact',
  errand: () => 'errand',
  signal: () => 'signal',
  queue: () => 'queue',
  plan: () => 'plan',
  thread: (subject) => (subject === 'agent' ? 'chat-agent' : 'thread'),
  agent: (subject) => (subject === 'team' ? 'team' : 'agent'),
  place: (subject) => (subject === 'load' || subject === 'account' ? subject : null),
}

/** The group of a change; null for one this build does not know, which moves everything. */
export function changeGroup(kind: string, subject: string | null | undefined): ChangeGroup | null {
  return Object.hasOwn(GROUP_OF, kind) ? GROUP_OF[kind as ChangeKind](subject ?? null) : null
}

const LIST = ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'plan'] as const

/**
 * The reads the server keeps an answer of, each with every group that can alter it. What no change announces (a hygiene
 * pass, a step host, a date that came) is why such an answer is never served older than a minute.
 */
export const KEPT_READS = {
  // a chat's open question is a matter of his: needs, yours and the pulse's headline count it
  needs: [...LIST, 'team', 'thread'],
  yours: [...LIST, 'team', 'thread'],
  settled: [...LIST, 'thread'],
  'look-at': [...LIST, 'thread'],
  // the chats' list: a chat's own change and its agent's seat at a hook
  threads: [...LIST, 'thread', 'chat-agent'],
  flow: LIST,
  'project-index': LIST,
  pulse: [...LIST, 'thread', 'load'],
  faults: [...LIST, 'load', 'account'],
  now: ['issue', 'decision', 'artifact', 'errand', 'signal', 'queue', 'load'],
  'at-work': ['agent', 'team', 'session', 'issue', 'queue'],
} as const satisfies Record<string, readonly ChangeGroup[]>
export type KeptRead = keyof typeof KEPT_READS

type Change = { kind: string; subject?: string | null | undefined }

const lists = (read: KeptRead, group: ChangeGroup): boolean =>
  (KEPT_READS[read] as readonly ChangeGroup[]).includes(group)

/** Whether a change can alter the answer of `read`: one of an unknown kind can. */
export function movesRead(read: KeptRead, change: Change): boolean {
  const group = changeGroup(change.kind, change.subject)
  return group === null || lists(read, group)
}

/** Whether a pushed `read` is read again for a change: for one its groups name alone, never for an unknown kind. */
export function pushesRead(read: KeptRead, change: Change): boolean {
  const group = changeGroup(change.kind, change.subject)
  return group !== null && lists(read, group)
}
