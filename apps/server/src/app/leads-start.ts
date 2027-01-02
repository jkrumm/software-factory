import {
  type Effort,
  isOpenTier,
  STRONG_ROLE,
  type Tier,
  VERB_CALLERS,
  VERB_DOCS,
  verbIndex,
} from '@software-factory/contract'
import { filedSource, releaseBumpOf } from '../domains/basalt/bumps.ts'
import { type BriefInput, buildBrief, fitNotes, MAX_BRIEF_SIGNALS } from '../domains/leads/brief.ts'
import {
  HANDOVER_TURN_GRACE_MS,
  claudeRowOf,
  filedRoleOf,
  type LightFacts,
  LEAD_ROLE,
  LIGHT_ROLE,
  lightRule,
  OPEN_LEAD_ROLE,
  OPEN_LIGHT_ROLE,
  OPEN_STRONG_ROLE,
  type Rung,
  startsOpen,
} from '../domains/leads/light.ts'
import { deriveSession } from '../domains/leads/session.ts'
import { leadBranch, leadKey, tabName } from '../domains/leads/names.ts'
import { senderOf, isDrainOrder, newsOf } from '../domains/leads/note.ts'
import { leaveDrained } from './host-drain.ts'
import {
  type BriefSignal,
  type BriefReport,
  DEFAULT_PROGRAM,
  type LeadAttempt,
  type SavedWork,
  type SeatOrigin,
} from '../domains/leads/ports.ts'
import type { EffectOf } from '../domains/work/effects.ts'
import type { Issue } from '../domains/work/issue.ts'
import type { AppliedRecord } from '../domains/work/machine.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { fixRefs } from '../domains/leads/fixed.ts'
import { currentSheet, sheetParts, sheetText } from '../kernel/sheet.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { START_STEPS, startCommandOf, type StartStep } from '../kernel/start-steps.ts'
import { measuresRow } from './measured.ts'
import { recordIn } from './issues.ts'
import { shippedCommits } from './leads-finalize.ts'
import { moveUpIfDue } from './move-up.ts'
import { repoNameOf } from '../domains/planning/sync.ts'
import { type LeadDeps, loadIssue, toPortError } from './leads.ts'
import { CONSOLE_REPO } from './quality-ship.ts'
import { hostPorts, openCheckout } from './lead-lines.ts'
import { LEAD_CONTAINER_PATHS, leadKey as layoutKey } from '../kernel/lead-layout.ts'

type StartEffect = EffectOf<'start_lead'> & { issueId: IssueId }

interface PreviousAttempt {
  attempt: number
  branch: string
  worktree: string | null
  why: string
  ended: string | null
}

type Look =
  | { stop: true }
  | {
      stop: false
      issue: Issue
      history: AppliedRecord[]
      row: LeadAttempt
      previous: PreviousAttempt | null
      signals: BriefSignal[]
      filedReport: BriefReport | null
      /** the Issue's plan row measures: the brief asks for the figures */
      measures: boolean
      reopened: { at: Date; reason: string | null } | null
      /** the earlier attempt's worktree and branch this one goes on in: a handed-over landing */
      carried: Carried | null
      /** the earlier attempts whose work this one may go on from, and how the last one ended; null: it starts afresh */
      goOn: GoOn | null
      origin: SeatOrigin
      movedFrom: {
        attempt: number
        why: string
        transcript: string | null
        /** a landing handover (`handed_over`) rather than a move-up: `over` to a light session, `back` to the builder */
        landing: 'over' | 'back' | null
        /** the row the move went to: `strong` on the lead row's step, absent on the light step */
        to: string | null
        /** the leaving lead's own handover (an out-of-depth block's reason) */
        handover: string | null
        /** the factory asked for one, and whether the lead answered after it was asked */
        asked: { answered: boolean } | null
      } | null
    }

interface Carried {
  branch: string
  path: string
  repoPath: string
  baseSha: string | null
}

interface GoOn {
  attempts: { attempt: number; branch: string; baseSha: string | null }[]
  /** the commits the attempts shipped: what a squash-merged branch is recognised by */
  shipped: string[]
  why: string
}

/** Why the attempt before this one ended, when its end leaves work to go on from: a move, a lost lead or a move-up. */
function endedFor(history: readonly AppliedRecord[], attempt: number): string | null {
  const record = history.findLast(
    (entry) =>
      (entry.kind === 'moved_host' || entry.kind === 'lead_gone' || entry.kind === 'moved_up') &&
      (entry.payload as { attempt?: number }).attempt === attempt - 1,
  )
  if (!record) return null
  const { why, detail } = record.payload as { why?: string; detail?: string }
  if (record.kind === 'moved_up') return `it was moved up: ${why}`
  if (record.kind === 'lead_gone') return `its lead was gone: ${detail}`
  return `it moved off its machine (${why}): ${detail}`
}

/** The newest earlier attempt that had a worktree: a handed-over landing goes on in it. */
async function carriedTree(
  leads: Pick<Parameters<Parameters<LeadDeps['uow']['run']>[0]>[0]['leads'], 'attempt'>,
  issue: IssueId,
  attempt: number,
): Promise<Carried | null> {
  for (let earlier = attempt - 1; earlier >= 1; earlier--) {
    const row = await leads.attempt(issue, earlier)
    if (row?.worktreePath && row.repoPath) {
      return { branch: row.branch, path: row.worktreePath, repoPath: row.repoPath, baseSha: row.baseSha }
    }
  }
  return null
}

