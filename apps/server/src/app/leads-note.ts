import { holdsClaim, WAKE_RETRY_MS } from '../domains/capacity/claims.ts'
import type { Filer } from '@software-factory/contract'
import { field, type HistoryRecord } from '../domains/leads/history.ts'
import { movedNote, noteText } from '../domains/leads/note.ts'
import { leadKey, tabName } from '../domains/leads/names.ts'
import { deriveSession } from '../domains/leads/session.ts'
import type { Delivery, LeadStore, TerminalInfo } from '../domains/leads/ports.ts'
import type { Issue } from '../domains/work/issue.ts'
import type { EffectOf } from '../domains/work/effects.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { leadGone, NO_ORIGIN, seatOf, trialWindow } from './leads-start.ts'
import { type LeadDeps, loadIssue } from './leads.ts'
import { hostDown } from './leads-silence.ts'
import { openCheckout } from './lead-lines.ts'

type NoteEffect = EffectOf<'note_lead'> & { issueId: IssueId }

/** How long a note to a waiting or watching lead waits for its turn to end before it is typed into the turn. */
const HOLD_MS = 30_000

/** What starting a lead's session again needs (a dormant lead, or one whose terminal fell back to a shell), read in the same look as the delivery. */
export interface Dormant {
  session: string | null
  /** the attempt's row's branch: an attempt that took over a landing runs on an earlier one's */
  branch: string
  worktree: string | null
  /** the lead host the attempt runs on; null: the mini */
  host: string | null
  repoPath: string | null
  account: string | null
  /** the account an earlier start that failed left (`LeadAttempt.movedFrom`) */
  movedFrom: string | null
  issue: Issue
}

/** What a session started again over a shell is told first: the host's restart took everything the old session had running. */
export const HOST_RESTARTED =
  'The host restarted: your terminal came back as a shell and this session was started again with `--resume`. ' +
  'Everything that ran in the background (checks, builds, merge windows, subagents, waits) is gone. ' +
  'Check git, the pull request and production before you repeat anything that left the machine, then go on.'

/** What a session resumed in a worktree made again is told first: the old tree was removed while it waited. */
const WORKTREE_RESTORED =
  'Your worktree was removed while you waited and has been made again at the same path, on your branch: from your local branch, ' +
  "else from the remote's copy of it, else cut afresh from the default branch. Look at `git log` and `git status`: uncommitted changes " +
  'are not there, and the tree has the setup a new one gets, nothing you installed since. Then go on.'

type Look =
  | { done: true }
  /** its lead host does not answer */
  | { done: false; away: true }
  /** an earlier try's send is proven by a turn begun since: what is left is to record it; `terminal` is the row's */
  | { done: false; turnAt: Date; terminal: string }
  | {
      done: false
      /** the terminal on the row */
      terminal: string
      delivery: Pick<Delivery, 'claimedAt' | 'sentAt' | 'text'>
      working: boolean
      /** the Issue is at work: its note goes into a running turn at once */
      atWork: boolean
      /** the Issue waits on a Decision: a note planned before it and delivered now (any other wait has nothing to take) */
      waiting: boolean
      /** the wait it waits in, when that wait gave its claim up and is no Decision: a dormant lead is not started in it */
      asleepIn: string | null
      /** it waits in a pause that cut its turn off */
      stopped: boolean
      dormant: Dormant | null
      /** what starting the session again needs, dormant or not: a lead moved to another account is started again while it runs */
      resume: Dormant
      /** when the lead's hooks say its turn ended with none begun since; null while a turn runs or none was seen */
      idleSince: Date | null
    }

/**
 * What a wake's range carries that the lead is not told: a silent or partial note, and what the lead's own session said
 * (`own`: its key and its Claude session), except a `session note`: a sweep run in the lead's shell (`ask-human`) sends
 * the lead its own request's answer that way. A wake itself has no filer, so a wait's end is always told.
 */
function unheard(record: HistoryRecord, own: readonly (string | null)[]): boolean {
  if (record.kind === 'noted' && (field(record, 'silent') || field(record, 'partial'))) return true
  if (field(record, 'toSession')) return false
  const session = (field(record, 'filer') as Filer | undefined)?.session
  return session !== undefined && own.includes(session)
}

