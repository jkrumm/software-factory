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
import { awayEndedAt, awayRecord, runSignedErrands } from './checkpoints-away.ts'
import { screenErrands, type ErrandScreened } from './checkpoints-errands.ts'
import { routeSpecs, type SpecRouted } from './checkpoints-specs.ts'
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

/** One page on its line: Iris's question where it takes one, else ntfy. */
async function sendOne(deps: PageDeps, page: Page & { plannedAt: Date }): Promise<Result<void>> {
  if (deps.asks === undefined) return deps.notifier.send(page)
  const asked = await askPage({ ...deps, asks: deps.asks }, page)
  if (asked.outcome === 'placed') return ok(undefined)
  if (asked.outcome === 'hold') return err(portError(asked.error.kind, `iris: ${asked.error.detail}`))
  return deps.notifier.send(page)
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
 * built is reported under `failed`, never allowed to hold the pages.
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
  const claimed = await deps.uow.run(async ({ checkpoints }) => {
    if (away !== null && awayState === 'ended')
      await checkpoints.cancelPagesPlannedIn({ from: away.from, to: awayEndedAt(away), at: now })
    return ok(
      await checkpoints.claimPages({
        now,
        until: new Date(now.getTime() + PAGE_LEASE_MS),
        limit,
        incidentsOnly: isQuiet(now) || awayState === 'active',
      }),
    )
  })
  if (!claimed.ok) return claimed

  const sends = await Promise.all(claimed.value.map(async (page) => ({ page, result: await sendOne(deps, page) })))
  for (const { page, result } of sends) {
    const at = deps.clock.now()
    const recorded = await deps.uow.run(async ({ checkpoints }) => {
      if (result.ok) {
        await checkpoints.recordPage(page.key, { at, ok: true })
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
export async function reconcileAwayOf(deps: PageDeps): Promise<Result<null, PortError>> {
  if (!deps.away) return ok(null)
  const reconciled = await reconcileAway(deps.away)
  return reconciled.ok ? ok(null) : reconciled
}

/** Look again at what stayed with the owner, answer what can be answered and screen the Errands, then send the pages that settling planned. One call for the loops' tick and the CLI. */
export async function runCheckpointPass(
  deps: CheckpointLoopDeps & PageDeps,
): Promise<Result<PassReport, CheckpointError | PortError>> {
  const away = await reconcileAwayOf(deps)
  if (!away.ok) return away
  const rechecks = await recheckOpen(deps)
  if (!rechecks.ok) return rechecks
  const reviews = await recheckReviews(deps)
  if (!reviews.ok) return reviews
  const decisions = await tryAnswerOpen(deps)
  if (!decisions.ok) return decisions
  const errands = await screenErrands(deps)
  if (!errands.ok) return errands
  const signed = await runSignedErrands(deps)
  if (!signed.ok) return signed
  const specs = await routeSpecs(deps)
  if (!specs.ok) return specs
  const pages = await sendDuePages(deps)
  if (!pages.ok) return pages
  return ok({
    decisions: decisions.value,
    errands: errands.value,
    signed: signed.value.map((run) => run.errand.id),
    specs: specs.value,
    rechecks: rechecks.value,
    reviews: reviews.value,
    pages: pages.value,
  })
}