/** A failure with the start's step before its detail. */
const stepError = (step: StartStep, error: PortError): PortError => portError(error.kind, `${step}: ${error.detail}`)

/** The version the attempt's admission was recorded at: what came before the attempt started is its brief's. */
function admittedCut(history: readonly AppliedRecord[], attempt: number): number {
  const admitted = history.filter((record) => record.kind === 'admitted')[attempt - 1]
  return admitted?.version ?? Number.POSITIVE_INFINITY
}

/** The newest reopening recorded before the attempt started, with the reason it gave; null when the Issue was never reopened. */
function reopenedBefore(history: readonly AppliedRecord[], attempt: number) {
  const cut = admittedCut(history, attempt)
  const record = history.findLast((entry) => entry.kind === 'reopened' && entry.version < cut)
  if (!record) return null
  const reason = (record.payload as { reason?: unknown }).reason
  return { at: record.at, reason: typeof reason === 'string' && reason.trim() !== '' ? reason : null }
}

/**
 * A drain ends an attempt that waits and keeps its question: what its lead had not been told reaches the next one as
 * notes. Attempts a drain ended one after the other heard no more than the first of them.
 */
function newsSinceDrain(history: readonly AppliedRecord[], attempt: number, cut: number) {
  let from: number | undefined
  for (let earlier = attempt - 1; earlier > 0; earlier--) {
    const left = history.findLast((record) => {
      const payload = record.payload as { attempt?: number; why?: string }
      return record.kind === 'moved_host' && payload.attempt === earlier && payload.why === 'drain'
    })
    if (!left) break
    from = (left.payload as { told?: number }).told ?? left.version
  }
  if (from === undefined) return []
  const after = from
  return history
    .filter((record) => record.version > after && record.version < cut)
    .flatMap((record) => newsOf([record]).map((text) => ({ at: record.at, text, sender: senderOf(record) })))
}

/**
 * The notes recorded before the attempt's admission: the new lead has no memory, so all of them, but those in `replaced`
 * (the facts notes an amended brief shows as one).
 */
function notesBefore(history: readonly AppliedRecord[], attempt: number, replaced: ReadonlySet<number> = new Set()) {
  const cut = admittedCut(history, attempt)
  const notes = history
    .filter(
      (record) =>
        record.kind === 'noted' && record.version < cut && !replaced.has(record.version) && !isDrainOrder(record),
    )
    .map((record) => ({
      at: record.at,
      text: String((record.payload as { text?: unknown }).text ?? ''),
      sender: senderOf(record),
    }))
    .concat(newsSinceDrain(history, attempt, cut))
  // Each kind has its own budget: a run of alert repeats must not push the owner's steer out of the brief.
  const binding = fitNotes(notes.filter((note) => note.sender !== 'data'))
  const others = fitNotes(notes.filter((note) => note.sender === 'data'))
  return { shown: [...binding.shown, ...others.shown], more: binding.more + others.more }
}

/** The notes recorded since `since`, for a session that starts over within an attempt: the brief has the older ones. */
export function notesSince(history: readonly AppliedRecord[], since: Date) {
  return fitNotes(
    history
      .filter((record) => record.kind === 'noted' && record.at > since && !isDrainOrder(record))
      .map((record) => ({
        at: record.at,
        text: String((record.payload as { text?: unknown }).text ?? ''),
        sender: senderOf(record),
      })),
  )
}

/**
 * What the light rule reads of an Issue's origin for this attempt: what it was filed with, then the notes recorded
 * before the attempt's admission (all of them while it is not admitted yet).
 */
export function seatOrigin(history: readonly AppliedRecord[], attempt: number, found: SeatOrigin): SeatOrigin {
  const notes = notesBefore(history, attempt, amendedBrief(history)?.replaced).shown
  return { ...found, text: [found.text, ...notes.map((note) => note.text)].join('\n') }
}

/** Whether the filed seat still holds: one that asked for the move-up is a start, not a verdict. */
export const holdsFiledSeat = <T extends Pick<Issue, 'seat' | 'movedUp'>>(
  issue: T,
): issue is T & { seat: NonNullable<Issue['seat']> } => !!issue.seat && !(issue.seat.moveUp && issue.movedUp > 0)

/** The facts the light rule judges an Issue by. */
export const lightFactsOf = (issue: Issue, origin: SeatOrigin, tripwire: boolean): LightFacts => ({
  kind: issue.kind,
  size: issue.size ?? null,
  gate: issue.checkpoint === 'gate',
  hygieneKey: origin.hygieneKey,
  unroutedMonitor: origin.unroutedMonitor,
  movedUp: issue.movedUp,
  title: issue.title,
  text: `${issue.title}\n${origin.text}`,
  amended: origin.amended,
  tripwire,
})

/**
 * What an amended Issue's brief shows instead of its facts notes: the latest facts, an amend recorded since the admission
 * included, since the lead has not started yet. `replaced` are the notes they hold. Null while nobody amended it.
 */
function amendedBrief(history: readonly AppliedRecord[]) {
  const current = currentSheet(history)
  if (!current.amended) return null
  return {
    shown: { at: current.amendedAt, ...sheetParts(current) },
    replaced: new Set(current.notes),
    text: sheetText(current.sheet),
  }
}

/**
 * `start_lead`: claim and look (one transaction), the worktree, then the terminal, then record the lead started (one
 * transaction), never a port inside one. The terminal is found by its key before it is made, so a replay after a crash
 * attaches to the lead that runs; a failure the retry cannot fix is the lead gone, any other is tried again, uncapped.
 * An attempt with a `host` has a checkout there instead of the worktree, and its line is opened before its terminal.
 */
