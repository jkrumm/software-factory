import { parseLeadKey } from '../domains/leads/names.ts'
import { LIVE_TAIL_BYTES, type LiveView, readLive } from '../domains/leads/live.ts'
import type { LeadStore, LiveFiles } from '../domains/leads/ports.ts'
import { deriveSession } from '../domains/leads/session.ts'
import { threadOfSession } from '../domains/threads/thread.ts'
import type { IssueId } from '../kernel/ids.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { scrub } from '../kernel/scrub.ts'
import { type LeadDeps, loadIssue } from './leads.ts'
import type { SessionEvents } from './session-events.ts'
import type { ThreadUow } from './thread-hooks.ts'

export type LiveRead =
  /** no lead of that name was ever tried */
  | { kind: 'unknown' }
  /** `repo` is the Issue's: a work repo's lead is shown to nobody, which the caller decides */
  | { kind: 'ended'; repo: string | null }
  | { kind: 'live'; repo: string | null; issue: IssueId; view: LiveView }

/**
 * A session is over when its hooks or a lost pane say so, or when finalize has closed its terminals (a closed tab may
 * report nothing). A dormant lead's session is over too: its resume starts the file anew.
 */
async function hasEnded(leads: LeadStore, session: string): Promise<boolean> {
  const name = parseLeadKey(session)
  if (!name) return false
  if (deriveSession(await leads.hookFacts(session)).state === 'gone') return true
  return (await leads.finalization(name.issue, name.attempt))?.steps.terminals !== undefined
}

/** What a lead said and did last, read from its live file. */
export async function leadLive(
  deps: Pick<LeadDeps, 'uow'> & { live: LiveFiles },
  session: string,
): Promise<Result<LiveRead, PortError>> {
  const name = parseLeadKey(session)
  if (!name) return ok({ kind: 'unknown' })
  const found = await deps.uow.run(async ({ work, leads }) => {
    const row = await leads.attempt(name.issue, name.attempt)
    if (!row) return ok(null)
    const loaded = await loadIssue(work, name.issue)
    return ok({ repo: loaded?.issue.repo ?? null, ended: await hasEnded(leads, session) })
  })
  if (!found.ok) return found
  if (!found.value) return ok({ kind: 'unknown' })
  const { repo, ended } = found.value
  if (ended) return ok({ kind: 'ended', repo })
  const text = await deps.live.tail(session, LIVE_TAIL_BYTES)
  if (!text.ok) return text
  return ok({ kind: 'live', repo, issue: name.issue, view: readLive(text.value) })
}

/** The most of a screen that is handed out: its last part. */
const SCREEN_MAX = 20_000

export type ScreenRead =
  | { kind: 'unknown' }
  /** `repo` is the Issue's: a work repo's screen is shown to nobody, which the caller decides; a chat has none */
  | { kind: 'ended'; repo: string | null }
  | { kind: 'shown'; repo: string | null; text: string; at: Date }

/** What the terminal of a lead or of a chat's agent shows now, scrubbed; the session's name is its terminal's key. */
export async function sessionScreen(
  deps: Pick<LeadDeps, 'uow' | 'terminals' | 'clock'> & { threadUow: ThreadUow },
  session: string,
): Promise<Result<ScreenRead, PortError>> {
  const found = await knownSession(deps, session)
  if (!found.ok) return found
  if (!found.value) return ok({ kind: 'unknown' })
  const { repo } = found.value
  const terminals = await deps.terminals.find(session)
  if (!terminals.ok) return terminals
  const terminal = terminals.value.find((t) => t.live)
  if (!terminal) return ok({ kind: 'ended', repo })
  const screen = await deps.terminals.screen(terminal.address)
  if (!screen.ok) return screen
  return ok({ kind: 'shown', repo, text: scrub(screen.value.slice(-SCREEN_MAX)), at: deps.clock.now() })
}

/** The lead or chat of that name, with the repo of a lead's Issue; null when there was never one. */
async function knownSession(
  deps: Pick<LeadDeps, 'uow'> & { threadUow: ThreadUow },
  session: string,
): Promise<Result<{ repo: string | null } | null, PortError>> {
  const name = parseLeadKey(session)
  if (name)
    return deps.uow.run(async ({ work, leads }) => {
      if (!(await leads.attempt(name.issue, name.attempt))) return ok(null)
      return ok({ repo: (await loadIssue(work, name.issue))?.issue.repo ?? null })
    })
  const thread = threadOfSession(session)
  if (thread === null) return ok(null)
  return deps.threadUow.run(async ({ threads }) => ok((await threads.thread(thread)) ? { repo: null } : null))
}

/**
 * Removes the files of the leads and chats whose session is over, once the story has the rest of them; a file this database
 * knows no session of is left alone.
 */
export async function sweepLive(
  deps: Pick<LeadDeps, 'uow'> & { live: LiveFiles; stories?: Pick<SessionEvents, 'finish' | 'endedChats'> },
): Promise<Result<number, PortError>> {
  const sessions = await deps.live.sessions()
  if (!sessions.ok) return sessions
  const leads = sessions.value.filter((session) => parseLeadKey(session))
  const chats = deps.stories ? await deps.stories.endedChats(sessions.value) : ok([])
  if (!chats.ok) return chats
  const over = await deps.uow.run(async ({ leads: store }) => {
    const ended = [...chats.value]
    for (const session of leads) if (await hasEnded(store, session)) ended.push(session)
    return ok(ended)
  })
  if (!over.ok) return over
  for (const session of over.value) {
    const remove = () => deps.live.remove(session)
    const removed = await (deps.stories ? deps.stories.finish(session, remove) : remove())
    if (!removed.ok) return removed
  }
  return ok(over.value.length)
}
