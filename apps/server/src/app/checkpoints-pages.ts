import { fillArtifactTexts } from './artifact-search.ts'
import { documentPlansPass } from './document-plans.ts'
import { placesPass } from './checkpoints-places.ts'
import { awayStateAt } from '../domains/capacity/away.ts'
import { isQuiet, PAGE_LEASE_MS, pageBackoffMs } from '../domains/checkpoints/page.ts'
import type { Page } from '../domains/checkpoints/page.ts'
import type { Notifier } from '../domains/checkpoints/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { reconcileAway } from './away.ts'
import { type AwayLetterSources, planAwayLetter } from './away-letter.ts'
import type { PlanningDeps } from './planning-deps.ts'
import { type CheckpointDeps, type CheckpointError } from './checkpoints.ts'
import { fileDecisionChanges } from './checkpoints-change.ts'
import { awayEndedAt, awayRecord, runSignedErrands } from './checkpoints-away.ts'
import { standingForOpen } from './errand-pages.ts'
import { assignNeeds, screenErrands, type ErrandScreened } from './checkpoints-errands.ts'
import { routeSpecs, type SpecRouted } from './checkpoints-specs.ts'
import { restingIds } from './matters-later.ts'
import { recheckOpen, type Rechecked } from './checkpoints-recheck.ts'
import { recheckReviews, type ReviewLooked } from './checkpoints-reviews.ts'
import { type CheckpointLoopDeps, tryAnswerOpen, type DecisionOutcome } from './checkpoints-loop.ts'
import { type AskDeps, askPage } from './checkpoints-asks.ts'

export interface PageDeps extends CheckpointDeps {
  notifier: Notifier
  clock: Clock
  /** the stores the away reconcile writes through; absent, a pass leaves the queue's drains alone */
  away?: PlanningDeps
  /** what the away letter reads; absent, none is written (`app/away-letter.ts`) */
  letter?: AwayLetterSources
  /** the phone's side of the line (Iris): absent, every page goes by ntfy */
  asks?: AskDeps
}

/** Most pages one pass sends. */
const SEND_BATCH = 5

/** Most checkpoints one pass clears, out of at most this many that are no longer open. */
const CLEAR_BATCH = 20
const CLEAR_LOOKED = 500

/** The line that took a page. */
type Took = 'ntfy' | 'iris'

/** One page on its line: Iris's question where it takes one, else ntfy. */
async function sendOne(deps: PageDeps, page: Page & { plannedAt: Date }): Promise<Result<Took>> {
  if (deps.asks !== undefined) {
    const asked = await askPage({ ...deps, asks: deps.asks }, page)
    if (asked.outcome === 'placed') return ok('iris')
    if (asked.outcome === 'hold') return err(portError(asked.error.kind, `iris: ${asked.error.detail}`))
  }
  const sent = await deps.notifier.send(page)
  return sent.ok ? ok('ntfy') : sent
}

/**
 * Withdraws from the phone and the Mac what the ntfy line holds of checkpoints that are no longer open, wherever they were
 * answered. The calls run with no transaction open; a failed one is tried again next pass.
 */
async function clearSettledPages(deps: PageDeps): Promise<Result<PagesSent['failed'], CheckpointError | PortError>> {
  const due = await deps.uow.run(async (stores) => {
    const settled = await stores.checkpoints.pagesToClear(CLEAR_LOOKED)
    const held = await standingForOpen(stores, settled)
    return ok(settled.filter((checkpoint) => !held.has(checkpoint)).slice(0, CLEAR_BATCH))
  })
  if (!due.ok) return due
  const clears = await Promise.all(
    due.value.map(async (checkpoint) => ({ checkpoint, result: await deps.notifier.clear(checkpoint) })),
  )
  const failed: PagesSent['failed'] = []
  for (const { checkpoint, result } of clears) {
    if (!result.ok) {
      failed.push({ key: `clear:${checkpoint}`, error: `${result.error.kind}: ${result.error.detail}` })
      continue
    }
    const marked = await deps.uow.run(async ({ checkpoints }) =>
      ok(await checkpoints.markCleared(checkpoint, deps.clock.now())),
    )
    if (!marked.ok) return marked
  }
  return ok(failed)
}

export interface PagesSent {
  sent: string[]
  failed: { key: string; error: string }[]
}

/**
 * The owner's line: claim the due pages and commit, call the notifier with no transaction open (the calls of one pass side
 * by side, so a dead ntfy costs one timeout), record each result in a new transaction. A failed send waits 30 s, doubling to
 * 5 min, and is tried again for as long as the checkpoint is open (a line that was down or not yet configured still reaches
 * the owner). A sent page is never sent again; after a crash between a send and its record the
 * next boot gives the claim back and the page goes again (at-least-once). In the quiet hours (`isQuiet`) only an incident's pages go; the
 * rest, a retry among them, go at 07:00. While the owner's away record is active the same holds all day: the pages planned in
 * its window are held, and cancelled once it has ended, so no flood arrives on his return. A Decision's or a review's page goes
 * to Iris as a question first (`askPage`) when Iris is set: placed, no ntfy page goes; refused, or silent for two minutes, ntfy sends it. The one text that does go is the away
 * letter, planned here from 07:00 (`planAwayLetter`) and claimed, retried and recorded like any page; a letter that cannot be
 * built is reported under `failed`, never allowed to hold the pages. Last, at any hour, the ntfy pages of checkpoints that
 * are no longer open are cleared (`clearSettledPages`).
 */
