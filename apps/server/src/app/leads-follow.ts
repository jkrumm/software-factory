import type { LeadAttempt, TerminalInfo } from '../domains/leads/ports.ts'
import type { Issue } from '../domains/work/issue.ts'
import { leadKey, tabName } from '../domains/leads/names.ts'
import { deriveSession } from '../domains/leads/session.ts'
import { issueNumber } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { ok } from '../kernel/result.ts'
import { type LeadDeps, loadIssue } from './leads.ts'
import { HOST_RESTARTED, reviveAndTell, tellMoved } from './leads-note.ts'
import { leadGone } from './leads-start.ts'

/** The most wall-clock a pass spends naming tabs; what is left retries next pass, and gone-detection is never cut. */
export const NAME_TABS_BUDGET_MS = 15_000

/** After this much wall-clock a pass starts no further session over a shell (`LeadRevivals`); what is left waits for the next pass. */
const REVIVE_BUDGET_MS = 60_000

/**
 * Finds the leads whose terminal is gone: each started lead of a `working` Issue is looked up in herdr-core by its key,
 * and one with no running terminal, past the grace (from the later of its start and its last hook event), is a lead
 * gone. A core or a lead host that does not answer says nothing, never "gone". The lost terminal is also a fact of the session's
 * hook stream (`pane_gone`), so its derived state reads `gone`. A terminal that lives but runs no agent (a host restart
 * brings every kept terminal back as a login shell, and its session read `gone` or `idle` from events older than the
 * restart) is a lead lost the same way, yet revivable: past the grace the loss is recorded (the health line and the friction
 * count read it) and the session starts again with `--resume`, several leads at once (`LeadRevivals`); the third failed start
 * takes the lost path. The same look names the tab of each lead that runs,
 * whatever its Issue waits for (`nameTab`: the app adopts a tab after the start, so the start cannot). Last, a `working`
 * Issue whose attempt is already gone (`requeueOrphans`). Returns how many leads were found gone.
 */
export async function followLeads(deps: LeadDeps, signal?: AbortSignal): Promise<number> {
  const followed = await deps.uow.run(async ({ work, leads }) => {
    const out: {
      row: LeadAttempt
      since: Date | null
      session: string | null
      issue: Issue
      title: string
      working: boolean
    }[] = []
    for (const row of await leads.followed()) {
      const loaded = await loadIssue(work, row.issueId)
      if (!loaded || loaded.issue.state === 'closed' || loaded.issue.attempt !== row.attempt) continue
      const view = deriveSession(await leads.hookFacts(leadKey(row.issueId, row.attempt)))
      out.push({
        row,
        since: view.lastEventAt ?? row.startedAt,
        session: view.claudeSession,
        issue: loaded.issue,
        title: loaded.issue.title,
        working: loaded.issue.state === 'working',
      })
    }
    return ok({
      rows: out,
      open: new Set((await leads.openLosses()).map((loss) => leadKey(loss.issueId, loss.attempt))),
    })
  })
  if (!followed.ok) return 0
  const { rows, open } = followed.value
  // One look for the whole pass: a herdr-core process per lead was a start each, and the pass ran them all at once.
  const listed =
    rows.length > 0
      ? await deps.terminals.findMany(rows.map(({ row }) => leadKey(row.issueId, row.attempt)))
      : ok(new Map<string, TerminalInfo[]>())
  const namingStart = deps.clock.now().getTime()
  const shells: Shell[] = []
  let lost = 0
  for (const { row, since, session, issue, title, working } of rows) {
    const name = leadKey(row.issueId, row.attempt)
    // Left out: the lead's host cannot be asked now, which says nothing of the lead.
    const terminals = listed.ok ? listed.value.get(name) : undefined
    if (!terminals) continue
    // The label marks a tab the factory made; the name comes from the title, so a lead started before the label carried it is named too.
    for (const { live, tab, tabName: made } of terminals) {
      if (!live || !tab || !made) continue
      if (signal?.aborted || deps.clock.now().getTime() - namingStart >= NAME_TABS_BUDGET_MS) continue
      await deps.terminals.nameTab({ tab, name: tabName(title) })
    }
    // A dormant lead has no process by design: its wake starts the session again, and a failed start takes the lost path.
    if (!working || row.dormantAt) continue
    const running = terminals.filter((terminal) => terminal.live)
    if (running.some((terminal) => terminal.agent)) {
      // Its agent runs again (revived, or started by hand): the loss, if one was open, is over.
      if (open.has(name)) {
        await deps.uow.run(async ({ leads }) => {
          await leads.markAgentFound(row.issueId, row.attempt, deps.clock.now())
          return ok(undefined)
        })
      }
      continue
    }
    const quiet = deps.clock.now().getTime() - Math.max(row.startedAt?.getTime() ?? 0, since?.getTime() ?? 0)
    if (quiet < deps.graceMs) continue
    if (running.length > 0) {
      shells.push({ row, name, session, issue, open: open.has(name) })
      continue
    }
    const at = deps.clock.now()
    const recorded = await deps.uow.run(async ({ leads }) => {
      await leads.appendHook({
        issue: row.issueId,
        attempt: row.attempt,
        session: name,
        fact: { key: key(name, 'pane_gone'), kind: 'pane_gone', at, payload: {} },
        receivedAt: at,
      })
      return ok(undefined)
    })
    if (!recorded.ok) continue
    // What the look saw goes with the loss: the next lead and the friction read can tell a vanished terminal from a dead one.
    const seen = terminals.length === 0 ? 'none under its key' : `${terminals.length} under its key, none live`
    const detail = `its terminal was lost (terminals: ${seen}; last hook event: ${since ? `${Math.round((deps.clock.now().getTime() - since.getTime()) / 60_000)} min ago` : 'none'}; session: ${session ? 'on file' : 'unknown'})`
    const gone = await leadGone(deps, row.issueId, row.attempt, detail)
    if (gone.ok) lost++
  }
  const revived = await reviveShells(deps, shells, namingStart, signal)
  const requeued = await requeueOrphans(deps)
  // A start that threw ends the pass only here, after every other lead had its turn.
  const threw = revived.find((outcome) => outcome.status === 'rejected')
  if (threw) throw threw.reason
  return lost + requeued
}