/**
 * `note_lead`: the Issue's events from `from` to `version` typed into the lead's terminal, once. The effect's key is the
 * delivery's key, claimed before the typing, so a replay finds it: typed already is done, a turn begun since `sentAt` (the
 * last call that may have reached the lead) is delivered, and a claim with no `sentAt` or no turn since is typed again. A lead at work is typed to on the first try, into
 * its running turn too. A waiting or watching lead mid-turn is asked again until its turn ends (the outbox waits between
 * tries, `HOLD_MS` before the hold is over), and typed into its turn after that. Before the typing the lead takes its
 * repo's claim back (`claims.resume`), which is where a lead whose wait ended gets its place. A lead whose terminal is gone is the
 * lead gone, and the next attempt's brief carries the notes. The lead's guard is held from the first look to the last
 * record, so no other pass ends the lead or starts it in between.
 */
export const noteLead = (deps: LeadDeps, effect: NoteEffect): Promise<Result<void, PortError>> =>
  deps.guard.hold(leadKey(effect.issueId, effect.payload.attempt), () => noteHeldLead(deps, effect))

async function noteHeldLead(deps: LeadDeps, effect: NoteEffect): Promise<Result<void, PortError>> {
  const { issueId: issue, key: deliveryKey } = effect
  const { attempt, from, version } = effect.payload
  const name = leadKey(issue, attempt)

  let onLeadHost = false
  const looked = await deps.uow.run<Look, never>(async ({ work, leads }) => {
    const loaded = await loadIssue(work, issue)
    if (!loaded || loaded.issue.state === 'closed' || loaded.issue.attempt !== attempt) return ok({ done: true })
    const working = loaded.issue.state === 'working' || loaded.issue.state === 'watching'
    const waiting = loaded.issue.state === 'waiting' && loaded.issue.wait?.reason === 'decision'
    const { state, wait } = loaded.issue
    const asleepIn = state === 'waiting' && wait && !waiting && !holdsClaim(state, wait.reason) ? wait.reason : null
    const row = await leads.attempt(issue, attempt)
    // A lead that never started, or is gone, hears nothing: the next attempt's brief carries the notes.
    if (!row?.terminal || row.goneAt) return ok({ done: true })
    const existing = await leads.delivery(deliveryKey)
    if (existing?.typedAt) return ok({ done: true })
    if (hostDown(deps, row.host)) return ok({ done: false, away: true })
    onLeadHost = row.host !== null
    const view = deriveSession(await leads.hookFacts(name))
    const idleSince = view.state === 'idle' ? view.idleSince : null
    if (existing) {
      // Sent, never confirmed: a turn that began since proves the lead took it. A claim that sent nothing proves nothing:
      // that turn is another's (the owner typed).
      if (existing.sentAt && view.lastTurnAt && view.lastTurnAt > existing.sentAt) {
        return ok({ done: false, turnAt: view.lastTurnAt, terminal: row.terminal })
      }
      return ok({
        done: false,
        terminal: row.terminal,
        delivery: existing,
        working,
        atWork: state === 'working',
        waiting,
        asleepIn,
        stopped: state === 'waiting' && wait?.reason === 'paused' && wait.stops === true,
        dormant: dormantOf(row, loaded.issue, view.claudeSession),
        resume: resumeOf(row, loaded.issue, view.claudeSession),
        idleSince,
      })
    }
    const range = loaded.history.filter((record) => record.version >= from && record.version <= version)
    const news = range.filter((record) => !unheard(record, [name, view.claudeSession]))
    // Nothing in the range asks anything of the lead: no turn is spent on it.
    if (range.length > 0 && news.length === 0) return ok({ done: true })
    const text = noteText(issue, news)
    const claimedAt = deps.clock.now()
    await leads.claimDelivery({ key: deliveryKey, issueId: issue, attempt, kind: 'note', text, claimedAt })
    const dormant = dormantOf(row, loaded.issue, view.claudeSession)
    return ok({
      done: false,
      terminal: row.terminal,
      delivery: { claimedAt, sentAt: null, text },
      working,
      atWork: state === 'working',
      waiting,
      asleepIn,
      stopped: state === 'waiting' && wait?.reason === 'paused' && wait.stops === true,
      dormant,
      resume: resumeOf(row, loaded.issue, view.claudeSession),
      idleSince,
    })
  })
  if (!looked.ok) return looked
  if (looked.value.done) return ok(undefined)
  if ('away' in looked.value) {
    const held = portError('refused', 'its lead host does not answer; the lead hears the note when the link is back')
    return err({ ...held, retryAfterMs: WAKE_RETRY_MS })
  }
  if ('turnAt' in looked.value) return settleByTurn(deps, { issue, attempt, name, deliveryKey, ...looked.value })
  const { delivery, terminal, working, atWork, waiting, asleepIn, stopped, dormant, resume, idleSince } = looked.value

  const found = await deps.terminals.find(name)
  if (!found.ok) return found
  // A live terminal must run the agent: a shell the core put in place of a lost program is no lead, and a note is never typed into it.
  const live = found.value.find((terminal) => terminal.live && terminal.agent)
  // A live terminal with no agent in it (a host restart brought it back as a shell): the session starts again over it, below.
  const shellOnly = !live && found.value.some((terminal) => terminal.live)
  // A dormant lead has no process by design; the wake starts its session again, below.
  if (!live && !dormant && !shellOnly) {
    // The core's list may leave a slow host's terminals out. Only the follow pass calls such a lead lost: it asks for the
    // container and passes over the first look of a link.
    if (onLeadHost) {
      const held = portError('refused', 'no terminal of the lead is listed on its host; it hears the note when one is')
      return err({ ...held, retryAfterMs: WAKE_RETRY_MS })
    }
    return leadGone(deps, issue, attempt, 'its terminal was gone when a note arrived')
  }

  // A quiet window holds every note, whatever the Issue waits on: a typed note starts a turn.
  if (await deps.claims.quiet?.(issue)) {
    await deps.uow.run(async ({ leads }) => {
      await leads.unclaimDelivery(deliveryKey)
      return ok(undefined)
    })
    return err({ ...portError('refused', 'a quiet window holds the note until it ends'), retryAfterMs: WAKE_RETRY_MS })
  }

  // A note held back since before this wait (a woken lead the lead aim kept out, then paused again) starts nothing: the
  // lead would run with no place. It keeps its words and is delivered when the wait ends.
  if (asleepIn && dormant && !live) {
    const held = portError('refused', `the lead sleeps in a ${asleepIn} wait; it hears the note when the wait ends`)
    return err({ ...held, retryAfterMs: WAKE_RETRY_MS })
  }

  // A note he wrote before the stop waits it out: typed into the stopped lead it would start the turn the stop ended.
  // The claim goes back, so a waiting lead's hold counts from the pause's end.
  if (stopped) {
    await deps.uow.run(async ({ leads }) => {
      await leads.unclaimDelivery(deliveryKey)
      return ok(undefined)
    })
    const held = portError('refused', 'the lead is paused; it hears the note when the pause ends')
    return err({ ...held, retryAfterMs: WAKE_RETRY_MS })
  }

  // A wait that ended left the lead without a claim: it takes its repo's place back before it is told, and a full repo
  // refuses so the outbox tries again. A lead that is waiting again by now has nothing to take.
  // Nothing is typed on a refusal, so the delivery's claim goes back: a turn that begins meanwhile (the owner types into
  // a held lead) is then no proof of delivery, and the note is still told once the lead has its place. A waiting lead's
  // hold counts from the new claim.
  const takePlace = async () => {
    const taken = await deps.claims.resume({ issue, attempt })
    if (taken.ok || taken.error.kind !== 'refused') return taken
    // An unclaim that fails still answers the refusal, which carries when to ask again.
    await deps.uow.run(async ({ leads }) => {
      await leads.unclaimDelivery(deliveryKey)
      return ok(undefined)
    })
    return taken
  }
  if (working) {
    const resumed = await takePlace()
    if (!resumed.ok) return resumed
    // A closed Issue has nothing to tell: its finalize is the claim's end.
    if (resumed.value === 'closed') return ok(undefined)
  }

  // A resting lead is not woken on a spent account: it is given another one first, and moves below.
  if (resume.session && (dormant || shellOnly || idleSince !== null)) {
    const spent = await deps.seats.moveSpent({ issue, attempt })
    if (!spent.ok) return spent
  }

  // The account the attempt belongs to now. A lead whose account ran out is given another one (`seats.move`) and woken:
  // its session ends and starts again there, the same session, so the wake is the first message it reads.
  const seat = await deps.seats.seat({ issue, attempt })
  if (!seat.ok) return seat
  // An attempt with no assignment answers `default`: nothing to move to.
  // A session that cannot be started again (no id on file) is not ended for it: the note is typed to it where it runs.
  const movedTo =
    resume.account && resume.session && seat.value.account !== 'default' && seat.value.account !== resume.account
      ? seat.value.account
      : null
  const moves = Boolean(movedTo && (live || dormant))
  // A start that failed stored the account already: what moved it still has to be said to the session that starts now.
  const leftAccount = resume.movedFrom ?? (movedTo ? resume.account : null)
  const told =
    movedTo || (leftAccount && !live)
      ? await tellMoved(deps, leftAccount, movedTo ?? seat.value.account, delivery.text)
      : ok(delivery.text)
  if (!told.ok) return told
  const text = told.value
  // A note typed to a waiting Issue that starts the session again makes a lead at work in a wait that
  // gave its claim up: it takes the place before the start, and a full repo starts nothing, as for a wait that ended. A
  // lead that is live is typed to as it is: it was running already. The claim stands until the lead settles, sleeps or ends.
  if (waiting && (moves || !live)) {
    const taken = await takePlace()
    if (!taken.ok) return taken
    if (taken.value === 'closed') return ok(undefined)
  }
  if (movedTo && (live || dormant)) {
    if (!dormant) {
      // The account moves on the row when the start stores it (reviveAndTell), never before the end has held.
      const marked = await deps.uow.run(async ({ leads }) => {
        await leads.markDormant(issue, attempt, deps.clock.now())
        return ok(undefined)
      })
      if (!marked.ok) return marked
    }
    // Ending twice, or a session already ended, is the same as once.
    const ended = await deps.terminals.quiesce(name)
    if (!ended.ok) return ended
    return reviveAndTell(deps, {
      issue,
      attempt,
      name,
      deliveryKey,
      text,
      dormant: resume,
      account: movedTo,
    })
  }

  if (!live) {
    // A shell over a lead that was not dormant: the loss is on record (the follow may not have met the grace yet), the
    // account it belongs to now, and the restart told first.
    if (!dormant) {
      await deps.uow.run(async ({ leads }) => {
        await leads.markAgentLost(issue, attempt, deps.clock.now())
        return ok(undefined)
      })
    }
    return reviveAndTell(deps, {
      issue,
      attempt,
      name,
      deliveryKey,
      text: dormant ? text : `${HOST_RESTARTED}\n\n${text}`,
      words: text,
      dormant: dormant ?? resume,
      ...(!dormant && movedTo ? { account: movedTo } : {}),
    })
  }
  // The lead runs, so a dormant mark goes (its quiesce failed, or its wake answered an error), and a session that came up
  // in a new terminal before any turn is stored where it runs.
  if (dormant || live.address !== terminal) {
    await deps.uow.run(async ({ leads }) => {
      await recordLive(deps, leads, { issue, attempt, live, terminal })
      return ok(undefined)
    })
  }

  const now = deps.clock.now().getTime()
  const force = atWork || now - delivery.claimedAt.getTime() >= HOLD_MS
  // The hooks know the turn is over; the core's status can say otherwise for good (issue 1190), so after a longer wait the
  // screen decides: an empty input box takes the note whatever the status reads.
  const idle = idleSince !== null && now - idleSince.getTime() >= deps.idleScreenMs
  await deps.typePace?.()
  const sent = await markSent(deps, deliveryKey, deps.clock.now())
  if (!sent.ok) return sent
  const typed = await deps.terminals.type({ terminal: live.address, text: delivery.text, force, idle })
  // Only an 'uncertain' error may have typed. Anything else typed nothing: an earlier try's time stands again, and the
  // claim stays, so the hold counts from the first try. A failed write still answers what the terminal said.
  const nothingTyped = typed.ok ? typed.value === 'busy' : !typed.error.detail.startsWith('uncertain')
  if (nothingTyped) await markSent(deps, deliveryKey, delivery.sentAt)
  if (!typed.ok) return typed
  if (typed.value === 'busy') {
    const busy = portError('refused', 'the lead is mid-turn; the note is not typed in yet')
    // Ask again when the hold is over, not after the growing waits. A refusal of a forced note is a dialog or an unread
    // status, and those keep the growing waits.
    return err(force ? busy : { ...busy, retryAfterMs: HOLD_MS })
  }
  const at = deps.clock.now()
  const marked = await deps.uow.run(async ({ leads }) => {
    await leads.markTyped(deliveryKey, at, force)
    return ok(undefined)
  })
  return marked.ok ? ok(undefined) : marked
}

