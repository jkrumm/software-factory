import { sep } from 'node:path'
import { leadKey, parseLeadKey } from '../domains/leads/names.ts'
import type { RemoteAttempt, TranscriptTails } from '../domains/leads/ports.ts'
import { issueNumber } from '../kernel/ids.ts'
import { leadKey as layoutKey } from '../kernel/lead-layout.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { serialized } from '../kernel/serialized.ts'
import { reportLine } from '../kernel/telemetry.ts'
import type { RemoteLine } from '../kernel/transcript-line.ts'
import { recordHook } from './leads-hooks.ts'
import type { LeadDeps } from './leads.ts'

/** A line can miss the socket while the link stays up (a slow server): the host is read this often all the same. */
const READ_AGAIN_MS = 5 * 60_000
/** A line read from a copy older than this says nothing any more: the host was not read since. */
const LINE_KEPT_MS = 3 * READ_AGAIN_MS

/**
 * Brings what one remote attempt left at its turn ends to the mini: the save ref, the hook lines no socket took (its own
 * session's alone, each stored once) and its transcripts. Answers with the copy of its newest session's transcript; null
 * where none was copied.
 */
export async function collectLead(deps: LeadDeps, lead: RemoteAttempt): Promise<Result<string | null, PortError>> {
  const { saves, transcriptMirror: mirror } = deps
  if (!saves || !mirror) return ok(null)
  const located = await deps.repos.locate(lead.repo)
  if (!located.ok) return located
  const { host, attempt, branch } = lead
  const issue = issueNumber(lead.issueId)
  const checkout = { host, repo: located.value, issue, attempt, branch }
  const session = leadKey(lead.issueId, attempt)

  const saved = await saves.fetchSave(checkout)
  if (!saved.ok) return saved
  const spooled = await saves.spooled(checkout, session)
  if (!spooled.ok) return spooled
  const stored = await deps.uow.run(async ({ leads }) => ok(await leads.hookKeys([session])))
  if (!stored.ok) return stored
  for (const line of spooled.value) {
    if (line.session !== session || stored.value.has(line.key)) continue
    const recorded = await recordHook(deps, line)
    if (!recorded.ok) return recorded
  }

  const facts = await deps.uow.run(async ({ leads }) => ok(await leads.hookFacts(session)))
  if (!facts.ok) return facts
  const into = `${mirror}${sep}${layoutKey(issue, attempt)}`
  const paths = facts.value.flatMap(({ payload }) => {
    const path = payload.transcriptPath
    return typeof path === 'string' && path.startsWith(`${into}${sep}`) ? [path] : []
  })
  const projects = new Set(paths.map((path) => path.slice(into.length + 1).split(sep)[0] as string))
  const copied = await saves.copyTranscripts(checkout, [...projects], into)
  return copied.ok ? ok(paths.at(-1) ?? null) : copied
}

/** The collections of one server process: of one attempt on its `saved` line, of every one when its link returns. */
export function leadCollector(deps: () => LeadDeps, tails: Pick<TranscriptTails, 'lastLine'>) {
  const turns = serialized()
  const read = new Map<string, { since: number; at: number }>()
  const lines = new Map<string, RemoteLine>()

  /** Keeps what the fresh copy ends on: the lead's lines of a running turn reach the mini no other way. */
  async function hear(session: string, path: string, copiedAt: Date): Promise<void> {
    const line = await tails.lastLine(path)
    if (!line.ok) reportLine('warn', `leads: ${session}: ${line.error.detail}`, 'leads.saves')
    if (line.ok && line.value) lines.set(session, { ...line.value, copiedAt })
    else lines.delete(session)
  }

  async function collect(lead: RemoteAttempt): Promise<void> {
    const session = leadKey(lead.issueId, lead.attempt)
    await turns(session, async () => {
      // before the copy: a line written while it runs may be missing from it
      const copiedAt = deps().clock.now()
      const done = await collectLead(deps(), lead)
      if (!done.ok) reportLine('warn', `leads: ${session} on ${lead.host}: ${done.error.detail}`, 'leads.saves')
      else if (done.value) await hear(session, done.value, copiedAt)
    })
  }

  const remote = () => deps().uow.run(async ({ leads }) => ok(await leads.remote()))

  return {
    /** what the last copy of a remote lead's transcript ended on; undefined where none is fresh */
    lineOf(session: string): RemoteLine | undefined {
      const line = lines.get(session)
      if (line && deps().clock.now().getTime() - line.copiedAt.getTime() > LINE_KEPT_MS) lines.delete(session)
      return lines.get(session)
    },
    /** the `saved` line of `session` arrived */
    async saved(session: string): Promise<void> {
      const parsed = parseLeadKey(session)
      if (!parsed) return
      const leads = await remote()
      if (!leads.ok) return
      const lead = leads.value.find((l) => l.issueId === parsed.issue && l.attempt === parsed.attempt)
      if (lead) await collect(lead)
    },
    /** reads every host that came back since it was last read, or was not read for a while */
    async sweep(): Promise<void> {
      const leads = await remote()
      if (!leads.ok) return
      for (const lead of leads.value) {
        const since = deps().saves?.upSince(lead.host)?.getTime()
        if (since === undefined) continue
        const session = leadKey(lead.issueId, lead.attempt)
        const last = read.get(session)
        const now = deps().clock.now().getTime()
        if (last?.since === since && now - last.at < READ_AGAIN_MS) continue
        read.set(session, { since, at: now })
        await collect(lead)
      }
    },
  }
}
