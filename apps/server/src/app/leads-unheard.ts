import { leadKey } from '../domains/leads/names.ts'
import { DEFAULT_PROGRAM, type Delivery, type LeadAttempt } from '../domains/leads/ports.ts'
import { deriveSession, type HookFact } from '../domains/leads/session.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { hostDown } from './leads-silence.ts'
import { stallDeafLead } from './leads-stall.ts'
import { type LeadDeps, loadIssue } from './leads.ts'

/** A typed note that brought no turn this long is lost: the hooks report a turn within seconds of its prompt. */
export const UNHEARD_AFTER_MS = 2 * 60_000
/** How often a lost note is typed again before the Issue is stalled. */
const MAX_RESENDS = 2
const AGAIN = 'again:'
const TURN_KINDS: readonly HookFact['kind'][] = ['turn_started', 'turn_ended', 'api_error']

/**
 * A note (a wake, an answer, a nudge) is delivered only once the lead's session takes it in a turn: what was sent to a
 * session that sits idle, with no turn begun or ended since, reached nobody, however the terminal answered. A turn that
 * ended after the send took it mid-turn.
 */
function unheardNotes(facts: readonly HookFact[], notes: readonly Delivery[]): Delivery[] {
  const view = deriveSession(facts)
  if ((view.state !== 'idle' && view.state !== 'compacted') || view.walled) return []
  // The API-error path resumes these itself: a note typed over it would meet the same error.
  if (view.apiIncident && view.apiIncident.kind.name !== 'other') return []
  // A session started since (not by a compaction) is a new life: what was sent before it went with the old one, or
  // started this one as its first message.
  const moved = facts.filter(
    (fact) => TURN_KINDS.includes(fact.kind) || (fact.kind === 'session_started' && fact.payload.source !== 'compact'),
  )
  const since = Math.max(0, ...moved.map((fact) => fact.at.getTime()))
  return notes.filter(
    (note) => note.sentAt && note.sentAt.getTime() > since && (note.typedAt || note.key.startsWith(AGAIN)),
  )
}

type Step =
  | { kind: 'none' }
  | { kind: 'resend'; key: string; text: string; terminal: string }
  | { kind: 'stall'; since: number }

/** What is due for one lead. A resend is claimed in the same look, so a second pass finds it. */
function look(deps: LeadDeps, row: LeadAttempt): Promise<Result<Step, PortError>> {
  const { issueId, attempt } = row
  const none: Step = { kind: 'none' }
  return deps.uow.run<Step, PortError>(async ({ work, leads }) => {
    const loaded = await loadIssue(work, issueId)
    if (!loaded || loaded.issue.attempt !== attempt) return ok(none)
    const { state, version } = loaded.issue
    if (state !== 'working' && state !== 'watching') return ok(none)
    const fresh = await leads.attempt(issueId, attempt)
    if (!fresh?.terminal || fresh.goneAt || fresh.dormantAt) return ok(none)
    const name = leadKey(issueId, attempt)
    const unheard = unheardNotes(await leads.hookFacts(name), await leads.notesOf(issueId, attempt))
    const first = unheard[0]
    const lastSent = Math.max(0, ...unheard.map((note) => note.sentAt?.getTime() ?? 0))
    if (!first || deps.clock.now().getTime() - lastSent < UNHEARD_AFTER_MS) return ok(none)
    const resends = unheard.filter((note) => note.key.startsWith(AGAIN)).length
    // A watching Issue has no stall: its lead is typed to as often, then left to the Watch.
    if (resends >= MAX_RESENDS) return ok(state === 'working' ? { kind: 'stall', since: version } : none)
    const text = [...new Set(unheard.map((note) => note.text))].join(' | ')
    const claim = {
      key: `${AGAIN}${first.key}:${resends + 1}`,
      issueId,
      attempt,
      kind: 'note' as const,
      text,
      claimedAt: deps.clock.now(),
    }
    // A claim that was never sent is one a stopped server left: this pass sends it.
    if (!(await leads.claimDelivery(claim)) && (await leads.delivery(claim.key))?.sentAt) return ok(none)
    return ok({ kind: 'resend', key: claim.key, text, terminal: fresh.terminal })
  })
}

async function resend(deps: LeadDeps, name: string, step: Extract<Step, { kind: 'resend' }>): Promise<void> {
  // Nothing typed gives the claim back and the next pass looks again; a call that told nothing may have typed, so it stays.
  const release = async (): Promise<void> => {
    await deps.uow.run(async ({ leads }) => {
      await leads.markSent(step.key, null)
      await leads.unclaimDelivery(step.key)
      return ok(undefined)
    })
  }
  const found = await deps.terminals.find(name)
  const live = found.ok ? found.value.find((terminal) => terminal.live && terminal.agent) : undefined
  // A terminal that is gone or runs a shell is the follow pass's.
  if (!live) return release()
  await deps.typePace?.()
  await deps.uow.run(async ({ leads }) => {
    await leads.markSent(step.key, deps.clock.now())
    return ok(undefined)
  })
  // The hooks say the turn is over, so the screen decides where the core's status says otherwise.
  const typed = await deps.terminals.type({ terminal: live.address, text: step.text, force: false, idle: true })
  if (typed.ok && typed.value === 'busy') return release()
  if (!typed.ok) return typed.error.detail.startsWith('uncertain') ? undefined : release()
  await deps.uow.run(async ({ leads }) => {
    await leads.markTyped(step.key, deps.clock.now(), false)
    return ok(undefined)
  })
}

/** One step of the lead tick, before the outbox: types lost notes again, then stalls the Issue of a lead that takes none. */
export async function resendUnheard(deps: LeadDeps): Promise<void> {
  const followed = await deps.uow.run(async ({ leads }) => ok(await leads.followed()))
  if (!followed.ok) return
  // One lead's failed stall is told at the end: it keeps no other lead's note waiting.
  const failed: string[] = []
  for (const row of followed.value) {
    const { issueId: issue, attempt } = row
    if (!row.terminal || row.dormantAt || hostDown(deps, row.host)) continue
    const traits = deps.programTraits?.(row.program ?? DEFAULT_PROGRAM)
    if (traits && !traits.events.includes('turn_started')) continue
    const name = leadKey(issue, attempt)
    await deps.guard.hold(name, async () => {
      // A quiet window holds every note: a typed one starts a turn.
      if (await deps.claims.quiet?.(issue)) return
      const step = await look(deps, row)
      if (!step.ok || step.value.kind === 'none') return
      if (step.value.kind === 'resend') return resend(deps, name, step.value)
      const stalled = await stallDeafLead(
        { ...deps, endSession: (lead) => deps.terminals.quiesce(lead) },
        { issue, attempt, since: step.value.since },
        `the lead began no turn after a note was typed to it ${MAX_RESENDS + 1} times: it was not delivered, and its session is started again`,
      )
      if (!stalled.ok) failed.push(`${issue}: ${stalled.error.detail}`)
    })
  }
  if (failed.length > 0) throw new Error(failed.join('; '))
}
