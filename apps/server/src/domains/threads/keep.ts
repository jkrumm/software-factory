import type { ThreadSession } from './thread.ts'

/**
 * When the agent of a chat is ended and why, from what the session's row and its terminal say. No agent is resumed: the
 * next one starts fresh, so ending one costs nothing but its context.
 */

/** Why a session ended, as its row keeps it. */
export type EndReason = 'quiet' | 'account' | 'crash' | 'hang' | 'asked' | 'fresh'

/** The reason in words, for the read of a chat. */
export const endWords = (why: string): string =>
  ({
    quiet: 'It was quiet for a while',
    account: 'Its account was full',
    crash: 'It stopped unexpectedly',
    hang: 'It hung',
    asked: 'It was ended on request',
    fresh: 'A rhythm look starts from the notes',
  })[why as EndReason] ?? 'It stopped'

const QUIET_MS = 60 * 60_000
const LARGE_QUIET_MS = 15 * 60_000
/** A context past this many tokens makes a quiet session end after `LARGE_QUIET_MS`. */
export const LARGE_CONTEXT_TOKENS = 200_000
export const HUNG_MS = 20 * 60_000
const ERROR_WAIT_MS = 60_000
const MAX_ERROR_RESUMES = 3
export const MAX_TYPINGS = 3
const MAX_STARTS = 3

/** The last sign of life: a hook, a change of the screen, else the start. */
export const lastSign = (session: Pick<ThreadSession, 'startedAt' | 'lastHookAt' | 'screenAt'>): number =>
  Math.max(session.startedAt.getTime(), session.lastHookAt?.getTime() ?? 0, session.screenAt?.getTime() ?? 0)

/** Whether the session hit its account's wall: a hook of this session said so. */
export const atWall = (session: Pick<ThreadSession, 'startedAt' | 'walledAt'>): boolean =>
  session.walledAt !== null && session.walledAt >= session.startedAt

/** Whether an agent with nothing open may be closed now; `large`: its context is past the bound. */
export function quietFor(session: ThreadSession, now: Date): { long: boolean; large: boolean } {
  const quiet = now.getTime() - lastSign(session)
  return { long: quiet >= QUIET_MS, large: quiet >= LARGE_QUIET_MS }
}

/** An agent whose turn ended on an API error: whether to wait, say `continue`, or give it up. */
export function afterApiError(
  session: Pick<ThreadSession, 'lastHookAt' | 'resumedAt' | 'resumes'>,
  now: Date,
): 'wait' | 'resume' | 'give_up' {
  const since = Math.max(session.lastHookAt?.getTime() ?? 0, session.resumedAt?.getTime() ?? 0)
  if (now.getTime() - since < ERROR_WAIT_MS) return 'wait'
  return session.resumes >= MAX_ERROR_RESUMES ? 'give_up' : 'resume'
}

/**
 * The number of the next start for the waiting messages, null when there is none left. `since`: the newest open message or
 * answer of the chat; a session started before it counted for other words. A start on another account after a wall counts
 * as the one before it.
 */
export function nextTry(
  last: { tries: number; startedAt: Date; endWhy: string | null } | null,
  since: Date | null,
): number | null {
  const counted = last && (!since || last.startedAt >= since) ? last.tries : 0
  if (last?.endWhy === 'account') return Math.max(counted, 1)
  return counted >= MAX_STARTS ? null : counted + 1
}

/** Why the chat's messages wait after the last start that may be made. */
export const stuckWhy = (endWhy: string | null): string =>
  `stuck: ${MAX_STARTS} agents in a row ${endWhy === 'hang' ? 'hung' : endWhy === null ? 'did not start' : 'stopped'}`