export async function startLead(deps: LeadDeps, effect: StartEffect): Promise<Result<void, PortError>> {
  const { issueId: issue } = effect
  const { attempt } = effect.payload
  const own = leadBranch(issue, attempt)
  const name = leadKey(issue, attempt)

  const looked = await deps.uow.run<Look, PortError>(async ({ work, leads, planning, quality, capacity }) => {
    const loaded = await loadIssue(work, issue)
    // An Issue that closed meanwhile, or moved to a later attempt, has no use for this lead.
    if (!loaded || loaded.issue.state === 'closed' || loaded.issue.attempt !== attempt) return ok({ stop: true })
    const carried = loaded.issue.landing ? await carriedTree(leads, issue, attempt) : null
    const row = await leads.tried(issue, attempt, carried?.branch ?? own, deps.clock.now())
    // Admitted before its host was drained: the attempt leaves before anything is opened there.
    const drain =
      row.host !== null && row.startedAt === null
        ? (await capacity.drains()).find((found) => found.host === row.host)
        : undefined
    if (drain) {
      // not applied means the attempt is over already (a replay of this start): nothing is opened either way
      const left = await leaveDrained({ work, leads }, deps, { issue: loaded.issue, attempt, drain })
      return left.ok ? ok({ stop: true }) : left
    }
    const before = attempt > 1 ? await leads.finalization(issue, attempt - 1) : null
    const gone = loaded.history.findLast(
      (record) => record.kind === 'lead_gone' && (record.payload as { attempt?: number }).attempt === attempt - 1,
    )
    const previous =
      carried === null && before?.worktreeKept != null
        ? {
            attempt: attempt - 1,
            branch: (await leads.attempt(issue, attempt - 1))?.branch ?? leadBranch(issue, attempt - 1),
            worktree: before.worktreePath,
            why: before.worktreeKept,
            ended: gone ? String((gone.payload as { detail?: unknown }).detail ?? '') : null,
          }
        : null
    const ended = endedFor(loaded.history, attempt)
    let goOn: GoOn | null = null
    if (ended !== null) {
      const attempts: GoOn['attempts'] = []
      for (let earlier = 1; earlier < attempt; earlier++) {
        const found = await leads.attempt(issue, earlier)
        if (found) attempts.push({ attempt: earlier, branch: found.branch, baseSha: found.baseSha })
      }
      goOn = { attempts, shipped: await shippedCommits(quality, issue, attempt), why: ended }
    }
    const signals = await leads.signalsOf(issue, MAX_BRIEF_SIGNALS)
    const filedReport = await leads.filedReportOf(issue)
    const found = await leads.originOf(issue)
    // An Issue the owner or an agent filed carries its text as notes, not as a signal: the light rule reads both.
    const origin = seatOrigin(loaded.history, attempt, found)
    // A handed-over landing keeps its handover through a lost session, so it is the newest one, not the previous attempt's.
    const handed =
      loaded.issue.landing && !loaded.issue.landing.spent
        ? loaded.history.findLast((record) => record.kind === 'handed_over')
        : undefined
    const moved =
      handed ??
      loaded.history.findLast(
        (record) => record.kind === 'moved_up' && (record.payload as { attempt?: number }).attempt === attempt - 1,
      )
    const movedPayload = (moved?.payload ?? {}) as {
      attempt?: unknown
      why?: unknown
      to?: unknown
      handover?: unknown
      ask?: unknown
      back?: unknown
    }
    const movedAttempt = typeof movedPayload.attempt === 'number' ? movedPayload.attempt : attempt - 1
    const movedFacts = moved ? await leads.hookFacts(leadKey(issue, movedAttempt)) : []
    const movedView = deriveSession(movedFacts)
    // The note that asked the leaving lead for its handover; a turn that began after it was typed is the answer.
    const askedAt =
      moved && movedPayload.ask === 1 ? (await leads.delivery(key('note_lead', issue, moved.version)))?.typedAt : null
    const movedFrom = moved
      ? {
          attempt: movedAttempt,
          why: String(movedPayload.why ?? ''),
          transcript: movedView.transcriptPath,
          landing: handed ? (movedPayload.back === true ? ('back' as const) : ('over' as const)) : null,
          to: typeof movedPayload.to === 'string' ? movedPayload.to : null,
          handover: typeof movedPayload.handover === 'string' ? movedPayload.handover : null,
          asked:
            movedPayload.ask === 1
              ? {
                  answered: Boolean(
                    askedAt &&
                    movedView.lastTurnAt &&
                    movedView.lastTurnAt.getTime() > askedAt.getTime() - HANDOVER_TURN_GRACE_MS,
                  ),
                }
              : null,
        }
      : null
    return ok({
      stop: false,
      issue: loaded.issue,
      history: loaded.history,
      row,
      previous,
      signals,
      filedReport,
      measures: await measuresRow(planning, issue),
      origin,
      movedFrom,
      carried,
      goOn,
      reopened: reopenedBefore(loaded.history, attempt),
    })
  })
  if (!looked.ok) return looked
  if (looked.value.stop) return ok(undefined)
  const {
    issue: current,
    history,
    row,
    previous,
    signals,
    filedReport,
    measures,
    origin,
    movedFrom,
    carried,
    goOn,
    reopened,
  } = looked.value
  const branch = row.branch

  // A refusal retrying cannot fix is the lead gone. Any other failure goes back to the outbox for as long as it lasts: the
  // host's fault is not the lead's, so the attempt keeps its number and its place and starts when the host works again.
  // `step` names it for self-watch where the failure's detail does not name its command.
  const fail = (error: PortError, step?: StartStep): Promise<Result<void, PortError>> | Result<void, PortError> =>
    error.kind === 'refused' ? leadGone(deps, issue, attempt, error.detail) : err(step ? stepError(step, error) : error)

  if (row.startedAt === null || row.terminal === null) {
    let worktree = row.worktreePath
    let repoPath = row.repoPath
    let account = row.account
    // Read for the brief too, so a start tried again says the same as its first.
    let saved: SavedWork | null = null
    if (goOn) {
      const located = await deps.repos.locate(current.repo)
      if (!located.ok) return fail(located.error, START_STEPS.repo)
      const found = await deps.worktrees.savedWork({
        repo: located.value,
        issue: issueNumber(issue),
        attempts: goOn.attempts,
        shipped: goOn.shipped,
      })
      if (!found.ok) return fail(found.error, START_STEPS.worktree)
      saved = found.value
    }
    if (worktree === null || repoPath === null || account === null) {
      const located = await deps.repos.locate(current.repo)
      if (!located.ok) return fail(located.error, START_STEPS.repo)
      const seat = await deps.seats.seat({ issue, attempt })
      if (!seat.ok) return fail(seat.error, START_STEPS.account)
      const made =
        row.host !== null
          ? await openCheckout(deps, {
              host: row.host,
              repo: located.value,
              issue: issueNumber(issue),
              attempt,
              branch,
              ...(carried?.baseSha ? { start: carried.baseSha } : saved ? { start: saved.tip } : {}),
              ...(saved?.save ? { save: saved.save } : {}),
            })
          : carried
            ? await goOnIn(deps, carried, saved?.save ?? null)
            : await deps.worktrees.create({ repo: located.value, branch, ...(saved ? { from: saved } : {}) })
      if (!made.ok) return fail(made.error, startCommandOf(made.error.detail) ? undefined : START_STEPS.worktree)
      worktree = made.value.path
      repoPath = located.value
      account = seat.value.account
      const written = await deps.uow.run(async ({ leads }) => {
        await leads.saveWorktree(issue, attempt, {
          account: seat.value.account,
          repoPath: located.value,
          worktreePath: made.value.path,
          baseSha: (!carried && saved?.cut) || made.value.sha,
        })
        return ok(undefined)
      })
      if (!written.ok) return err(stepError(START_STEPS.record, written.error))
    }
    const role = await seatFor(deps, current, origin, { repo: repoPath, attempt, onHost: row.host !== null })
    if (!role.ok) return fail(role.error, START_STEPS.roles)
    const brought = movedFrom && (await movedUpOf(deps, issue, movedFrom))
    const movedUp = movedFrom?.landing ? null : brought
    const landing = movedFrom?.landing && brought ? { ...brought, back: movedFrom.landing === 'back' } : null

    const otherProgram = role.value.program && role.value.program !== DEFAULT_PROGRAM ? role.value.program : null
    const amended = amendedBrief(history)
    const notes = notesBefore(history, attempt, amended?.replaced)
    // A project's check tiers change what the brief tells the lead to run; a read that fails is the brief of today.
    const tiers = await deps.checks.of(repoPath)
    // The project's `env` reaches the session; a read that fails starts the lead without it, as before the key existed.
    const projectEnv = await deps.checks.env(repoPath)
    // A lead on a lead host works in its container's checkout; what its files say is read off the mini's.
    const works = row.host === null ? worktree : LEAD_CONTAINER_PATHS.work(layoutKey(issueNumber(issue), attempt))
    const files = row.host === null ? worktree : repoPath
    const mergeGuard = await deps.mergeGuard.has(files)
    const basaltSkill = await deps.basaltUi.skill(files)
    // a read that fails is the brief of today: it says nothing of merging
    const policy = await deps.checks.merge(repoPath)
    // a read that fails leaves the deploy to the lead: the ship then says the change waits for its release
    const cadence = await deps.checks.cadence?.(repoPath)
    // a read that fails is the brief of today: it says nothing of how the project tests and releases
    const shipping = await deps.checks.shipping?.(repoPath)
    // What the finding names as its fix, asked only of a first start: a later attempt has the earlier lead's look, and a
    // reopened Issue's older evidence is what it was reopened against.
    const fixed =
      attempt === 1 && !reopened && !carried
        ? await deps.fixedBefore?.look(
            repoPath,
            fixRefs([
              ...signals.flatMap((signal) => [signal.title, signal.text, signal.link ?? '']),
              ...notes.shown.map((note) => note.text),
              amended?.text ?? '',
            ]),
          )
        : undefined
    // unknown counts as a work repo: the sentence costs a lead of another repo nothing it needs
    const work = await deps.checks.work(repoPath)
    // unknown counts as public
    const publicRepo = deps.repoPrivate !== undefined && (await deps.repoPrivate(repoPath)) !== true
    const prompt = buildBrief({
      ...(fixed ? { fixed } : {}),
      ...(publicRepo ? { publicRepo } : {}),
      ...(!work.ok || work.value ? { workRepo: true } : {}),
      issue: {
        id: issue,
        number: issueNumber(issue),
        repo: current.repo,
        title: current.title,
        kind: current.kind,
        origin: current.origin,
        ...(current.checkpoint ? { checkpoint: current.checkpoint } : {}),
      },
      attempt,
      host: row.host,
      worktree: { path: works, branch },
      consoleUrl: repoNameOf(current.repo) === CONSOLE_REPO ? deps.consoleUrl : null,
      verbs: verbIndex({ caller: 'agent', docs: VERB_DOCS, callers: VERB_CALLERS }).join('\n'),
      amended: amended?.shown ?? null,
      reopened,
      notes: notes.shown,
      notesMore: notes.more,
      checks: tiers.ok ? tiers.value : null,
      mergeGuard,
      basaltSkill,
      bump: releaseBumpOf(current.title, filedSource(history[0]?.payload)),
      merge: policy.ok ? policy.value : null,
      cadence: cadence?.ok ? cadence.value : null,
      shipping: shipping?.ok ? shipping.value : null,
      // the factory's own repo keeps docs/shipping.md in its checkout
      shippingPage: repoNameOf(current.repo) === CONSOLE_REPO,
      signals,
      filedReport,
      measures,
      ...(previous ? { previous } : {}),
      ...(goOn && saved
        ? {
            goneOn: {
              attempt: saved.attempt,
              branch: saved.branch,
              why: goOn.why,
              save: saved.save === null ? null : ('applied' as const),
              saveRef: `refs/factory/saves/${issueNumber(issue)}-${saved.attempt}`,
            },
          }
        : {}),
      light: role.value.rule,
      moveUp: role.value.moveUp === true,
      // a lead-row seat filed with the move-up: its handover goes to the strong row
      handoverTo: role.value.moveUp === true && (role.value.role === LEAD_ROLE || role.value.role === OPEN_LEAD_ROLE),
      program: otherProgram
        ? (deps.programBrief?.(otherProgram, { issue: issueNumber(issue), worktree: works }) ?? null)
        : null,
      movedUp,
      landing,
    })
    if (row.host !== null) {
      const ports = hostPorts(deps)
      const opened = ports.ok
        ? await ports.value.lines.open({ issueId: issue, attempt, host: row.host, repo: current.repo, branch })
        : ports
      if (!opened.ok) return err(stepError(START_STEPS.terminal, opened.error))
    }
    const started = await deps.terminals.start({
      key: name,
      cwd: worktree,
      space: repoPath,
      ...(row.host === null ? {} : { host: row.host }),
      prompt,
      tier: role.value.tier,
      effort: role.value.effort,
      ...(role.value.program ? { program: role.value.program } : {}),
      account,
      ...(projectEnv.ok && Object.keys(projectEnv.value).length > 0 ? { env: projectEnv.value } : {}),
      tabName: tabName(current.title),
      ...leadWindow(role.value.program),
    })
    if (!started.ok) return fail(started.error, START_STEPS.terminal)

    const at = deps.clock.now()
    const recorded = await deps.uow.run(async ({ work, leads }) => {
      await leads.saveStarted(issue, attempt, {
        terminal: started.value.address,
        tab: started.value.tab,
        space: started.value.space,
        at,
        seat: {
          tier: role.value.tier,
          effort: role.value.effort,
          ...(role.value.program && role.value.program !== DEFAULT_PROGRAM ? { program: role.value.program } : {}),
        },
      })
      // The brief is the program's argument: delivered with the start, never typed a second time.
      const brief = key('brief', issue, attempt)
      if (
        await leads.claimDelivery({ key: brief, issueId: issue, attempt, kind: 'brief', text: prompt, claimedAt: at })
      ) {
        await leads.markTyped(brief, at, false)
      }
      const first = await recordStarted(work, deps, issue, attempt, started.value.address, role.value)
      return first.ok ? recordSeatNote(work, deps, issue, attempt, role.value.note) : first
    })
    return recorded.ok ? ok(undefined) : err(stepError(START_STEPS.record, toPortError(recorded.error)))
  }

  // Attached: the terminal runs already. The fact is recorded again if a crash came between the two transactions, with
  // the seat decided again (the rule reads stored facts); a table that cannot be read leaves the filed seat, or none.
  const decided = await seatFor(deps, current, origin, {
    repo: row.repoPath ?? current.repo,
    attempt,
    onHost: row.host !== null,
  })
  const seat = decided.ok ? decided.value : current.seat
  const recorded = await deps.uow.run(async ({ work }) => {
    const first = await recordStarted(work, deps, issue, attempt, row.terminal ?? name, seat)
    return first.ok ? recordSeatNote(work, deps, issue, attempt, decided.ok ? decided.value.note : undefined) : first
  })
  return recorded.ok ? ok(undefined) : err(stepError(START_STEPS.record, toPortError(recorded.error)))
}

