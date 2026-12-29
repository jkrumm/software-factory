import type { ThreadAgentState } from '@software-factory/contract'
import type { ThreadSession } from './thread.ts'

/**
 * When the agent of a chat is ended and why, from what the session's row and its terminal say. The next one starts fresh,
 * so ending one costs nothing but its context. The one exception: a session ended for another tier or effort (`seat`) is
 * resumed on it, so the talk goes on.
 */

/** Why a session ended, as its row keeps it. */
export type EndReason = 'quiet' | 'account' | 'crash' | 'hang' | 'asked' | 'fresh' | 'seat'

/** The reason in words, for the read of a chat. */
export const endWords = (why: string): string =>
  ({
    quiet: 'It was quiet for a while',
    account: 'Its account was full',
    crash: 'It stopped unexpectedly',
    hang: 'It hung',
    asked: 'It was ended on request',
    fresh: 'A rhythm look starts from the notes',
    seat: 'It took another model',
  })[why as EndReason] ?? 'It stopped'

const QUIET_MS = 60 * 60_000
const LARGE_QUIET_MS = 15 * 60_000
/** A context past this many tokens makes a quiet session end after `LARGE_QUIET_MS`. */
export const LARGE_CONTEXT_TOKENS = 200_000
export const HUNG_MS = 20 * 60_000
const ERROR_WAIT_MS = 60_000
const MAX_ERROR_RESUMES = 3
export const MAX_TYPINGS = 3
export const MAX_STARTS = 3

/** The line below the input box, where Claude Code counts the commands that run beside a turn. */
const STATUS_LINE = /bypass permissions|esc to interrupt|to cycle/
/** A helper's own row under that line: a mark, what it does, its time and its tokens. The row of `main` has neither. */
const HELPER_ROW = /^\s*\S\s+\S.*·\s*[↑↓]\s*[\d.]+[km]? tokens\s*$/

/** Whether the status line says a turn has ended: it stands there without its offer to interrupt. No status line says nothing. */
export function turnEnded(screen: string): boolean {
  const status = screen.split('\n').findLast((line) => STATUS_LINE.test(line))
  return status !== undefined && !status.includes('esc to interrupt')
}

/** What goes on in a terminal once its turn has ended, as the foot of its screen shows it: a stop ends neither. */
export function stillRunning(screen: string): { helpers: number; commands: number } {
  const lines = screen.trimEnd().split('\n')
  const at = lines.findLastIndex((line) => STATUS_LINE.test(line))
  if (at < 0) return { helpers: 0, commands: 0 }
  const commands = [...(lines[at]?.matchAll(/(\d+) (?:shells?|monitors?|background tasks?)\b/g) ?? [])]
  return {
    helpers: lines.slice(at + 1).filter((line) => HELPER_ROW.test(line)).length,
    commands: commands.reduce((all, hit) => all + Number(hit[1]), 0),
  }
}

/** The last sign of life: a hook, a change of the screen, else the start. */
export const lastSign = (session: Pick<ThreadSession, 'startedAt' | 'lastHookAt' | 'screenAt'>): number =>
  Math.max(session.startedAt.getTime(), session.lastHookAt?.getTime() ?? 0, session.screenAt?.getTime() ?? 0)

/** Whether the session hit its account's wall: a hook of this session said so. */
export const atWall = (session: Pick<ThreadSession, 'startedAt' | 'walledAt'>): boolean =>
  session.walledAt !== null && session.walledAt >= session.startedAt

/**
 * Whether an agent with nothing open and no background work may be closed now; `large`: its context is past the bound.
 * Once its hooks say the turn ended and the core does not say `working`, a change of the screen is no sign of life:
 * Claude Code redraws an idle one by itself (a banner from its remote flags held a chat's agent for another hour).
 */
export function quietFor(session: ThreadSession, working: boolean, now: Date): { long: boolean; large: boolean } {
  const rests = session.lastHook === 'turn_ended' && !working
  const quiet = now.getTime() - lastSign(rests ? { ...session, screenAt: null } : session)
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

/** Why messages wait while their agent is not working on them, as the chat says it. */
export const START_FAILED_WHY = 'its agent did not start, tried again'
export const MODEL_ERROR_WHY = 'its model gave an error, tried again'
export const TERMINAL_WAITS_WHY = 'its terminal waits for something'
const STUCK = 'stuck: '

/** What the agent of a chat is at, from its live row. */
export interface AgentNow {
  state: ThreadAgentState
  since: Date
  background: boolean
}

/**
 * The state from the stored hooks alone. `heldWhy` is that of the newest open message: a chat whose starts are used up has
 * no agent, whatever its row still says. A hook that ends a session leaves none either.
 */
export function agentNow(
  session: Pick<ThreadSession, 'startedAt' | 'lastHook' | 'stateAt' | 'background'> | null,
  heldWhy: string | null,
): AgentNow | null {
  if (!session || heldWhy?.startsWith(STUCK)) return null
  const { lastHook, background } = session
  const stands = (state: ThreadAgentState): AgentNow => ({
    state,
    since: session.stateAt ?? session.startedAt,
    background,
  })
  if (lastHook === null || lastHook === 'session_started')
    return { state: 'starting', since: session.startedAt, background }
  if (lastHook === 'turn_started') return stands('working')
  if (lastHook === 'turn_ended') return stands(background ? 'helpers' : 'resting')
  return lastHook === 'api_error' || lastHook === 'limit_stop' ? stands('error') : null
}

/** Why the chat's messages wait after the last start that may be made. */
export const stuckWhy = (endWhy: string | null): string =>
  `${STUCK}${MAX_STARTS} agents in a row ${endWhy === 'hang' ? 'hung' : endWhy === null ? 'did not start' : 'stopped'}`
