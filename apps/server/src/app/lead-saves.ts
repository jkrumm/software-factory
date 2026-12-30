import { sep } from 'node:path'
import { leadKey, parseLeadKey } from '../domains/leads/names.ts'
import type { RemoteAttempt } from '../domains/leads/ports.ts'
import { issueNumber } from '../kernel/ids.ts'
import { leadKey as layoutKey } from '../kernel/lead-layout.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { serialized } from '../kernel/serialized.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { recordHook } from './leads-hooks.ts'
import type { LeadDeps } from './leads.ts'

/** A line can miss the socket while the link stays up (a slow server): the host is read this often all the same. */
const READ_AGAIN_MS = 5 * 60_000

/**
 * Brings what one remote attempt left at its turn ends to the mini: the save ref, the hook lines no socket took (its own
 * session's alone, each stored once) and its transcripts.
 */
export async function collectLead(deps: LeadDeps, lead: RemoteAttempt): Promise<Result<void, PortError>> {
  const { saves, transcriptMirror: mirror } = deps
  if (!saves || !mirror) return ok(undefined)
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
  const projects = new Set(
    facts.value.flatMap(({ payload }) => {
      const path = payload.transcriptPath
      return typeof path === 'string' && path.startsWith(`${into}${sep}`)
        ? [path.slice(into.length + 1).split(sep)[0] as string]
        : []
    }),
  )
  return saves.copyTranscripts(checkout, [...projects], into)
}

/** The collections of one server process: of one attempt on its `saved` line, of every one when its link returns. */
export function leadCollector(deps: () => LeadDeps) {
  const turns = serialized()
  const read = new Map<string, { since: number; at: number }>()

  async function collect(lead: RemoteAttempt): Promise<void> {
    const session = leadKey(lead.issueId, lead.attempt)
    await turns(session, async () => {
      const done = await collectLead(deps(), lead)
      if (!done.ok) reportLine('warn', `leads: ${session} on ${lead.host}: ${done.error.detail}`, 'leads.saves')
    })
  }

  const remote = () => deps().uow.run(async ({ leads }) => ok(await leads.remote()))

  return {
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