/** NL112: 13.5 % fewer tokens per Issue than at the owner's 400,000, with no red share clearly higher. */
const LEAD_COMPACT_WINDOW = 200_000

/** The compaction limit a Claude Code lead of `issue` starts and resumes with, as the start call takes it. */
export const leadWindow = (program: string | undefined): { compactWindow?: number } =>
  (program ?? DEFAULT_PROGRAM) === DEFAULT_PROGRAM ? { compactWindow: LEAD_COMPACT_WINDOW } : {}

/** An Issue no loop or monitor filed, or one whose origin is not at hand: the light rule reads its kind and size alone. */
export const NO_ORIGIN: SeatOrigin = { hygieneKey: null, unroutedMonitor: false, text: '', amended: '' }

/** A lead seat: its tier and effort, the role row it came from, and the light rule that chose it. */
export interface LeadSeat {
  tier: Tier
  effort: Effort
  role?: string | undefined
  /** the profile id of the program that runs the lead; absent: `DEFAULT_PROGRAM` */
  program?: string | undefined
  /** the light seat's rule (`domains/leads/light.ts`); null on any other seat */
  rule: string | null
  /** a filed seat that asked to be moved up when its lead struggles */
  moveUp?: true | undefined
  /** the light session of a handed-over landing */
  landing?: true | undefined
}