export async function sendDuePages(
  deps: PageDeps,
  limit = SEND_BATCH,
): Promise<Result<PagesSent, CheckpointError | PortError>> {
  const now = deps.clock.now()
  const away = await awayRecord(deps)
  const awayState = away === null ? null : awayStateAt(away, now)
  const report: PagesSent = { sent: [], failed: [] }
  if (deps.letter && away !== null && awayState === 'active') {
    const planned = await planAwayLetter({ ...deps, letter: deps.letter }, away)
    if (!planned.ok) report.failed.push({ key: 'letter', error: `${planned.error.kind}: ${planned.error.detail}` })
  }
  const claimed = await deps.uow.run(async ({ checkpoints, errands, later }) => {
    if (away !== null && awayState === 'ended')
      await checkpoints.cancelPagesPlannedIn({ from: away.from, to: awayEndedAt(away), at: now })
    return ok(
      await checkpoints.claimPages({
        now,
        until: new Date(now.getTime() + PAGE_LEASE_MS),
        limit,
        incidentsOnly: isQuiet(now) || awayState === 'active',
        resting: [...(await restingIds({ errands, later }, now))],
      }),
    )
  })
  if (!claimed.ok) return claimed

  const sends = await Promise.all(claimed.value.map(async (page) => ({ page, result: await sendOne(deps, page) })))
  for (const { page, result } of sends) {
    const at = deps.clock.now()
    const recorded = await deps.uow.run(async ({ checkpoints }) => {
      if (result.ok) {
        await checkpoints.recordPage(page.key, { at, ok: true, ntfy: result.value === 'ntfy' })
        return ok(undefined)
      }
      await checkpoints.recordPage(page.key, {
        at,
        ok: false,
        error: result.error,
        retryAt: new Date(at.getTime() + pageBackoffMs(page.attempts)),
      })
      return ok(undefined)
    })
    if (!recorded.ok) return recorded
    if (result.ok) report.sent.push(page.key)
    else report.failed.push({ key: page.key, error: `${result.error.kind}: ${result.error.detail}` })
  }
  const unclear = await clearSettledPages(deps)
  if (!unclear.ok) return unclear
  report.failed.push(...unclear.value)
  return ok(report)
}

export interface PassReport {
  decisions: DecisionOutcome[]
  errands: ErrandScreened[]
  /** the Errands run by away: the owner's away record signed their command */
  signed: string[]
  specs: SpecRouted[]
  rechecks: Rechecked[]
  reviews: ReviewLooked[]
  pages: PagesSent
}

/** The away reconcile as a pass's first step; once per pass, a no-op with no record. */
async function reconcileAwayOf(deps: PageDeps): Promise<Result<null, PortError>> {
  if (!deps.away) return ok(null)
  const reconciled = await reconcileAway(deps.away)
  return reconciled.ok ? ok(null) : reconciled
}

type StepError = CheckpointError | PortError
type Looked = Omit<PassReport, 'pages'>

/** One error for what failed in a pass, null when nothing did: a single failure as it is, several named by their step. */
function failureOf(failures: readonly { step: string; error: StepError }[]): StepError | null {
  const [first, ...more] = failures
  if (!first) return null
  if (more.length === 0) return first.error
  return portError('refused', failures.map(({ step, error }) => `${step}: ${JSON.stringify(error)}`).join('; '))
}

/**
 * The steps of a pass without the send, the one list the loop's tick and `runCheckpointPass` share. A step that fails or
 * throws never stops the later ones; what failed is `failure`. The end of a signed command is never waited for.
 */
async function lookSteps(deps: CheckpointLoopDeps & PageDeps): Promise<{ looked: Looked; failure: StepError | null }> {
  const failures: { step: string; error: StepError }[] = []
  const step = async <T>(name: string, run: () => Promise<Result<T, StepError>>, none: T): Promise<T> => {
    try {
      const result = await run()
      if (result.ok) return result.value
      failures.push({ step: name, error: result.error })
    } catch (cause) {
      failures.push({ step: name, error: portError('refused', `${name} threw: ${String(cause)}`) })
    }
    return none
  }
  await step('away', () => reconcileAwayOf(deps), null)
  // The second look first: it owns the reason for anything older than the threshold.
  const rechecks = await step('rechecks', () => recheckOpen(deps), [])
  const reviews = await step('reviews', () => recheckReviews(deps), [])
  const decisions = await step('decisions', () => tryAnswerOpen(deps), [])
  await step('changes', async () => ok(await fileDecisionChanges(deps)), [])
  const errands = await step('errands', () => screenErrands(deps), [])
  await step('needs', () => assignNeeds(deps), 0)
  const signed = await step('signed', () => runSignedErrands(deps), [])
  const specs = await step('specs', () => routeSpecs(deps), [])
  await step('document-plans', () => documentPlansPass(deps), 0)
  await step('texts', () => fillArtifactTexts(deps), 0)
  await step('places', () => placesPass(deps), 0)
  return {
    looked: { decisions, errands, signed: signed.map((run) => run.errand.id), specs, rechecks, reviews },
    failure: failureOf(failures),
  }
}

/** The loop's half of a pass: every step but the send, which has a timer of its own, so a slow screen call never holds the owner's line. */
export async function lookAtCheckpoints(deps: CheckpointLoopDeps & PageDeps): Promise<Result<Looked, StepError>> {
  const { looked, failure } = await lookSteps(deps)
  return failure ? err(failure) : ok(looked)
}

/** The whole pass in one call (`POST /v1/checkpoints/pass`): the loop's steps, then the pages they planned, sent even when a step failed. */
export async function runCheckpointPass(deps: CheckpointLoopDeps & PageDeps): Promise<Result<PassReport, StepError>> {
  const { looked, failure } = await lookSteps(deps)
  const pages = await sendDuePages(deps)
  if (failure) return err(failure)
  return pages.ok ? ok({ ...looked, pages: pages.value }) : pages
}