/**
 * The delivery a turn proved. A resumed session's first turn is that proof too, after a wake that answered an error: the
 * lead runs again, maybe in a terminal the row does not know yet (`recordLive`). Its account was stored before the start,
 * and the seat may have moved since.
 */
async function settleByTurn(
  deps: LeadDeps,
  input: { issue: IssueId; attempt: number; name: string; deliveryKey: string; turnAt: Date; terminal: string },
): Promise<Result<void, PortError>> {
  const { issue, attempt, deliveryKey } = input
  const found = await deps.terminals.find(input.name)
  if (!found.ok) return found
  const live = found.value.find((terminal) => terminal.live && terminal.agent)
  return deps.uow.run(async ({ leads }) => {
    await leads.markTyped(deliveryKey, input.turnAt, false)
    await recordLive(deps, leads, { issue, attempt, live, terminal: input.terminal })
    return ok(undefined)
  })
}

/**
 * The row of a lead found running: no dormant mark, and a session that runs in another terminal than the row's is stored
 * as the wake's success stores it. The row's own terminal still live moved nothing.
 */
async function recordLive(
  deps: LeadDeps,
  leads: LeadStore,
  input: { issue: IssueId; attempt: number; live: TerminalInfo | undefined; terminal: string },
): Promise<void> {
  const { issue, attempt, live } = input
  const restarted = live && live.address !== input.terminal ? live : null
  if (live) await leads.markAgentFound(issue, attempt, deps.clock.now())
  await leads.markRevived(
    issue,
    attempt,
    restarted ? { address: restarted.address, tab: restarted.tab, space: restarted.space } : undefined,
  )
}