/** Where the lead starts: its project's repo and the attempt, which the open seat's cap does not count against itself. */
export interface SeatPlace {
  repo: string
  attempt: number
  /** the lead runs on a lead host, in a container */
  onHost?: boolean
}

/**
 * Whether an Issue of a rung starts on the open seat: its project is no work project, the open seat of that rung is not
 * shown worse than the Claude row, fewer than `OPEN_MAX_LEADS` OpenCode leads run, the metered credit lasts and (under
 * `FACTORY_OPEN_WHEN=claude-short`) every Claude account is closed on its weekly window (`startsOpen`). A reading that fails
 * is a no: the Issue starts on the Claude row and nothing waits.
 */
async function opensSeat(
  deps: LeadDeps,
  issue: Issue,
  place: SeatPlace,
  program: string,
  rung: Rung,
): Promise<boolean> {
  const open = deps.openSeat
  if (!open) return false
  const work = await deps.checks.work(place.repo).catch(() => null)
  if (!work?.ok || work.value) return false
  const running = await deps.uow
    .run(async ({ leads }) => ok(await leads.runningOn(program, { issue: issue.id, attempt: place.attempt })))
    .catch(() => null)
  if (!running?.ok) return false
  const spendUsd = await open.spend(deps.clock.now()).catch(() => null)
  if (spendUsd === null) return false
  const gateWorse = !(await open.gate(rung).catch(() => false))
  const when = open.when ?? 'always'
  const claudeShort =
    when === 'claude-short' ? await (open.claudeShort?.() ?? Promise.resolve(false)).catch(() => false) : false
  return startsOpen({ work: false, gateWorse, when, claudeShort, running: running.value, spendUsd })
}

