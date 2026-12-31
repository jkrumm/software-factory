import { HANDOVER_TURN_GRACE_MS, HANDOVER_WAIT_MS } from '../domains/leads/light.ts'
import { leadKey } from '../domains/leads/names.ts'
import { deriveSession } from '../domains/leads/session.ts'
import type { BranchClosure, FinalizeStep, LeadCheckout } from '../domains/leads/ports.ts'
import type { QualityStore } from '../domains/quality/store.ts'
import type { EffectOf } from '../domains/work/effects.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, type PortError, portError, type Result } from '../kernel/result.ts'
import { collectLead } from './lead-saves.ts'
import { type LeadDeps, loadIssue } from './leads.ts'
import { hostPorts } from './lead-lines.ts'

/** Why a finalize of a handed-over landing left the worktree: the next lead goes on in it. */
const KEPT_FOR_LANDING = 'the next lead lands from it'

interface Closing {
  closed: BranchClosure
  shipped: string[]
}

/** The commits every attempt shipped, as quality recorded them: what a squash-merged branch is recognised by. */
export async function shippedCommits(quality: QualityStore, issue: IssueId, attempts: number): Promise<string[]> {
  const shipped = new Set<string>()
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const ship = (await quality.lastShip(issue, attempt))?.commits
    for (const sha of [...(ship?.commits ?? []), ...(ship?.branchCommits ?? [])]) shipped.add(sha)
  }
  return [...shipped]
}

type FinalizeEffect = EffectOf<'finalize'> & { issueId: IssueId }

/** The branch cleaning alone, for a close whose attempt was finalized while the Issue was open. */
async function cleanClosed(
  deps: LeadDeps,
  issue: IssueId,
  repo: string,
  closing: Closing,
): Promise<Result<void, PortError>> {
  const located = await deps.repos.locate(repo)
  if (!located.ok) return located.error.kind === 'refused' ? ok(undefined) : located
  const cleaned = await deps.branches.clean({ repo: located.value, issue: issueNumber(issue), ...closing })
  return cleaned.ok ? ok(undefined) : cleaned
}

/** The save and step refs of a closed Issue's attempts, out of the mini's repo. */
async function forgetSaves(
  deps: LeadDeps,
  input: { issue: IssueId; attempts: number; repo: string },
): Promise<Result<void, PortError>> {
  if (!deps.saves) return ok(undefined)
  const located = await deps.repos.locate(input.repo)
  if (!located.ok) return located.error.kind === 'refused' ? ok(undefined) : located
  return deps.saves.forget({ repo: located.value, issue: issueNumber(input.issue), attempts: input.attempts })
}

/**
 * Whether the finalize still waits for the handover the leaving lead was asked for (`note_lead` of version `asked`): its
 * note was typed, no turn since it ended, and the lead is alive and inside the wait's bound. A lead that never took the note
 * (gone, never started) or that ended has nothing to wait for.
 */
async function handoverPending(
  deps: LeadDeps,
  input: { issue: IssueId; attempt: number; name: string; asked: number },
): Promise<Result<boolean, PortError>> {
  const read = await deps.uow.run(async ({ leads }) =>
    ok({
      delivery: await leads.delivery(key('note_lead', input.issue, input.asked)),
      view: deriveSession(await leads.hookFacts(input.name)),
    }),
  )
  if (!read.ok) return read
  const { delivery, view } = read.value
  if (!delivery?.typedAt || view.state === 'gone') return ok(false)
  const answered =
    view.lastTurnAt !== null &&
    view.lastTurnAt.getTime() > delivery.typedAt.getTime() - HANDOVER_TURN_GRACE_MS &&
    view.state !== 'working'
  if (answered) return ok(false)
  return ok(deps.clock.now().getTime() - delivery.typedAt.getTime() < HANDOVER_WAIT_MS)
}

/**
 * What the attempt has on its lead host, taken away after a last fetch of what it pushed; with `twin` the mini's worktree
 * of its branch is made first, for the next lead to go on in. Answers why something stayed there, null when nothing did. A
 * host that cannot be reached is an error: the outbox asks again. A `lost` host is not asked at all.
 */
