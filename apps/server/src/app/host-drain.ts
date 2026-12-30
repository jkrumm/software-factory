import type { HostDrain } from '../domains/capacity/drain.ts'
import type { CapacityStore } from '../domains/capacity/ports.ts'
import { leadKey } from '../domains/leads/names.ts'
import type { LeadAttempt, LeadStore } from '../domains/leads/ports.ts'
import { deriveSession, type HookFact, type SessionView } from '../domains/leads/session.ts'
import type { Issue } from '../domains/work/issue.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import type { IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { MINI } from '../kernel/step-hosts.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { recordIn } from './issues.ts'
import { collectLead } from './lead-saves.ts'
import { hostDown } from './leads-silence.ts'
import { type LeadDeps, loadIssue, toPortError } from './leads.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** A turn's own save is on its way this long after the turn end; after it the factory asks for one. */
const SAVE_AFTER_MS = 60_000

export interface HostDrainDeps {
  uow: UnitOfWork<{ capacity: Pick<CapacityStore, 'drain' | 'undrain' | 'drains'>; leads: Pick<LeadStore, 'remote'> }>
  clock: Clock
  /** the step hosts the server is configured with */
  hosts: readonly string[]
}

/** A host that cannot be drained: unknown to the server, or the mini, which runs the server itself. */
export interface HostRefusal {
  kind: 'unknown_host' | 'mini'
  detail: string
}

export interface Drained {
  host: string
  reason: string
  since: Date
  interruptAt: Date | null
  leads: IssueId[]
}

export interface HostDrainApi {
  drain(input: { host: string; reason: string; wait?: number }): Promise<Result<Drained, HostRefusal | PortError>>
  back(host: string): Promise<Result<{ host: string; drained: boolean }, HostRefusal | PortError>>
}

export function hostDrains(deps: HostDrainDeps): HostDrainApi {
  const refusal = (host: string): HostRefusal | null => {
    if (host === MINI) return { kind: 'mini', detail: 'the mini runs the factory itself: it is not drained' }
    if (deps.hosts.includes(host)) return null
    const known = deps.hosts.length ? `the step hosts are ${deps.hosts.join(', ')}` : 'no step host is configured'
    return { kind: 'unknown_host', detail: `no step host ${host}: ${known}` }
  }
  return {
    async drain({ host, reason, wait }) {
      const refused = refusal(host)
      if (refused) return err(refused)
      const now = deps.clock.now()
      const interruptAt = wait === undefined ? null : new Date(now.getTime() + wait * 60_000)
      return deps.uow.run(async ({ capacity, leads }) => {
        await capacity.drain({ host, reason, drainedAt: now, interruptAt })
        const since = (await capacity.drains()).find((drain) => drain.host === host)?.drainedAt ?? now
        const running = (await leads.remote()).filter((lead) => lead.host === host).map((lead) => lead.issueId)
        return ok({ host, reason, since, interruptAt, leads: running })
      })
    },
    async back(host) {
      // a host that left the settings can still be taken off the list
      return deps.uow.run(async ({ capacity }) => {
        const drained = await capacity.undrain(host)
        const refused = drained ? null : refusal(host)
        return refused ? err(refused) : ok({ host, drained })
      })
    },
  }
}

/** What the drain does next with one lead of a drained host. */
type Step = 'move' | 'save' | 'tell' | 'interrupt' | 'wait'

interface Lead {
  row: LeadAttempt & { host: string }
  name: string
  issue: Issue
  view: SessionView
  drain: HostDrain
  step: Step
}

/**
 * Whether the worktree as the last turn left it is on the ref the next lead starts from. A turn cut by an API error or a
 * limit fires no `Stop`, so an earlier turn's save does not cover it.
 */
function savedSinceTurn(facts: readonly HookFact[]): boolean {
  const last = facts.findLast((fact) => TURN_FACTS.has(fact.kind))
  return (
    !!last && facts.some((fact) => fact.kind === 'saved' && fact.seq > last.seq && typeof fact.payload.sha === 'string')
  )
}

const TURN_FACTS: ReadonlySet<HookFact['kind']> = new Set(['turn_started', 'turn_ended', 'api_error'])

function stepOf(
  input: { issue: Issue; row: LeadAttempt; view: SessionView; facts: readonly HookFact[]; drain: HostDrain },
  typed: Date | undefined,
  now: Date,
): Step {
  const { issue, row, view, facts, drain } = input
  // no process: its last turn end saved it
  if (row.dormantAt) return 'move'
  if (view.state === 'working') {
    if (drain.interruptAt && now >= drain.interruptAt) return 'interrupt'
    return issue.state === 'working' ? 'tell' : 'wait'
  }
  if (view.state !== 'idle' && view.state !== 'compacted') return 'wait'
  // no turn has run yet, or a text typed since starts one that has not reported
  if (!facts.some((fact) => TURN_FACTS.has(fact.kind))) return 'wait'
  if (typed && typed.getTime() > (view.lastEventAt?.getTime() ?? 0)) return 'wait'
  if (savedSinceTurn(facts)) return 'move'
  return now.getTime() - (view.idleSince?.getTime() ?? 0) >= SAVE_AFTER_MS ? 'save' : 'wait'
}

/** A watch is over its lead's work, and a lost lead has its own exit: neither moves. */
function movable(issue: Issue): boolean {
  if (issue.leftAttempt === issue.attempt) return false
  if (issue.state === 'working') return true
  const { wait } = issue
  if (issue.state !== 'waiting' || !wait) return false
  return wait.reason !== 'lead_gone' && !(wait.reason === 'dependency' && wait.watching)
}

