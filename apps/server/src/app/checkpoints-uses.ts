import type { CheckpointResult } from './checkpoints.ts'
import {
  annotateArtifact,
  deleteAnnotation,
  editAnnotation,
  replyAnnotation,
  answerDecision,
  askDecision,
  takeDefault,
  finishErrand,
  turnBackErrand,
  requestErrand,
  giveVerdict,
  ledger,
  listArtifacts,
  listErrands,
  showErrand,
  listPages,
  raiseErrand,
  reviseArtifact,
  showArtifact,
  showDecision,
  submitArtifact,
} from './checkpoints.ts'
import { type PageDeps, reconcileAwayOf, runCheckpointPass, sendDuePages } from './checkpoints-pages.ts'
import { approveErrand } from './checkpoints-approve.ts'
import { checkErrandNow } from './checkpoints-check.ts'
import { assignNeeds, screenErrands } from './checkpoints-errands.ts'
import { routeSpecs } from './checkpoints-specs.ts'
import { recheckOpen } from './checkpoints-recheck.ts'
import { recheckReviews } from './checkpoints-reviews.ts'
import { type CheckpointLoopDeps, tryAnswerOpen } from './checkpoints-loop.ts'
import { asksPass, NO_ASKS } from './checkpoints-asks.ts'
import { ok } from '../kernel/result.ts'

/** The checkpoints use cases bound to their dependencies: what the routes call. `main.ts` builds it once. */
export function checkpointUses(deps: CheckpointLoopDeps & PageDeps) {
  return {
    ask: (input: Parameters<typeof askDecision>[1]) => askDecision(deps, input),
    answer: (input: Parameters<typeof answerDecision>[1]) => answerDecision(deps, input),
    takeDefault: (input: Parameters<typeof takeDefault>[1]) => takeDefault(deps, input),
    decision: (id: Parameters<typeof showDecision>[1]) => showDecision(deps, id),
    decisions: (filter: Parameters<typeof ledger>[1]) => ledger(deps, filter),
    submit: (input: Parameters<typeof submitArtifact>[1]) => submitArtifact(deps, input),
    revise: (input: Parameters<typeof reviseArtifact>[1]) => reviseArtifact(deps, input),
    annotate: (input: Parameters<typeof annotateArtifact>[1]) => annotateArtifact(deps, input),
    editAnnotation: (input: Parameters<typeof editAnnotation>[1]) => editAnnotation(deps, input),
    replyAnnotation: (input: Parameters<typeof replyAnnotation>[1]) => replyAnnotation(deps, input),
    deleteAnnotation: (input: Parameters<typeof deleteAnnotation>[1]) => deleteAnnotation(deps, input),
    verdict: (input: Parameters<typeof giveVerdict>[1]) => giveVerdict(deps, input),
    artifact: (input: Parameters<typeof showArtifact>[1]) => showArtifact(deps, input),
    artifacts: (filter: Parameters<typeof listArtifacts>[1]) => listArtifacts(deps, filter),
    raiseErrand: (input: Parameters<typeof raiseErrand>[1]) => raiseErrand(deps, input),
    finishErrand: (input: Parameters<typeof finishErrand>[1]) => finishErrand(deps, input),
    turnBackErrand: (input: Parameters<typeof turnBackErrand>[1]) => turnBackErrand(deps, input),
    approveErrand: (input: Parameters<typeof approveErrand>[1]) => approveErrand(deps, input),
    checkErrand: (input: Parameters<typeof checkErrandNow>[1]) => checkErrandNow(deps, input),
    requestErrand: (input: Parameters<typeof requestErrand>[1]) => requestErrand(deps, input),
    errands: (filter: Parameters<typeof listErrands>[1]) => listErrands(deps, filter),
    errand: (id: Parameters<typeof showErrand>[1]) => showErrand(deps, id),
    pages: (limit: number) => listPages(deps, limit),
    pass: () => runCheckpointPass(deps),
    /** the two halves of a pass, for timers of their own: a slow screen call never holds the owner's line */
    look: async () => {
      const away = await reconcileAwayOf(deps)
      if (!away.ok) return away
      // The second look first: it owns the reason for anything older than the threshold.
      const rechecks = await recheckOpen(deps)
      if (!rechecks.ok) return rechecks
      const reviews = await recheckReviews(deps)
      if (!reviews.ok) return reviews
      const decisions = await tryAnswerOpen(deps)
      const errands = await screenErrands(deps)
      await assignNeeds(deps)
      const specs = await routeSpecs(deps)
      if (!decisions.ok) return decisions
      return errands.ok ? specs : errands
    },
    send: () => sendDuePages(deps),
    /** the asks loop's pass: his phone's questions follow the checkpoints and his answers come in; nothing while Iris is not set */
    asks: async () => (deps.asks ? asksPass({ ...deps, asks: deps.asks }) : ok(NO_ASKS)),
  } satisfies Record<string, (input: never) => Promise<CheckpointResult<unknown>>>
}

export type CheckpointUses = ReturnType<typeof checkpointUses>
