import type { TickAnswer } from '@software-factory/contract'
import type { EffectPorts } from '../domains/work/ports.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { sweepLive } from './lead-live.ts'
import { startLead } from './leads-start.ts'
import { noteLead } from './leads-note.ts'
import { finalizeLead } from './leads-finalize.ts'
import { followLeads } from './leads-follow.ts'
import { quiesceLeads } from './leads-quiesce.ts'
import { endSilentHosts, startCollectOutlived } from './leads-silence.ts'
import { drainLeads } from './host-drain.ts'
import { endSilentTurns, holdWalledLeads } from './leads-held.ts'
import { resendUnheard } from './leads-unheard.ts'
import { type ApiErrorMemory, handleApiErrors, NO_API_ERRORS } from './leads-api-errors.ts'
import { type LeadDeps } from './leads.ts'
import { keepLines } from './lead-lines.ts'
import { runOutbox } from './outbox.ts'
import {
  type ArchiveTidyMemory,
  startArchiveTidy,
  startWorktreeSweep,
  type WorktreeSweepMemory,
} from './leads-sweep.ts'
import { errorAttrs, passAttrs, reportLine } from '../kernel/telemetry.ts'

/** The effect ports the leads bring; the composition adds the other packages' (`start_watch` is quality's). */
export function leadPorts(deps: LeadDeps): Pick<EffectPorts, 'start_lead' | 'note_lead' | 'finalize'> {
  return {
    start_lead: (effect) => startLead(deps, effect),
    note_lead: (effect) => noteLead(deps, effect),
    finalize: (effect) => finalizeLead(deps, effect),
  }
}

export interface LeadTickDeps {
  leads: LeadDeps
  ports: EffectPorts
  /** stores what the hooks spooled since the last pass; returns the lines read and the files walked */
  replaySpool: () => Promise<{ lines: number; files: number }>
  /** what the API-error path keeps between passes */
  apiErrorMemory: ApiErrorMemory
  /** the retry of kept worktrees: omitted, none runs */
  worktreeSweep?: WorktreeSweepMemory
  /** the hourly pass over the transcript archive: omitted, none runs */
  archiveTidy?: ArchiveTidyMemory
  /** the server's drain: once aborted, the pass starts no further step */
  signal?: AbortSignal
}

/** Runs a step and puts how long it took on the pass span, whether or not it failed. */
async function timed<T>(name: 'spool.ms' | 'follow.ms' | 'outbox.ms', step: () => Promise<T>): Promise<T> {
  const began = performance.now()
  try {
    return await step()
  } finally {
    passAttrs({ [name]: Math.round(performance.now() - began) })
  }
}

/**
 * One pass of the lead tick: the lines of the leads on lead hosts are opened, the spool's lines are stored, the leads whose terminal is gone are found (and the tabs of those that run named), the sessions whose turn ended on an API error are found and answered, then the outbox
 * runs (claim, call, record). Every step finds its own work done, so a pass twice in a row does nothing twice. A step
 * that fails does not hold the others back.
 */
