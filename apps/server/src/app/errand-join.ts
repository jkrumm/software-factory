import type { ErrandId } from '../domains/errands/errand.ts'
import { joinedNote } from '../domains/errands/joined.ts'
import { pageJoined } from './errand-pages.ts'
import { differentCommands } from '../domains/errands/match.ts'
import type { ErrandRecord } from '../domains/errands/ports.ts'
import type { IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok } from '../kernel/result.ts'
import {
  applied,
  type CheckpointDeps,
  type CheckpointError,
  type CheckpointResult,
  type ErrandWritten,
  issueOf,
  openFor,
  waitingOn,
} from './checkpoints.ts'
import { recordIn } from './issues.ts'
import { carryRest } from './matters-later.ts'
import type { MemberActor, OwnerActor } from '../kernel/events.ts'

/**
 * `factory errand join <id> <into>`: two open Errands ask one thing. The first closes as superseded, and its Issue and all
 * that joined it wait on the second instead, so the owner is asked once. Either may have reached him already. Refused
 * where his hands would run another command than the one the first asked for.
 */
export function joinErrands(
  deps: CheckpointDeps,
  input: { errandId: ErrandId; into: ErrandId; by: OwnerActor | MemberActor },
): Promise<CheckpointResult<ErrandWritten>> {
  const { errandId, into, by } = input
  return deps.uow.run<ErrandWritten, CheckpointError>(async (stores) => {
    const { work, checkpoints, errands, later } = stores
    if (errandId === into) return err({ kind: 'invalid', detail: 'an Errand is not joined to itself' })
    // locked in one order, and before any Issue, the order of every close
    const locked = new Map<ErrandId, ErrandRecord | null>()
    for (const id of [errandId, into].toSorted()) locked.set(id, await errands.lockErrand(id))
    const first = locked.get(errandId)
    const target = locked.get(into)
    if (!first) return err({ kind: 'not_found', what: 'Errand', id: errandId })
    if (!target) return err({ kind: 'not_found', what: 'Errand', id: into })
    if (first.doneAt) {
      // a second call finds the first closed: the same join is a replay, any other end of it is not
      if (first.closedKind === 'superseded' && first.doneNote === joinedNote(into))
        return ok<ErrandWritten>({ result: 'replayed', errand: target, issue: null })
      return err({ kind: 'invalid', detail: `${errandId} is closed already` })
    }
    if (target.doneAt || target.turnedAwayAt) return err({ kind: 'invalid', detail: `${into} is not open` })
    // an approval is his yes and a command is what his hands run: neither is dropped by moving to an Errand without it
    if (first.need !== target.need && (first.need === 'approval' || target.need === 'approval')) {
      return err({ kind: 'invalid', detail: `${errandId} and ${into}: one waits for his approval, so both stay` })
    }
    if (first.command !== null && target.command === null) {
      return err({
        kind: 'invalid',
        detail: `${errandId} has a command and ${into} has none: join them the other way round`,
      })
    }
    if (differentCommands(target.command, first.command)) {
      return err({
        kind: 'invalid',
        detail: `${into} has another command than ${errandId}: his hands would run only its command, so both stay`,
      })
    }
    if (first.runStatus === 'running') {
      return err({ kind: 'invalid', detail: `${errandId}'s command is running now: join them once it has ended` })
    }

    const at = deps.clock.now()
    await carryRest(later, [errandId], into, at)
    const waiting: { issueId: IssueId; attempt: number }[] = []
    const asking = [
      ...(first.issueId ? [first.issueId] : []),
      ...(await errands.joinsOf(errandId)).map((join) => join.issueId),
    ]
    for (const issueId of new Set(asking)) {
      const issue = await issueOf(work, issueId)
      if (!issue || !waitingOn(issue, 'errand', errandId)) continue
      // the visibility of every join: a repo that may not read the second's words never waits on it
      if (!(await openFor(errands, issue.repo, at)).some((errand) => errand.id === into)) {
        return err({ kind: 'invalid', detail: `${issueId} may not wait on ${into}: both stay` })
      }
      waiting.push({ issueId, attempt: issue.attempt })
    }
    for (const { issueId, attempt } of waiting) {
      const moved = applied(
        await recordIn(work, deps, {
          issueId,
          key: key('errand_raised', into, issueId, attempt, errandId),
          event: {
            kind: 'errand_raised',
            payload: { attempt, errand: { id: into, summary: target.summary }, from: errandId },
            actor: by,
          },
        }),
        'errand_raised',
      )
      if (!moved.ok) return moved
      if (issueId !== target.issueId) {
        await errands.joinErrand({
          errandId: into,
          issueId,
          attempt,
          joinedAt: at,
          key: key('errand_join', errandId, issueId),
        })
      }
    }
    await errands.finishErrand(errandId, at, joinedNote(into), { kind: 'superseded', by })
    await checkpoints.cancelPages(errandId, at)
    await pageJoined({ work, checkpoints, errands }, deps.consoleUrl, into, at)
    return ok<ErrandWritten>({ result: 'joined', errand: target, issue: null })
  })
}
