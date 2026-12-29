import type { IssueApi } from './api/issues.ts'
import type { Terminals } from './domains/leads/ports.ts'
import {
  editCollection,
  listCollections,
  newCollection,
  pinCollection,
  readCollection,
  unreadCollection,
  showCollection,
} from './app/artifact-collections.ts'
import {
  linkArtifactToIssue,
  newStandaloneArtifact,
  readArtifact,
  setArtifactRetired,
  unreadArtifact,
} from './app/artifact-new.ts'
import { answerIssue } from './app/issue-answer.ts'
import { amendIssue, nameIssue } from './app/issue-amend.ts'
import { fileNewIssue, type NewIssueDeps } from './app/issue-new.ts'
import {
  cancelIssue,
  noteIssue,
  noteSession,
  pauseAndStop,
  seatIssue,
  withdrawIssue,
  type WithdrawWrites,
} from './app/issue-owner.ts'
import { refileIssue } from './app/issue-refile.ts'
import { cancelBy, cancelCascade } from './app/planning-chain.ts'
import type { CheckpointUses } from './app/checkpoints-uses.ts'
import type { WriteDeps } from './app/issues.ts'

/** How long a filing answer waits for the seat's cost line. */
const SEAT_COST_WAIT_MS = 3_000

/**
 * The owner's Issue verbs and the session note: `new` files through the planning stores (edges), the rest record events
 * on the Issue. `answer` goes through the checkpoints' own use case.
 */
export function composeIssues(input: {
  writes: WriteDeps & { uow: WithdrawWrites }
  filing: NewIssueDeps
  checkpoints: Pick<CheckpointUses, 'decisions' | 'answer'>
  /** the terminals the pause presses its stop key in */
  terminals: Pick<Terminals, 'find' | 'interrupt'>
  /** the cost line of a seat's tier; absent: none (a server with no usage schema to read) */
  seatCost?: (tier: string) => Promise<string | null>
}): IssueApi {
  const { writes, filing, checkpoints } = input
  return {
    file: (request) => fileNewIssue(filing, request),
    refile: (request) => refileIssue(filing, request),
    // bounded: a slow usage read leaves the line out, it never holds the filing answer
    seatCost: async (tier) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SEAT_COST_WAIT_MS)
      })
      try {
        return (await Promise.race([input.seatCost?.(tier).catch(() => null) ?? null, late])) ?? null
      } finally {
        clearTimeout(timer)
      }
    },
    newArtifact: (request) => newStandaloneArtifact(filing, request),
    linkArtifact: (request) => linkArtifactToIssue(filing, request),
    retireArtifact: (request) => setArtifactRetired(filing, request),
    readArtifact: (request) => readArtifact(filing, request),
    readCollection: (request) => readCollection(filing, request),
    unreadArtifact: (request) => unreadArtifact(filing, request),
    unreadCollection: (request) => unreadCollection(filing, request),
    listCollections: () => listCollections(filing),
    showCollection: (id) => showCollection(filing, id),
    newCollection: (request) => newCollection(filing, request),
    editCollection: (request) => editCollection(filing, request),
    pinCollection: (request) => pinCollection(filing, request),
    // `by` and `cascade` read and move edges, so they run on the planning stores filing uses
    cancel: ({ by, cascade, ...request }) => {
      if (by) return cancelBy(filing, { ...request, by })
      return cascade ? cancelCascade(filing, request) : cancelIssue(writes, request)
    },
    amend: (request) => amendIssue(writes, request),
    name: (request) => nameIssue(writes, request),
    pause: (request) => pauseAndStop({ ...writes, terminals: input.terminals }, request),
    withdraw: (request) => withdrawIssue(writes, request),
    note: (request) => noteIssue(writes, request),
    seat: (request) => seatIssue({ ...writes, roles: filing.roles }, request),
    answer: (request) => answerIssue(checkpoints, request),
    sessionNote: (request) => noteSession(writes, request),
  }
}