/**
 * The text a lead moved to another account reads: the move is named first when the account it left is spent. Read from the
 * state, not from the move, so a retried start still says it; a wake of the steward's own move carries the sentence already.
 */
export async function tellMoved(
  deps: LeadDeps,
  from: string | null,
  to: string,
  text: string,
): Promise<Result<string, PortError>> {
  if (!from || text.includes(`continues on account ${to}`)) return ok(text)
  const spent = await deps.windows.spent(from)
  if (!spent.ok) return spent
  return ok(spent.value ? `${movedNote(from, to)}\n\n${text}` : text)
}

type AttemptRow = {
  branch: string
  dormantAt: Date | null
  worktreePath: string | null
  host: string | null
  repoPath: string | null
  account: string | null
  movedFrom: string | null
}

const resumeOf = (row: AttemptRow, issue: Issue, session: string | null): Dormant => ({
  session,
  branch: row.branch,
  worktree: row.worktreePath,
  host: row.host,
  repoPath: row.repoPath,
  account: row.account,
  movedFrom: row.movedFrom,
  issue,
})

const dormantOf = (row: AttemptRow, issue: Issue, session: string | null): Dormant | null =>
  row.dormantAt ? resumeOf(row, issue, session) : null

const markSent = (deps: LeadDeps, key: string, at: Date | null) =>
  deps.uow.run(async ({ leads }) => {
    await leads.markSent(key, at)
    return ok(undefined)
  })