/**
 * The open row of a rung when the open seat takes it now, else null (the Claude row stays). A lead already moved up never
 * starts open: the move-up names a Claude row, and a table without the row has none to start on.
 */
async function openRow(
  deps: LeadDeps,
  issue: Issue,
  place: SeatPlace | undefined,
  input: { role: string; rung: Rung },
): Promise<Result<{ tier: Tier; effort: Effort; program?: string } | null, PortError>> {
  // the open seat's program has no container, so a lead on a lead host starts on the rung's Claude row
  if (!place || place.onHost || !deps.openSeat || issue.movedUp > 0) return ok(null)
  const row = await deps.roles.role(input.role)
  if (!row.ok) return row.error.kind === 'refused' ? ok(null) : row
  if (!row.value.program || !(await opensSeat(deps, issue, place, row.value.program, input.rung))) return ok(null)
  return ok(row.value)
}

/**
 * The seat the lead starts on: the Issue's seat as filed always wins; with none, the table's `light` row when the light
 * rule names the Issue (and the table has the row), else its `lead` row. With a `place` an Issue of an open project starts
 * on the open row of its rung instead while the credit lasts (`open-light`, `open-lead`; a filed `strong` seat on
 * `open-strong`); the light seat keeps the rule's name, and the open lead row asks for the move-up, so a struggling lead moves
 * up to the next Claude row once.
 */
