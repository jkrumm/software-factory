import { parseLeadKey } from '../domains/leads/names.ts'
import { LIVE_TAIL_BYTES, type LiveView, readLive } from '../domains/leads/live.ts'
import type { LeadStore, LiveFiles } from '../domains/leads/ports.ts'
import { deriveSession } from '../domains/leads/session.ts'
import type { IssueId } from '../kernel/ids.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { type LeadDeps, loadIssue } from './leads.ts'
import type { SessionEvents } from './session-events.ts'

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
    const finished = await deps.stories?.finish(session)
    if (finished && !finished.ok) return finished
    const removed = await deps.live.remove(session)
    if (!removed.ok) return removed
  }
  return ok(over.value.length)
}