export async function leadTick(deps: LeadTickDeps): Promise<Result<TickAnswer, PortError>> {
  await keepLines(deps.leads).catch((error: unknown) => {
    reportLine(
      'error',
      `the lines of the leads on lead hosts failed: ${error instanceof Error ? error.message : String(error)}`,
      'leads.lines_failed',
      errorAttrs(error),
    )
  })
  const spool = await timed('spool.ms', deps.replaySpool).catch((error: unknown) => {
    reportLine(
      'error',
      `spool replay failed: ${error instanceof Error ? error.message : String(error)}`,
      'leads.spool_replay_failed',
      errorAttrs(error),
    )
    return null
  })
  if (spool) passAttrs({ 'spool.files': spool.files })
  const replayed = spool?.lines ?? 0
  // A drain ends the pass before its next step, never inside one: every step finds its own work done, so the next boot
  // takes up what was skipped, and an effect is claimed (leased for minutes) only when it is about to run.
  const draining = () => deps.signal?.aborted === true
  // Before the follow pass: an attempt ended here is queued, and nothing below looks for its lead any more.
  if (!draining()) {
    await endSilentHosts(deps.leads).catch((error: unknown) => {
      reportLine(
        'error',
        `silent hosts failed: ${error instanceof Error ? error.message : String(error)}`,
        'leads.silence_failed',
        errorAttrs(error),
      )
    })
    startCollectOutlived(deps.leads)
  }
  const lost = draining() ? 0 : await timed('follow.ms', () => followLeads(deps.leads, deps.signal))
  // Before the outbox: a note waiting on a session that ended on an API error is typed in this very pass, not the next.
  const apiErrors = draining()
    ? NO_API_ERRORS
    : await handleApiErrors(deps.leads, deps.apiErrorMemory).catch((error: unknown) => {
        reportLine(
          'error',
          `api error path failed: ${error instanceof Error ? error.message : String(error)}`,
          'leads.api_error_path_failed',
          errorAttrs(error),
        )
        return NO_API_ERRORS
      })
  // A turn the account's wall refused leaves no hook behind: found here, so the Issue stalls as a wall and is woken when the window opens.
  if (!draining()) {
    await holdWalledLeads(deps.leads).catch((error: unknown) => {
      reportLine(
        'error',
        `held leads failed: ${error instanceof Error ? error.message : String(error)}`,
        'leads.held_failed',
        errorAttrs(error),
      )
    })
  }
  // After the wall: a turn silent for hours with nothing written had its end lost, and only an ended turn is nudged.
  if (!draining()) {
    await endSilentTurns(deps.leads).catch((error: unknown) => {
      reportLine(
        'error',
        `silent turns failed: ${error instanceof Error ? error.message : String(error)}`,
        'leads.silent_turns_failed',
        errorAttrs(error),
      )
    })
  }
  // Before the outbox, in the same pass: a wake runs after the lead is dormant or not at all, never between the two halves.
  if (!draining()) {
    await quiesceLeads(deps.leads).catch((error: unknown) => {
      reportLine(
        'error',
        `quiescing failed: ${error instanceof Error ? error.message : String(error)}`,
        'leads.quiesce_failed',
        errorAttrs(error),
      )
    })
  }
  // Before the outbox: a note typed in this pass is judged only once its turn has had time to begin.
  if (!draining()) {
    await resendUnheard(deps.leads).catch((error: unknown) => {
      reportLine(
        'error',
        `resending unheard notes failed: ${error instanceof Error ? error.message : String(error)}`,
        'leads.resend_unheard_failed',
        errorAttrs(error),
      )
    })
  }
  // after quiescing: a lead on a drained host that reached its turn end moves in this pass
  if (!draining()) {
    await drainLeads(deps.leads).catch((error: unknown) => {
      reportLine(
        'error',
        `draining a host failed: ${error instanceof Error ? error.message : String(error)}`,
        'leads.drain_failed',
      )
    })
  }
  if (!draining() && deps.leads.live) {
    const { uow, live, stories } = deps.leads
    await stories?.pass(draining)
    const swept = await sweepLive({ uow, live, ...(stories ? { stories } : {}) })
    if (!swept.ok) reportLine('error', `live files not swept: ${swept.error.detail}`, 'leads.live_sweep_failed')
  }
  if (draining()) return ok({ outbox: { ran: 0, failed: 0 }, replayed, lost, apiErrors })
  if (deps.worktreeSweep) startWorktreeSweep(deps.leads, deps.worktreeSweep, deps.signal)
  if (deps.archiveTidy) startArchiveTidy(deps.leads, deps.archiveTidy)
  const outbox = await timed('outbox.ms', () =>
    runOutbox({
      uow: deps.leads.uow,
      clock: deps.leads.clock,
      ports: deps.ports,
      ...(deps.signal ? { signal: deps.signal } : {}),
    }),
  )
  if (!outbox.ok) return outbox
  return ok({ outbox: outbox.value, replayed, lost, apiErrors })
}