/** The tree the session resumes in: the worktree, or the checkout on the lead host. */
async function treeOf(
  deps: LeadDeps,
  input: { issue: IssueId; attempt: number; repo: string; path: string; dormant: Pick<Dormant, 'branch' | 'host'> },
): Promise<Result<{ restored: boolean }, PortError>> {
  const { repo, path } = input
  const { branch, host } = input.dormant
  if (host === null) return deps.worktrees.restore({ repo, branch, path })
  const opened = await openCheckout(deps, {
    host,
    repo,
    branch,
    issue: issueNumber(input.issue),
    attempt: input.attempt,
  })
  return opened.ok ? ok({ restored: false }) : opened
}

/**
 * The wake of a dormant lead: its session starts again with the note as its first message, so there is nothing to type. A
 * start that fails is tried again by the outbox; the third failure, or one a retry cannot fix, is the lead gone. A lead
 * found running already heard nothing: that is no failed start, and the note is told on the next try. The caller holds the
 * lead's guard.
 */
export async function reviveAndTell(
  deps: LeadDeps,
  input: {
    issue: IssueId
    attempt: number
    name: string
    /** the note's delivery, marked typed with the start; none for a start that carries no note */
    deliveryKey?: string
    text: string
    /** what the delivery keeps of `text` when this start says more than the note does: a retry says that again */
    words?: string
    dormant: Dormant
    /** the account the session starts on when it is not the one it ran on: a lead moved off an account that ran out */
    account?: string
  },
): Promise<Result<void, PortError>> {
  const { issue, attempt, name, deliveryKey, text, dormant } = input
  const account = input.account ?? dormant.account
  if (!dormant.session || !dormant.worktree || !dormant.repoPath || !account) {
    return leadGone(deps, issue, attempt, 'the lead was dormant without a session to resume')
  }
  // The session resumes on the seat its attempt started on; an attempt recorded before seats were stored reads the table.
  const ranOn = dormant.issue.ranOn
  const seat = ranOn ? ok(ranOn) : await seatOf(deps, dormant.issue, NO_ORIGIN)
  if (!seat.ok) return seat
  await deps.typePace?.()
  const projectEnv = await deps.checks.env(dormant.repoPath)
  // Something removed the tree while the lead waited (a days-long wait outlasts every sweep of the host): make it again.
  const tree = await treeOf(deps, { issue, attempt, repo: dormant.repoPath, path: dormant.worktree, dormant })
  const prompt = tree.ok && tree.value.restored ? `${WORKTREE_RESTORED}\n\n${text}` : text
  // A start that answers an error can still bring the session up: the account it runs on is on the row before the call. A
  // retry sees no move, so the row keeps the account it left, and a moved lead's note keeps the sentence that says so.
  if (tree.ok && (deliveryKey || input.account)) {
    const sent = await deps.uow.run(async ({ leads }) => {
      if (input.account) {
        const from = dormant.movedFrom ?? dormant.account
        await leads.saveAccount(issue, attempt, input.account, from === input.account ? null : from)
      }
      if (deliveryKey) {
        await leads.markSent(deliveryKey, deps.clock.now(), input.account ? (input.words ?? text) : undefined)
      }
      return ok(undefined)
    })
    if (!sent.ok) return sent
  }
  const started = !tree.ok
    ? tree
    : await deps.terminals.revive({
        key: name,
        cwd: dormant.worktree,
        space: dormant.repoPath,
        ...(dormant.host === null ? {} : { host: dormant.host }),
        prompt,
        tier: seat.value.tier,
        effort: seat.value.effort,
        ...(seat.value.program ? { program: seat.value.program } : {}),
        account,
        ...(projectEnv.ok && Object.keys(projectEnv.value).length > 0 ? { env: projectEnv.value } : {}),
        tabName: tabName(dormant.issue.title),
        session: dormant.session,
        ...trialWindow(issue, seat.value.program),
      })
  if (!started.ok) {
    // A lead host that is away says nothing of the session: the start is tried again for as long as it lasts.
    if (dormant.host !== null && started.error.kind !== 'refused') return started
    const failed = await deps.uow.run(async ({ leads }) => ok(await leads.reviveFailed(issue, attempt)))
    const tries = failed.ok ? failed.value : 0
    if (started.error.kind === 'refused' || tries >= (deps.quiesce?.maxReviveTries ?? 3)) {
      return leadGone(deps, issue, attempt, `its dormant session could not be resumed: ${started.error.detail}`)
    }
    return started
  }
  if (started.value.wasRunning) {
    // The `sentAt` above was written for a start that never was: it goes, or a turn of that session would read as its proof.
    const unclaimed = await deps.uow.run(async ({ leads }) => {
      // The session that was running is still on the account it had.
      if (input.account && dormant.account) {
        await leads.saveAccount(issue, attempt, dormant.account, dormant.movedFrom)
      }
      if (deliveryKey) await leads.unclaimDelivery(deliveryKey)
      return ok(undefined)
    })
    if (!unclaimed.ok) return unclaimed
    return err(portError('refused', 'the lead was running already: nothing was started and nothing was told'))
  }
  const at = deps.clock.now()
  const marked = await deps.uow.run(async ({ leads }) => {
    if (deliveryKey) await leads.markTyped(deliveryKey, at, false)
    await leads.markAgentFound(issue, attempt, at)
    await leads.markRevived(issue, attempt, {
      address: started.value.address,
      tab: started.value.tab,
      space: started.value.space,
      ...(input.account ? { account: input.account } : {}),
    })
    return ok(undefined)
  })
  return marked.ok ? ok(undefined) : marked
}