async function drainedLeads(deps: LeadDeps): Promise<Lead[]> {
  const now = deps.clock.now()
  const looked = await deps.uow.run(async ({ capacity, work, leads }) => {
    const drains = new Map((await capacity.drains()).map((drain) => [drain.host, drain]))
    const found: Lead[] = []
    if (drains.size === 0) return ok(found)
    for (const row of await leads.followed()) {
      const drain = row.host === null ? undefined : drains.get(row.host)
      // a host whose link is down is left alone, as by every pass (`leads-silence.ts`)
      if (row.host === null || !drain || !row.terminal || hostDown(deps, row.host)) continue
      const loaded = await loadIssue(work, row.issueId)
      if (!loaded || loaded.issue.attempt !== row.attempt || !movable(loaded.issue)) continue
      const name = leadKey(row.issueId, row.attempt)
      const facts = await leads.hookFacts(name)
      const view = deriveSession(facts)
      const typed = (await leads.typedAt(row.issueId, row.attempt)).at(-1)
      const step = stepOf({ issue: loaded.issue, row, view, facts, drain }, typed, now)
      found.push({ row: { ...row, host: row.host }, name, issue: loaded.issue, view, drain, step })
    }
    return ok(found)
  })
  return looked.ok ? looked.value : []
}

/** Tells a working lead, once a drain, to finish its turn: the note reaches it as any note does. */
async function tell(deps: LeadDeps, { row, drain }: Lead): Promise<void> {
  const text =
    `your machine ${row.host} is being drained (${drain.reason}): finish the step you are on, start nothing new and end your turn. ` +
    'Your work is saved at the turn end and a new lead goes on from it on another machine'
  await deps.uow.run(async ({ work }) => {
    const said = await recordIn(work, deps, {
      issueId: row.issueId,
      key: key('noted', 'drain', row.issueId, row.attempt, drain.drainedAt.getTime()),
      event: { kind: 'noted', payload: { text: text.slice(0, 4_000), drain: true }, actor: 'factory' },
    })
    return said.ok ? ok(undefined) : said
  })
}

/** Has the lead's host save the worktree now and brings the save here: the next pass moves the lead. */
async function save(deps: LeadDeps, { row, name, issue }: Lead): Promise<void> {
  const saved = (await deps.terminals.save?.(name)) ?? ok(undefined)
  const { issueId, attempt, host, branch } = row
  const done = saved.ok ? await collectLead(deps, { issueId, attempt, host, repo: issue.repo, branch }) : saved
  if (!done.ok) reportLine('warn', `leads: ${name} on ${host} is not saved: ${done.error.detail}`, 'leads.drain')
}

/** `--wait` ran out: the turn is stopped, its end recorded (an interrupt fires no `Stop`), and the worktree saved. */
async function interrupt(deps: LeadDeps, lead: Lead): Promise<void> {
  const { row, name, view } = lead
  if (!row.terminal) return
  const stopped = await deps.terminals.interrupt(row.terminal)
  if (!stopped.ok || stopped.value !== 'stopped') return
  const at = deps.clock.now()
  const recorded = await deps.uow.run(async ({ leads }) => {
    await leads.appendHook({
      issue: row.issueId,
      attempt: row.attempt,
      session: name,
      fact: {
        key: key(name, 'turn_ended', view.turns, 'drain'),
        kind: 'turn_ended',
        at,
        payload: { interrupted: true },
      },
      receivedAt: at,
    })
    return ok(undefined)
  })
  if (recorded.ok) await save(deps, lead)
}

/**
 * Ends the attempt for the drain, in the caller's transaction. A waiting Issue keeps its wait, and no pass looks for the
 * lead that left. False: the Issue takes no move as it stands.
 */
export async function leaveDrained(
  { work, leads }: { work: WorkStore; leads: Pick<LeadStore, 'markGone'> },
  deps: LeadDeps,
  input: { issue: Issue; attempt: number; drain: HostDrain },
): Promise<Result<boolean, PortError>> {
  const { issue, attempt, drain } = input
  const recorded = await recordIn(work, deps, {
    issueId: issue.id,
    key: key('moved_host', issue.id, attempt, 'drain', issue.version),
    decidedOn: issue.version,
    event: {
      kind: 'moved_host',
      payload: {
        attempt,
        why: 'drain',
        detail: `${drain.host} is drained: ${drain.reason}`.slice(0, 2_000),
        ...(issue.wait ? { told: issue.wait.told } : {}),
      },
      actor: 'factory',
    },
  })
  if (!recorded.ok) return err(toPortError(recorded.error))
  const applied = recorded.value.result === 'applied'
  if (applied && recorded.value.issue.state === 'waiting') await leads.markGone(issue.id, attempt, deps.clock.now())
  return ok(applied)
}

async function move(deps: LeadDeps, { row, issue, drain }: Lead): Promise<boolean> {
  const moved = await deps.uow.run((repos) => leaveDrained(repos, deps, { issue, attempt: row.attempt, drain }))
  return moved.ok && moved.value
}

/**
 * One step of the lead tick, before the outbox: the leads of a drained host. A working lead is told to finish its turn; a
 * turn that ended moves once its save is here (asked for when the turn's own did not arrive), a dormant lead at once, and
 * after `--wait` a turn still running is interrupted first. Each lead is held by its guard, and a move decided on an Issue
 * that changed since the look is refused and looked at again. Returns how many moved.
 */
export async function drainLeads(deps: LeadDeps): Promise<number> {
  let moved = 0
  for (const lead of await drainedLeads(deps)) {
    if (lead.step === 'wait') continue
    await deps.guard.tryHold(lead.name, async () => {
      if (lead.step === 'tell') await tell(deps, lead)
      if (lead.step === 'save') await save(deps, lead)
      if (lead.step === 'interrupt') await interrupt(deps, lead)
      if (lead.step === 'move' && (await move(deps, lead))) moved++
    })
  }
  return moved
}
