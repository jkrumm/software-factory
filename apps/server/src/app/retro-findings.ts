import type { SignalRequest } from '@software-factory/contract'
import { finderOf } from '../domains/improve/finders.ts'
import type { LoopFinding, Triaged } from '../domains/intake/model.ts'
import type { ProjectSignals } from '../domains/intake/ports.ts'
import { repoNameOf } from '../domains/planning/sync.ts'
import type { Clock } from '../kernel/clock.ts'
import { err, ok, portError } from '../kernel/result.ts'
import { dropped, type Out, refuse, type RequestCaller } from './intake-kit.ts'
import { readGate } from './loops/gate.ts'
import type { LoopReads, LoopStore } from './loops/stores.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface RetroFilingDeps {
  uow: UnitOfWork<{ loops: LoopStore; loopReads: LoopReads }>
  clock: Clock
  /** the projects the factory knows: a repo text is stored as the project's name, as intake does */
  projects: ProjectSignals
  /** whether this Issue is the retro Issue (the one the friction pass filed): the lead of any other may not file a finding */
  isRetroIssue(issue: string): Promise<boolean>
  /** intake's entry (`intake.api.file`): the finding's key decides a repeat, never its words */
  file(body: SignalRequest, caller: RequestCaller, finding?: LoopFinding): Out<Triaged>
}

/**
 * `signal file`'s entry with the retro lead's finding in front of intake. A signal with no subject goes on as it is. One with
 * a subject is the retro lead's: it is stored as a finding of the finder the subject names (`loop: 'retro'`), passes the
 * same gate and ledger as every finder (a muted, held or probation finder files nothing: `dropped`, `finder_held`), and an
 * Issue that stands is recorded with the figure it was filed against, so the friction pass reads it again a week after it closes.
 */
export function retroFiling(deps: RetroFilingDeps) {
  return async (body: SignalRequest, caller: RequestCaller): Out<Triaged> => {
    const { subject } = body
    if (subject === undefined) return deps.file(body, caller)
    if (caller !== 'agent' || !body.filer)
      return refuse('trust_refused', "a finding (--subject) is the retro lead's: it names its Issue")
    const filer = body.filer.replace(/^(\d)/, 'issue_$1')
    if (!(await deps.isRetroIssue(filer)))
      return refuse('trust_refused', `${filer} is not the retro Issue: only its lead files a finding`)
    const named = body.repo ?? body.from.replace(/^agent:/, '')
    const known = await deps.projects.find(named)
    if (!known.ok) return known
    const repo = known.value?.repo ?? repoNameOf(named)
    const now = deps.clock.now()
    const gated = await readGate(deps, { loop: 'retro', now })
    if (!gated.ok) return gated
    const gate = gated.value
    if (!gate.allows(subject, repo))
      return ok(
        dropped(
          'finder_held',
          `the finder ${finderOf('retro', subject)} files nothing for ${subject} now: it is muted, held for this subject or on probation with an Issue open`,
        ),
      )
    const filed = await deps.file(body, caller, { loop: 'retro', class: finderOf('retro', subject), subject })
    if (!filed.ok) return filed
    const { outcome, detail, issue, signal } = filed.value
    const stands = outcome === 'filed' || outcome === 'amended' || (outcome === 'dropped' && detail === 'repeat')
    if (stands) {
      const lost = await gate.record(issue, subject, repo, {
        figure: body.figure ?? null,
        signal,
        at: now,
        ...(body.direction ? { direction: body.direction } : {}),
      })
      if (lost) return err(portError('unreadable', `finder not recorded: ${lost}`))
    }
    return filed
  }
}