interface Shell {
  row: LeadAttempt
  name: string
  session: string | null
  issue: Issue
  open: boolean
}

/**
 * Starts the sessions over the shells of one pass through the limiter of the process. Finding or running a terminal stays
 * one at a time (`Terminals.revive`); only the wait for its proof overlaps.
 */
function reviveShells(deps: LeadDeps, shells: Shell[], since: number, signal?: AbortSignal) {
  let revivedAny = false
  return Promise.allSettled(
    shells.map((shell) =>
      deps.revivals.run(shell.name, async () => {
        if (signal?.aborted) return
        // A lead another pass or a note holds is being told or started there: the next pass looks again.
        await deps.guard.tryHold(shell.name, async () => {
          // The pass's list is old by now: only a lead whose terminal still runs a shell is started over.
          const listed = await deps.terminals.findMany([shell.name])
          if (!listed.ok) return
          const running = (listed.value.get(shell.name) ?? []).filter((terminal) => terminal.live)
          if (running.length === 0 || running.some((terminal) => terminal.agent)) return
          // A quiet window holds the start over a shell too: its first prompt is a turn.
          if (await deps.claims.quiet?.(shell.row.issueId)) return
          // The first start of a pass always runs; a later one only while the pass has time left.
          if (signal?.aborted || (revivedAny && deps.clock.now().getTime() - since >= REVIVE_BUDGET_MS)) return
          revivedAny = true
          await reviveShell(deps, shell)
        })
      }),
    ),
  )
}

/**
 * A lead lost while its Issue waited is marked gone and the Issue ignores the loss; the wait's end then puts it to work
 * with no lead, and its note returns unsent. Such an attempt is in no other look: its loss is recorded again, past the
 * grace, so the Issue takes a new lead (or stalls as `lead_gone`).
 */
async function requeueOrphans(deps: LeadDeps): Promise<number> {
  const found = await deps.uow.run(async ({ work, leads }) => {
    const out: { row: LeadAttempt; version: number }[] = []
    for (const row of await leads.orphaned()) {
      if (deps.clock.now().getTime() - (row.goneAt?.getTime() ?? 0) < deps.graceMs) continue
      const loaded = await loadIssue(work, row.issueId)
      if (loaded) out.push({ row, version: loaded.issue.version })
    }
    return ok(out)
  })
  if (!found.ok) return 0
  let requeued = 0
  for (const { row, version } of found.value) {
    const gone = await leadGone(
      deps,
      row.issueId,
      row.attempt,
      'its lead was lost while the Issue waited: the wait ended with no lead to take it',
      version,
    )
    if (gone.ok) requeued++
  }
  return requeued
}

/** A lead whose terminal runs a shell: the loss is recorded once, and the session starts again over it, told the host restarted. */
async function reviveShell(deps: LeadDeps, input: Shell): Promise<void> {
  const { row, name, session, issue, open } = input
  if (!open) {
    await deps.uow.run(async ({ leads }) => {
      await leads.markAgentLost(row.issueId, row.attempt, deps.clock.now())
      return ok(undefined)
    })
  }
  // A spent account refuses the session's first prompt: the attempt moves first. A read that fails is the next pass's.
  const id = { issue: row.issueId, attempt: row.attempt }
  if (session && !(await deps.seats.moveSpent(id)).ok) return
  const seat = await deps.seats.seat(id)
  if (!seat.ok) return
  const known = seat.value.account !== 'default'
  const movedTo = known && seat.value.account !== row.account ? seat.value.account : null
  const restarted = `Factory, Issue ${issueNumber(row.issueId)}: ${HOST_RESTARTED}`
  // A start that failed stored the account already: what moved it still has to be said.
  const from = row.movedFrom ?? row.account
  const told =
    known && seat.value.account !== from ? await tellMoved(deps, from, seat.value.account, restarted) : ok(restarted)
  if (!told.ok) return
  // A failure is counted by the start itself: the third one, or one a retry cannot fix, takes the lost path.
  await reviveAndTell(deps, {
    issue: row.issueId,
    attempt: row.attempt,
    name,
    text: told.value,
    dormant: {
      session,
      branch: row.branch,
      worktree: row.worktreePath,
      host: row.host,
      repoPath: row.repoPath,
      account: row.account,
      movedFrom: row.movedFrom,
      issue,
    },
    ...(movedTo ? { account: movedTo } : {}),
  })
}
