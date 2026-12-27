import { format } from './format.ts'
import type { ReadAskLine, ReadIssueDetail, ReadNoteLine, ReadWatchLine } from '@software-factory/contract'
import { ageWords } from './age.ts'
import { VERDICT_WORDS } from './artifact.ts'
import { spanWords } from './needs.ts'

/** The pure wording of the Issue page: every figure comes from the API's detail, only phrased here. */

export const SESSION_STATE_WORDS: Record<ReadIssueDetail['sessions'][number]['state'], string> = {
  starting: 'Starting',
  working: 'Active',
  idle: 'Idle between turns',
  waiting: 'Paused',
  walled: 'Stopped at its account limit',
  blocked: 'Blocked',
  stuck: 'Stuck',
  dead: 'Gone',
}

const ORIGIN_WORDS: Record<string, string> = {
  you: 'You',
  application: 'An application',
  infrastructure: 'Infrastructure',
  github: 'GitHub',
  feedback: 'App feedback',
  factory: 'The factory',
}

const TRUST_WORDS: Record<string, string> = {
  owner: 'trusted as the owner',
  machine: 'trusted as a machine',
  agent: 'trusted as an agent',
  outside: 'outside text, not trusted',
}

const ANSWERED_BY_WORDS: Record<string, string> = {
  owner: 'by you',
  orchestrator: 'by the orchestrator, for you',
  policy: 'by policy',
  judge: 'by the judge',
  default: 'by the default it named',
  permission: 'by your standing word',
}

const KIND_WORDS: Record<string, string> = {
  alert: 'an alert',
  request: 'a request',
  feedback: 'feedback',
  remark: 'a remark',
}

const word = (words: Record<string, string>, key: string): string => words[key] ?? key.replaceAll('_', ' ')

export const originWords = (origin: string): string => word(ORIGIN_WORDS, origin)
export const trustWords = (trust: string): string => word(TRUST_WORDS, trust)
export const triageKindWords = (kind: string): string => word(KIND_WORDS, kind)
export const answeredByWords = (by: string | null): string => (by === null ? '' : word(ANSWERED_BY_WORDS, by))

/**
 * A latest verdict, in the artifact page's words; "No verdict yet" while none. One the factory gave (the default after the
 * wait, a screen settle, a withdrawal) or his delegate gave says so: it is never read as the owner's.
 */
export const verdictWords = (
  verdict: string | null,
  by: 'owner' | 'factory' | 'orchestrator' | null = null,
): string => {
  if (verdict === null) return 'No verdict yet'
  const words = VERDICT_WORDS[verdict as keyof typeof VERDICT_WORDS] ?? verdict.replaceAll('_', ' ')
  if (by === 'orchestrator') return `${words}, by your delegate`
  return by === 'factory' ? `${words}, by the factory` : words
}

export const askStatusWords = (status: ReadAskLine['status']): string =>
  ({ open: 'Open', answered: 'Answered', withdrawn: 'Withdrawn' })[status]

/** Where a note stands: typed into the lead, sent but not confirmed, or waiting for the next brief. */
export function deliveryWords(delivered: ReadNoteLine['delivered']): string {
  if (delivered === true) return 'Delivered to the lead'
  if (delivered === false) return 'Sent, not confirmed yet'
  return 'In the next brief'
}

/** What the watch after a ship found: "Watched for 1 minute after the ship: passed 28 min ago". */
export function watchWords(watch: ReadWatchLine, now: number): string {
  const span = spanWords(watch.windowMs)
  if (watch.answer === null || watch.answeredAt === null) return `Being watched for ${span} after the ship`
  const found = { passed: 'passed', regressed: 'found it broken', ended: 'ended with no answer' }[watch.answer]
  return `Watched for ${span} after the ship: ${found} ${ageWords(now - Date.parse(watch.answeredAt))}`
}

/** The review statuses the server puts in a note when it has no reason of its own. */
const REVIEW_WORDS: Record<string, string> = {
  covered: 'Code review covered every commit',
  'not required': 'No code review was needed',
  uncovered: 'Some commits had no code review',
  unknown: 'Whether the code was reviewed is not known',
}

/** A ship's review in one sentence. */
export function reviewWords(review: ReadIssueDetail['shipping'][number]['review']): string {
  // the note may be free text: only the table's own keys answer
  const known = review.note !== null && Object.hasOwn(REVIEW_WORDS, review.note) ? REVIEW_WORDS[review.note] : undefined
  if (known) return known
  const said = review.present ? 'Code review covered every commit' : 'No code review'
  return review.note ? `${said}: ${review.note}` : said
}

/** A time in the owner's words, relative to `now`. */
export const agoWords = (iso: string, now: number): string => ageWords(now - Date.parse(iso))

/** A count with its thousands separated: 12,345. */
export const countWords = (n: number): string => format.number(n)

/** The attempt a session is, counted from the API's list order (oldest first); null for a key the list does not hold. */
export function attemptOf(sessions: readonly { id: string }[], key: string | null): number | null {
  if (key === null) return null
  const index = sessions.findIndex((session) => session.id === key)
  return index === -1 ? null : index + 1
}