export async function seatOf(
  deps: LeadDeps,
  issue: Issue,
  origin: SeatOrigin,
  place?: SeatPlace,
): Promise<Result<LeadSeat, PortError>> {
  // A handed-over landing runs on the light row; handed back, or with no light row, on the seat that built the change.
  if (issue.landing && !issue.landing.spent) {
    const { from, back } = issue.landing
    if (!back) {
      const light = await deps.roles.role(LIGHT_ROLE)
      if (light.ok) return ok({ ...light.value, role: LIGHT_ROLE, rule: null, landing: true as const })
      if (light.error.kind !== 'refused') return light
    }
    return ok({
      tier: from.tier,
      effort: from.effort,
      role: from.role,
      ...(from.program ? { program: from.program } : {}),
      rule: null,
      ...(from.moveUp ? { moveUp: true as const } : {}),
    })
  }
  // A move-up that named its row (the lead row's step: `strong`): the next lead starts there; a table without the row is the
  // lead row as before.
  if (issue.movedTo) {
    const row = await deps.roles.role(issue.movedTo)
    if (row.ok) return ok({ ...row.value, role: issue.movedTo, rule: null })
    if (row.error.kind !== 'refused') return row
  }
  // Once a seat that asked for the move-up was moved up, the next lead takes the lead row.
  if (holdsFiledSeat(issue)) {
    const filedRole = filedRoleOf(issue.seat) ?? undefined
    // a seat of the legacy `open` row reads as `open-light`, tier and all
    const filedTier: Tier =
      filedRole === OPEN_LIGHT_ROLE && issue.seat.role !== OPEN_LIGHT_ROLE ? 'open-light' : issue.seat.tier
    // The filed seat names no program: only the row it was resolved from does. A row the table lost or no longer has a
    // profile for starts on the default program; a table that cannot be read is tried again.
    const row = filedRole ? await deps.roles.role(filedRole) : null
    if (row && !row.ok && row.error.kind !== 'refused') return row
    const program = row?.ok ? row.value.program : undefined
    // An open tier is no Claude Code word: a seat of it whose row is gone is refused, never started on the default program.
    if (isOpenTier(filedTier) && !program) {
      return err(
        portError(
          'refused',
          filedRole
            ? `the seat's tier is ${filedTier} but role "${filedRole}" no longer names a program`
            : `the seat's tier is ${filedTier} and no role row names its program`,
        ),
      )
    }
    // A tier is the vocabulary of its program: a seat filed on one row and met by a row that now names a program on another
    // tier is refused, never handed a tier word the program does not know.
    if (row?.ok && program && row.value.tier !== filedTier) {
      return err(
        portError(
          'refused',
          `role "${filedRole}" names program "${program}" on tier ${row.value.tier} now, and the seat was filed on tier ${filedTier}`,
        ),
      )
    }
    // A filed `strong` seat names a rung, not a program: the open seat takes it when it may (nothing starts on the strong row
    // unfiled). Every other filed seat is the filer's and stays where it was filed.
    if (filedRole === STRONG_ROLE && !issue.seat.moveUp) {
      const open = await openRow(deps, issue, place, { role: OPEN_STRONG_ROLE, rung: 'strong' })
      if (!open.ok) return open
      if (open.value) return ok({ ...open.value, role: OPEN_STRONG_ROLE, rule: null })
    }
    return ok({
      tier: filedTier,
      effort: issue.seat.effort,
      role: filedRole,
      ...(program ? { program } : {}),
      rule: null,
      ...(issue.seat.moveUp ? { moveUp: true as const } : {}),
    })
  }
  const rule = lightRule(lightFactsOf(issue, origin, await (deps.lightGate?.().catch(() => false) ?? false)))
  if (rule) {
    const open = await openRow(deps, issue, place, { role: OPEN_LIGHT_ROLE, rung: 'light' })
    if (!open.ok) return open
    if (open.value) return ok({ ...open.value, role: OPEN_LIGHT_ROLE, rule })
    const light = await deps.roles.role(LIGHT_ROLE)
    if (light.ok) return ok({ ...light.value, role: LIGHT_ROLE, rule })
    if (light.error.kind !== 'refused') return light
  }
  // The lead rung: the open lead row asks for the move-up as the Claude lead row does when filed with it, so a struggling
  // lead is handed to the strong row.
  const openLead = await openRow(deps, issue, place, { role: OPEN_LEAD_ROLE, rung: 'lead' })
  if (!openLead.ok) return openLead
  if (openLead.value) return ok({ ...openLead.value, role: OPEN_LEAD_ROLE, rule: null, moveUp: true })
  const lead = await deps.roles.lead()
  return lead.ok ? ok({ ...lead.value, role: LEAD_ROLE, rule: null }) : lead
}

/**
 * The seat the lead starts on: `seatOf`, except that a lead on a lead host never starts on another program than Claude
 * Code (no other has a container), and a work project's Issue
 * (the open seat sends its text through the gateway to an open model: the work repos' text stays on the subscriptions). It starts on
 * the lead row instead, and `note` says why, for the Issue's notes. A repo no project names counts as a work project.
 */
async function seatFor(
  deps: LeadDeps,
  issue: Issue,
  origin: SeatOrigin,
  place: SeatPlace,
): Promise<Result<LeadSeat & { note?: string }, PortError>> {
  const seat = await seatOf(deps, issue, origin, place)
  if (!seat.ok || !seat.value.program || seat.value.program === DEFAULT_PROGRAM) return seat
  if (place.onHost) {
    const role = claudeRowOf(seat.value.role ?? LEAD_ROLE)
    const row = await deps.roles.role(role)
    const claude = row.ok || row.error.kind !== 'refused' ? row : await deps.roles.lead()
    if (!claude.ok) return claude
    return ok({
      ...claude.value,
      role: row.ok ? role : LEAD_ROLE,
      rule: seat.value.rule,
      note: `Seat: this Issue was seated on role "${seat.value.role ?? 'unknown'}" (program ${seat.value.program}), which does not run on a lead host: the lead runs on the ${row.ok ? role : LEAD_ROLE} row.`,
    })
  }
  const work = await deps.checks.work(place.repo)
  if (!work.ok) return work
  if (!work.value) return seat
  const lead = await deps.roles.lead()
  if (!lead.ok) return lead
  return ok({
    ...lead.value,
    role: LEAD_ROLE,
    rule: null,
    note: `Seat: this Issue was seated on role "${seat.value.role ?? 'unknown'}" (program ${seat.value.program}), but its repo is a work project and its text does not go to that program: the lead runs on the lead row.`,
  })
}

/** The note that says why the lead is not on the seat the Issue was filed with; the same key twice is one note. */
async function recordSeatNote(
  work: Parameters<Parameters<LeadDeps['uow']['run']>[0]>[0]['work'],
  deps: LeadDeps,
  issue: IssueId,
  attempt: number,
  text: string | undefined,
) {
  if (!text) return ok(undefined)
  const result = await recordIn(work, deps, {
    issueId: issue,
    key: key('noted', 'seat', issue, attempt),
    event: { kind: 'noted', payload: { text }, actor: 'factory' },
  })
  return result.ok ? ok(undefined) : result
}

