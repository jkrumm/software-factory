import { leadKey } from '../domains/leads/names.ts'
import { leadKey as layoutKey, leadLateRef } from '../kernel/lead-layout.ts'
import type { HostLinks } from '../kernel/host-link.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, type PortError, portError } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { recordIn } from './issues.ts'
import { type LeadDeps, loadIssue } from './leads.ts'

const MINUTE_MS = 60_000

export interface HostSilencePorts {
  links: HostLinks
  /** the minutes a host may be silent before its attempts end */
  silenceMinutesOf: (host: string) => number
  /** whether the mini has its line; null: not known, which counts as up (`adapters/leads/linewatch.ts`) */
  online?: () => Promise<boolean | null>
  /** whether a land or a deploy request of the attempt has not ended */
  requestRuns: (issue: number, attempt: number) => Promise<boolean>
}

export interface HostSilence extends HostSilencePorts {
  /** the one late collection running: it speaks git over a link, so no lead pass waits for it */
  collecting?: Promise<void> | undefined
  /** per host that is down: the outage it counts, how long it was silent in it, and when that was last counted */
  silent: Map<string, { since: number; ms: number; at: number }>
}

export const hostSilence = (ports: HostSilencePorts): HostSilence => ({ ...ports, silent: new Map() })

/** While a host's link is down nothing happens to its leads: what cannot be seen is not gone, typed to or put to sleep. */
export const hostDown = (deps: Pick<LeadDeps, 'silence'>, host: string | null): boolean =>
  host !== null && deps.silence?.links(host)?.state().up === false

/**
 * Ends the attempts of every lead host that was silent past its allowance (`moved_host` host_lost): the Issue queues again
 * with no restart counted. The clock does not run while the mini's own line is down. An attempt with a land or a deploy
 * running waits for it, and one only watched after its ship is left. Returns how many ended.
 */
export async function endSilentHosts(deps: LeadDeps): Promise<number> {
  const silence = deps.silence
  if (!silence) return 0
  const remote = await deps.uow.run(async ({ leads }) => ok(await leads.remote()))
  if (!remote.ok) return 0
  const down = new Set(remote.value.map((lead) => lead.host).filter((host) => hostDown(deps, host)))
  for (const host of silence.silent.keys()) if (!down.has(host)) silence.silent.delete(host)
  if (down.size === 0) return 0
  const online = silence.online ? await silence.online() : null
  const now = deps.clock.now().getTime()
  const lost = new Map<string, number>()
  for (const host of down) {
    const since = silence.links(host)?.state().since.getTime() ?? now
    const known = silence.silent.get(host)
    const counted = known?.since === since ? known : { since, ms: 0, at: since }
    const ms = counted.ms + (online === false ? 0 : Math.max(0, now - counted.at))
    silence.silent.set(host, { since, ms, at: now })
    if (ms >= silence.silenceMinutesOf(host) * MINUTE_MS) lost.set(host, Math.floor(ms / MINUTE_MS))
  }
  let ended = 0
  for (const lead of remote.value) {
    const minutes = lost.get(lead.host)
    if (minutes === undefined) continue
    if (await silence.requestRuns(issueNumber(lead.issueId), lead.attempt)) continue
    const moved = await endAttempt(deps, lead, `its lead host ${lead.host} was silent for ${minutes} min`)
    if (!moved.ok)
      reportLine('error', `leads: ${lead.issueId} not moved off a silent host: ${moved.error.detail}`, 'leads.silence')
    else if (moved.value) ended++
  }
  return ended
}

function endAttempt(deps: LeadDeps, lead: { issueId: IssueId; attempt: number }, detail: string) {
  const { issueId, attempt } = lead
  return deps.uow.run<boolean, PortError>(async ({ work, leads }) => {
    const loaded = await loadIssue(work, issueId)
    const state = loaded?.issue.state
    if (loaded?.issue.attempt !== attempt || (state !== 'working' && state !== 'waiting')) return ok(false)
    const moved = await recordIn(work, deps, {
      issueId,
      // by version: a wait that keeps the Issue where it is ignores the move, and a later look may still make it
      key: key('moved_host', issueId, attempt, 'silent', loaded.issue.version),
      event: { kind: 'moved_host', payload: { attempt, why: 'host_lost', detail }, actor: 'factory' },
    })
    if (!moved.ok) return err(portError('refused', JSON.stringify(moved.error)))
    if (moved.value.result !== 'applied') return ok(false)
    await leads.markOutlived(issueId, attempt, deps.clock.now())
    return ok(true)
  })
}

/** Starts `collectOutlived` beside the pass, unless one still runs. */
export function startCollectOutlived(deps: LeadDeps): void {
  const { silence } = deps
  if (!silence || silence.collecting) return
  silence.collecting = collectOutlived(deps)
    .catch((error: unknown) =>
      reportLine('error', `leads: a late collection failed: ${String(error)}`, 'leads.silence'),
    )
    .finally(() => {
      silence.collecting = undefined
    })
}

/**
 * For each attempt a silent host outlived, once that host answers again: a save newer than what the mini holds is kept as
 * its late ref and named in a note on the Issue, and the container that ran on is removed. A step that fails is the next
 * pass's.
 */
export async function collectOutlived(deps: LeadDeps): Promise<void> {
  const { silence, saves } = deps
  if (!silence || !saves) return
  const outlived = await deps.uow.run(async ({ leads }) => ok(await leads.outlived()))
  if (!outlived.ok) return
  for (const lead of outlived.value) {
    if (silence.links(lead.host)?.state().up !== true) continue
    const { issueId, attempt, host, branch } = lead
    const issue = issueNumber(issueId)
    const failed = (detail: string) =>
      reportLine('warn', `leads: ${leadName(issueId, attempt)} on ${host}: ${detail}`, 'leads.silence')
    const located = await deps.repos.locate(lead.repo)
    if (!located.ok) {
      failed(located.error.detail)
      continue
    }
    const late = await saves.lateSave({ host, repo: located.value, issue, attempt, branch })
    if (!late.ok) {
      failed(late.error.detail)
      continue
    }
    if (late.value.sha !== null) {
      const noted = await noteLate(deps, issueId, attempt)
      if (!noted.ok) {
        failed(noted.error.detail)
        continue
      }
    }
    // the host's terminal and its container: the finalize left both, and nothing lists the attempt as placed any more
    const removed = await deps.terminals.close(leadKey(issueId, attempt), host)
    if (!removed.ok) {
      failed(removed.error.detail)
      continue
    }
    await deps.uow.run(async ({ leads }) => ok(await leads.markOutlived(issueId, attempt, null)))
  }
}

const leadName = (issue: IssueId, attempt: number) => layoutKey(issueNumber(issue), attempt)

function noteLate(deps: LeadDeps, issueId: IssueId, attempt: number) {
  const ref = leadLateRef(leadName(issueId, attempt))
  const text = `The lead host of attempt ${attempt} is back. It saved work newer than what was on the mini when the attempt ended: \`${ref}\` in the repo holds it.`
  return deps.uow.run<void, PortError>(async ({ work }) => {
    const noted = await recordIn(work, deps, {
      issueId,
      key: key('noted', issueId, 'late', attempt),
      event: { kind: 'noted', payload: { text }, actor: 'factory' },
    })
    return noted.ok ? ok(undefined) : err(portError('refused', JSON.stringify(noted.error)))
  })
}
