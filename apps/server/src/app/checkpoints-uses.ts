import { searchArtifacts } from './artifact-search.ts'
import { artifactChanges } from './checkpoints-changes.ts'
import type { Answered, CheckpointResult } from './checkpoints.ts'

import { notHisChoiceYet, type DecisionRecord } from '../domains/checkpoints/ports.ts'
import { changeDecision } from './checkpoints-change.ts'
import { joinErrands } from './errand-join.ts'
import {
  annotateArtifact,
  deleteAnnotation,
  editAnnotation,
  replyAnnotation,
  answerDecision,
  askDecision,
  giveWordOn,
  formDigest,
  takeDefault,
  finishErrand,
  turnBackErrand,
  requestErrand,
  giveVerdict,
  ledger,
  listArtifacts,
  listErrands,
  errandIssues,
  showErrand,
  listPages,
  raiseErrand,
  reviseArtifact,
  showArtifact,
  showPicture,
  showDecision,
  submitArtifact,
} from './checkpoints.ts'
import { listPermissions, restorePermission, withdrawPermission } from './permissions.ts'
import { type PageDeps, lookAtCheckpoints, runCheckpointPass, sendDuePages } from './checkpoints-pages.ts'
import { approveErrand } from './checkpoints-approve.ts'
import { returnErrand } from './errand-return.ts'
import { checkErrandNow } from './checkpoints-check.ts'
import { resolveErrand } from './checkpoints-errands.ts'
import type { CheckpointLoopDeps } from './checkpoints-loop.ts'
import { asksPass, NO_ASKS } from './checkpoints-asks.ts'
import { err, ok } from '../kernel/result.ts'
import { type LaterDeps, matterLater } from './matters-later.ts'

/**
 * An answer to a Decision. One answered at once that he has not touched yet is still on his list, so pressing an option
 * there is a change of it (the taken one confirms it), not a second answer.
 */
async function answerOrTurn(
  deps: CheckpointLoopDeps,
  input: Parameters<typeof answerDecision>[1],
): Promise<CheckpointResult<Answered>> {
  const answered = await answerDecision(deps, input)
  if (answered.ok || answered.error.kind !== 'already_answered') return answered
  const found = await showDecision(deps, input.decisionId)
  if (!found.ok || !isTurnable(found.value)) return answered
  // a press on a card from before an amend settled it is no change of a question he read
  if (input.form !== undefined && formDigest(found.value.form) !== input.form) {
    return err({ kind: 'form_changed', id: found.value.id })
  }
  const changed = await changeDecision(deps, {
    decisionId: input.decisionId,
    option: input.answer,
    note: input.note,
    by: input.by,
  })
  if (!changed.ok) return changed
  const { decision, issue } = changed.value
  if (!input.fromNowOn) return ok({ decision, issue })
  const word = await giveWordOn(deps, decision, { note: input.note?.trim() || null, by: input.by ?? 'owner' })
  return word.ok ? ok({ decision, issue, ...word.value }) : word
}

const isTurnable = (decision: DecisionRecord): boolean =>
  notHisChoiceYet(decision) && decision.form.class === 'direction'

/** The checkpoints use cases bound to their dependencies: what the routes call. `main.ts` builds it once. */
/** One run of an Errand's check at a time: the open sitting asks every 20 seconds, and a slow one is joined, not doubled. */
function oneCheckAtATime(deps: CheckpointLoopDeps) {
  const running = new Map<string, ReturnType<typeof checkErrandNow>>()
  return (input: Parameters<typeof checkErrandNow>[1]): ReturnType<typeof checkErrandNow> => {
    const open = running.get(input.errandId)
    if (open) return open
    const run = checkErrandNow(deps, input).finally(() => running.delete(input.errandId))
    running.set(input.errandId, run)
    return run
  }
}

export function checkpointUses(deps: CheckpointLoopDeps & PageDeps & Pick<LaterDeps, 'matters'>) {
  const uses = {
    ask: (input: Parameters<typeof askDecision>[1]) => askDecision(deps, input),
    answer: (input: Parameters<typeof answerDecision>[1]) => answerOrTurn(deps, input),
    change: (input: Parameters<typeof changeDecision>[1]) => changeDecision(deps, input),
    permissions: (project?: string) => listPermissions(deps, project),
    withdrawPermission: (input: Parameters<typeof withdrawPermission>[1]) => withdrawPermission(deps, input),
    restorePermission: (id: string) => restorePermission(deps, id),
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
    changes: (input: Parameters<typeof artifactChanges>[1]) => artifactChanges(deps, input),
    picture: (name: Parameters<typeof showPicture>[1]) => showPicture(deps, name),
    artifacts: (filter: Parameters<typeof listArtifacts>[1]) => listArtifacts(deps, filter),
    search: (input: Parameters<typeof searchArtifacts>[1]) => searchArtifacts(deps, input),
    raiseErrand: (input: Parameters<typeof raiseErrand>[1]) => raiseErrand(deps, input),
    finishErrand: (input: Parameters<typeof finishErrand>[1]) => finishErrand(deps, input),
    turnBackErrand: (input: Parameters<typeof turnBackErrand>[1]) => turnBackErrand(deps, input),
    joinErrands: (input: Parameters<typeof joinErrands>[1]) => joinErrands(deps, input),
    returnErrand: (input: Parameters<typeof returnErrand>[1]) => returnErrand(deps, input),
    approveErrand: (input: Parameters<typeof approveErrand>[1]) => approveErrand(deps, input),
    /** closes an Errand whose need ended by itself, with what says so */
    resolveErrand: ({ id, why }: { id: Parameters<typeof resolveErrand>[1]; why: string }) =>
      resolveErrand(deps, id, why),
    checkErrand: oneCheckAtATime(deps),
    requestErrand: (input: Parameters<typeof requestErrand>[1]) => requestErrand(deps, input),
    errands: (filter: Parameters<typeof listErrands>[1]) => listErrands(deps, filter),
    errand: (id: Parameters<typeof showErrand>[1]) => showErrand(deps, id),
    errandIssues: (id: Parameters<typeof errandIssues>[1]) => errandIssues(deps, id),
    pages: (limit: number) => listPages(deps, limit),
    pass: () => runCheckpointPass(deps),
    /** the two halves of a pass, for timers of their own: a slow screen call never holds the owner's line */
    look: () => lookAtCheckpoints(deps),
    send: () => sendDuePages(deps),
    /** the asks loop's pass: his phone's questions follow the checkpoints and his answers come in; nothing while Iris is not set */
    asks: async () => (deps.asks ? asksPass({ ...deps, asks: deps.asks }) : ok(NO_ASKS)),
  } satisfies Record<string, (input: never) => Promise<CheckpointResult<unknown>>>
  // its refusals are its own (an id that is nothing of his, a time gone by): the route words them
  return { ...uses, matterLater: (input: Parameters<typeof matterLater>[1]) => matterLater(deps, input) }
}

export type CheckpointUses = ReturnType<typeof checkpointUses>