async function clearHost(
  deps: LeadDeps,
  input: { checkout: Omit<LeadCheckout, 'repo'>; repo: string; twin: boolean; lost: boolean },
): Promise<Result<string | null, PortError>> {
  const ports = hostPorts(deps)
  if (!ports.ok) return ports
  const { checkouts } = ports.value
  const { host } = input.checkout
  const located = await deps.repos.locate(input.repo)
  if (!located.ok) {
    return located.error.kind === 'refused' ? ok(`its checkout on ${host} stayed: ${located.error.detail}`) : located
  }
  const checkout = { ...input.checkout, repo: located.value }
  if (input.lost) {
    const dropped = await checkouts.dropStepTwin(checkout)
    if (!dropped.ok) return dropped
    // the next attempt lands from the mini's own branch: what only the silent host holds comes later, as the late ref
    const there = input.twin ? await checkouts.twinThere(checkout) : ok(null)
    return there.ok ? ok(`its checkout on ${host} stayed: the host is silent`) : there
  }
  if (input.twin) {
    const made = await checkouts.twin(checkout)
    if (!made.ok) return made
  }
  const removed = await checkouts.remove(checkout)
  if (!removed.ok) return removed
  return ok('kept' in removed.value ? `its checkout on ${host} stayed: ${removed.value.kept}` : null)
}

/**
 * `finalize`, once per attempt (and once more when a close plans its own, `closed`), in this order: the repo claim goes back (through capacity's port), so nothing below can
 * keep the next Issue waiting; the lead's terminals are closed, so nothing writes after them; its transcripts are
 * archived; what it has on a lead host is removed there; its worktree and branch are removed when clean and on the base, otherwise kept and said so; and when the
 * Issue is closed, the branches of all its leads are cleaned off the remote default's side (`LeadBranches`). Each step is a
 * fact stored when it is done, so a crash between two steps replays to one of each, and a finalize that is done is a no-op.
 * The exception is the close's: an attempt a restart already finalized while the Issue was open skips every step, and
 * only cleans the branches (idempotent), failing so the outbox retries when it cannot.
 */
