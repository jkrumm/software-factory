import { leadKey } from '../domains/leads/names.ts'
import type { LeadCheckout, LeadCheckouts, LeadLines, Worktree } from '../domains/leads/ports.ts'
import { ok, err, portError, type Result } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import type { LeadDeps } from './leads.ts'

/**
 * Opens the line of every attempt on a lead host and closes those of finished ones. The first step of a lead pass: a
 * restart of the server closed them all, and a lead's hooks and calls wait for its own.
 */
export async function keepLines(deps: Pick<LeadDeps, 'uow' | 'lines'>): Promise<void> {
  if (!deps.lines) return
  const remote = await deps.uow.run(async ({ leads }) => ok(await leads.remote()))
  if (!remote.ok) {
    reportLine('error', `the leads on lead hosts could not be read: ${remote.error.detail}`, 'leads.lines_unread')
    return
  }
  for (const said of await deps.lines.keep(remote.value)) reportLine('warn', said, 'leads.line_closed')
}

/** The host of each lead that runs on one, by its key. */
export const hostsByKey = (uow: LeadDeps['uow']): Promise<Result<Map<string, string>>> =>
  uow.run(async ({ leads }) =>
    ok(new Map((await leads.remote()).map((lead) => [leadKey(lead.issueId, lead.attempt), lead.host]))),
  )

/** The ports of a lead on a lead host; a server without them has no such lead, so an attempt that names a host waits. */
export const hostPorts = (
  deps: Pick<LeadDeps, 'checkouts' | 'lines'>,
): Result<{ checkouts: LeadCheckouts; lines: LeadLines }> =>
  deps.checkouts && deps.lines
    ? ok({ checkouts: deps.checkouts, lines: deps.lines })
    : err(portError('gone', 'this server has no lead hosts'))

/** The attempt's checkout on its host, made where it is missing. */
export async function openCheckout(
  deps: Pick<LeadDeps, 'checkouts' | 'lines'>,
  checkout: LeadCheckout & { start?: string; save?: string },
): Promise<Result<Worktree>> {
  const ports = hostPorts(deps)
  return ports.ok ? ports.value.checkouts.open(checkout) : ports
}