/** The carried worktree, made again at its path when something removed it meanwhile (a landed branch reads as done). */
async function goOnIn(
  deps: LeadDeps,
  carried: Carried,
  save: string | null,
): Promise<Result<{ path: string; sha: string }, PortError>> {
  const restored = await deps.worktrees.restore({ repo: carried.repoPath, branch: carried.branch, path: carried.path })
  if (!restored.ok) return restored
  if (save !== null) {
    const applied = await deps.worktrees.applySave({ path: carried.path, save })
    if (!applied.ok) return applied
  }
  return ok({ path: carried.path, sha: carried.baseSha ?? '' })
}

/**
 * What the next lead's brief carries of the lead that was moved up: the light step has its last words as ever; the lead
 * row's step has its handover, which is an out-of-depth block's reason, or what the lead wrote when asked (its last words
 * when it did not answer).
 */
async function movedUpOf(
  deps: LeadDeps,
  issue: IssueId,
  from: NonNullable<Extract<Look, { stop: false }>['movedFrom']>,
): Promise<NonNullable<BriefInput['movedUp']>> {
  const step = from.to || from.landing ? ('lead' as const) : ('light' as const)
  const base = { attempt: from.attempt, why: from.why, step }
  if (from.handover) return { ...base, lastWords: null, handover: { kind: 'reason', text: from.handover } }
  const lastWords = await lastWordsOf(deps, {
    issue,
    attempt: from.attempt,
    transcript: from.transcript,
    chars: step === 'lead' ? HANDOVER_CHARS : LAST_WORDS_CHARS,
  })
  if (!from.asked) return { ...base, lastWords }
  return {
    ...base,
    lastWords: null,
    handover: { kind: from.asked.answered ? 'answer' : 'none', text: lastWords },
  }
}

/** The last words of a moved-up lead, for its successor's brief; nothing when they cannot be read. */
async function lastWordsOf(
  deps: LeadDeps,
  of: { issue: IssueId; attempt: number; transcript: string | null; chars?: number },
): Promise<string | null> {
  if (!of.transcript || !deps.apiErrors) return null
  // The attempt is finished by now: its transcript may only be left in the archive.
  const path = await deps.transcripts.resolve({ issue: of.issue, attempt: of.attempt, path: of.transcript })
  const words = await deps.apiErrors.tails.lastWords(path, of.chars ?? LAST_WORDS_CHARS)
  return words.ok ? words.value : null
}

/** How much of a moved-up lead's last words its successor reads. */
const LAST_WORDS_CHARS = 3_000
/** How much of a leaving lead's handover its successor reads: a page of what the Issue needs and what was tried. */
const HANDOVER_CHARS = 8_000

async function recordStarted(
  work: Parameters<Parameters<LeadDeps['uow']['run']>[0]>[0]['work'],
  deps: LeadDeps,
  issue: IssueId,
  attempt: number,
  terminal: string,
  seat:
    | {
        tier: Tier
        effort: Effort
        role?: string | undefined
        program?: string | undefined
        rule?: string | null | undefined
        moveUp?: true | undefined
        landing?: true | undefined
      }
    | undefined,
) {
  const result = await recordIn(work, deps, {
    issueId: issue,
    key: key('lead_started', issue, attempt),
    event: {
      kind: 'lead_started',
      payload: {
        attempt,
        terminal,
        ...(seat ? { seat: seatPayload(seat) } : {}),
      },
      actor: 'factory',
    },
  })
  if (!result.ok) return result
  // A lead that stalled before this start was recorded had no seat to read, so its stall could not move it up: it can now.
  if (result.value.result === 'applied' && result.value.issue.state === 'waiting') {
    const moved = await moveUpIfDue({ work }, deps, { issueId: issue })
    if (!moved.ok) return moved
  }
  return ok(undefined)
}

/** Records the attempt's lead gone: the machine restarts it up to its limit, then stalls. */
export async function leadGone(
  deps: LeadDeps,
  issue: IssueId,
  attempt: number,
  detail: string,
  /** a second look at a loss the Issue ignored (it was waiting): the first event's key is spent */
  again?: number,
): Promise<Result<void, PortError>> {
  const at = deps.clock.now()
  const recorded = await deps.uow.run(async ({ work, leads }) => {
    await leads.markGone(issue, attempt, at)
    // A loss still open ends here: the next attempt is the answer to it, and the health line has nothing to name.
    await leads.markAgentFound(issue, attempt, at)
    const result = await recordIn(work, deps, {
      issueId: issue,
      key: again === undefined ? key('lead_gone', issue, attempt) : key('lead_gone', issue, attempt, 'again', again),
      event: { kind: 'lead_gone', payload: { attempt, detail: detail.slice(0, 2_000) || 'unknown' }, actor: 'factory' },
    })
    return result.ok ? ok(undefined) : result
  })
  return recorded.ok ? ok(undefined) : err(toPortError(recorded.error))
}

/** The seat as `lead_started` stores it: the role row, the program unless it is Claude Code, and the light rule only when the rule chose the seat. */
const seatPayload = (seat: {
  tier: Tier
  effort: Effort
  role?: string | undefined
  program?: string | undefined
  rule?: string | null | undefined
  moveUp?: true | undefined
  landing?: true | undefined
}) => ({
  tier: seat.tier,
  effort: seat.effort,
  ...(seat.role ? { role: seat.role } : {}),
  ...(seat.program && seat.program !== DEFAULT_PROGRAM ? { program: seat.program } : {}),
  ...(seat.rule ? { rule: seat.rule } : {}),
  ...(seat.moveUp ? { moveUp: true as const } : {}),
  ...(seat.landing ? { landing: true as const } : {}),
})