export async function finalizeLead(deps: LeadDeps, effect: FinalizeEffect): Promise<Result<void, PortError>> {
  const { issueId: issue } = effect
  const { attempt } = effect.payload
  const name = leadKey(issue, attempt)

  const read = await deps.uow.run(async ({ work, leads, quality }) => {
    const finalization = await leads.finalization(issue, attempt)
    const loaded = await loadIssue(work, issue)
    const row = await leads.attempt(issue, attempt)
    const closing: Closing | null =
      loaded?.issue.state === 'closed'
        ? {
            closed:
              loaded.issue.outcome === 'dropped' || loaded.issue.outcome === 'cancelled'
                ? loaded.issue.outcome
                : 'other',
            shipped: await shippedCommits(quality, issue, loaded.issue.attempt),
          }
        : null
    // A worktree is judged against what THIS attempt shipped, closed Issue or not: a squash leaves its branch off the base,
    // and another attempt's landed commit says nothing about this attempt's own commits.
    const last = (await quality.lastShip(issue, attempt))?.commits
    const shipped = [...(last?.commits ?? []), ...(last?.branchCommits ?? [])]
    return ok({ finalization, repo: loaded?.issue.repo ?? null, row, closing, shipped })
  })
  if (!read.ok) return read
  const { finalization, repo, row, closing, shipped } = read.value
  if (finalization?.doneAt) {
    if (!effect.payload.closed || closing === null || repo === null) return ok(undefined)
    const forgotten = await forgetSaves(deps, { issue, attempts: attempt, repo })
    return forgotten.ok ? cleanClosed(deps, issue, repo, closing) : forgotten
  }
  const done = (step: FinalizeStep) => finalization?.steps[step] !== undefined
  // Its host was silent past its allowance: nothing below asks it anything. `collectOutlived` takes what is there later.
  const lost = row?.outlivedAt != null

  const mark = async (
    step: FinalizeStep,
    detail?: { archived?: number; kept?: string | null; path?: string | null },
  ) => {
    const at = deps.clock.now()
    return deps.uow.run(async ({ leads }) => {
      await leads.markStep(issue, attempt, step, at, detail)
      return ok(undefined)
    })
  }

  if (!done('claim')) {
    const released = await deps.claims.release({ issue, attempt })
    if (!released.ok) return released
    const marked = await mark('claim')
    if (!marked.ok) return marked
  }

  // A move-up of the lead row asked the leaving lead for its handover: its terminal stays until it has answered, ended, or
  // the wait's bound passed (then its last words are the handover).
  if (!done('terminals') && effect.payload.handover !== undefined) {
    const pending = await handoverPending(deps, { issue, attempt, name, asked: effect.payload.handover })
    if (!pending.ok) return pending
    if (pending.value) return err(portError('refused', 'the leaving lead is writing its handover'))
  }

  if (!done('terminals')) {
    const closed = lost ? ok(undefined) : await deps.terminals.close(name)
    if (!closed.ok) return closed
    // A close mid-turn kills the session before its `SessionEnd` hook runs, and `followLeads` looks at open Issues only:
    // without this end its turn stays open for good.
    const at = deps.clock.now()
    const ended = await deps.uow.run(async ({ leads }) => {
      await leads.appendHook({
        issue,
        attempt,
        session: name,
        fact: { key: key(name, 'pane_gone'), kind: 'pane_gone', at, payload: {} },
        receivedAt: at,
      })
      return ok(undefined)
    })
    if (!ended.ok) return ended
    if (row?.host != null && !lost) {
      const ports = hostPorts(deps)
      const shut = ports.ok ? await ports.value.lines.close({ issueId: issue, attempt, host: row.host }) : ports
      if (!shut.ok) return shut
    }
    const marked = await mark('terminals')
    if (!marked.ok) return marked
  }

  // Before the archive and the removal: the last turn's transcript and save may still be on the host alone.
  if (!done('transcripts') && repo !== null && row?.host != null && !lost) {
    const collected = await collectLead(deps, { issueId: issue, attempt, host: row.host, repo, branch: row.branch })
    // a repo that is no longer configured has nothing to give; a host that does not answer is tried again
    if (!collected.ok && collected.error.kind !== 'refused') return collected
  }

  if (!done('transcripts')) {
    // Every session the lead ran (a resume or a compaction starts another), as its hooks reported them.
    // read again: the collect above may just have stored a session's start off the host's spool
    const stored = await deps.uow.run(async ({ leads }) => ok(await leads.hookFacts(name)))
    if (!stored.ok) return stored
    const sessions = stored.value
      .filter((fact) => fact.kind === 'session_started')
      .flatMap((fact) => {
        const claudeSession = fact.payload.claudeSessionId
        const transcriptPath = fact.payload.transcriptPath
        return typeof claudeSession === 'string' && typeof transcriptPath === 'string'
          ? [{ claudeSession, transcriptPath }]
          : []
      })
    const unique = [...new Map(sessions.map((session) => [session.claudeSession, session])).values()]
    const archived = await deps.transcripts.archive({ issue, attempt, account: row?.account ?? null, sessions: unique })
    if (!archived.ok) return archived
    const marked = await mark('transcripts', { archived: archived.value.archived })
    if (!marked.ok) return marked
  }

  if (!done('worktree')) {
    let left: string | null = null
    if (repo !== null && row?.host != null && row.worktreePath !== null) {
      const away = await clearHost(deps, {
        checkout: { host: row.host, issue: issueNumber(issue), attempt, branch: row.branch },
        repo,
        twin: effect.payload.keep !== undefined && closing === null,
        lost,
      })
      if (!away.ok) return away
      left = away.value
    }
    if (effect.payload.keep && closing === null && row?.worktreePath != null) {
      // The next attempt lands from this tree and branch.
      const kept = [KEPT_FOR_LANDING, left].filter(Boolean).join('; ')
      const marked = await mark('worktree', { kept, path: row.worktreePath })
      if (!marked.ok) return marked
    } else if (repo === null || (row?.worktreePath == null && closing === null)) {
      // No worktree was ever made for this attempt, and no branches to clean: nothing to take away.
      const marked = await mark('worktree')
      if (!marked.ok) return marked
    } else {
      const located = await deps.repos.locate(repo)
      if (!located.ok && located.error.kind !== 'refused') return located
      const notes: string[] = left === null ? [] : [left]
      let path: string | null = null
      if (row?.worktreePath != null) {
        const removal = located.ok
          ? await deps.worktrees.remove({
              repo: located.value,
              branch: row.branch,
              path: row.worktreePath,
              shipped,
              issue: issueNumber(issue),
              attempt,
            })
          : ok({ kept: `the repo ${repo} cannot be found: ${located.error.detail}`, path: row.worktreePath })
        if (!removal.ok) return removal
        if ('kept' in removal.value) {
          notes.push(removal.value.kept)
          path = removal.value.path
        }
      }
      if (closing !== null && located.ok) {
        const cleaned = await deps.branches.clean({ repo: located.value, issue: issueNumber(issue), ...closing })
        if (cleaned.ok) notes.push(...cleaned.value.kept.map((k) => `branch ${k.branch} kept: ${k.why}`))
        else notes.push(`branches not cleaned: ${cleaned.error.detail}`)
      }
      const marked = await mark('worktree', { kept: notes.join('; ') || null, path })
      if (!marked.ok) return marked
    }
  }

  // A closed Issue is gone on from no more; an open one's next attempt starts from the saves.
  if (closing !== null && repo !== null) {
    const forgotten = await forgetSaves(deps, { issue, attempts: attempt, repo })
    if (!forgotten.ok) return forgotten
  }

  const at = deps.clock.now()
  const finished = await deps.uow.run(async ({ leads }) => {
    await leads.markFinalized(issue, attempt, at)
    return ok(undefined)
  })
  return finished.ok ? ok(undefined) : finished
}
