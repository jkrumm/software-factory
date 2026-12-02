import type { TriageAnswer } from '@software-factory/contract'
import type { CallPolicy } from '../../domains/planning/calls.ts'
import type { LoopReads, LoopStore } from './stores.ts'
import type { SettlingRow } from '../../domains/planning/ports.ts'
import {
  checkSettle,
  MAX_CANDIDATES,
  type Refinement,
  settleRequest,
  settleRule,
} from '../../domains/planning/settle.ts'
import type { WorkStore } from '../../domains/work/ports.ts'
import { AGW_CALL_LEASE_MS } from '../../kernel/agw.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { AgwPort } from '../../kernel/agw.ts'
import { WORKFLOWS } from '../../kernel/workflows.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import type { WriteDeps } from '../issues.ts'
import { settleIssue } from '../planning-chain.ts'
import type { PlanningDeps } from '../planning-deps.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { type Claimed, claimRound } from './claim.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

export type TriageStores = { work: WorkStore; loops: LoopStore; loopReads: LoopReads }

export interface TriageDeps extends WriteDeps {
  uow: UnitOfWork<TriageStores>
  agw: AgwPort
  /** planning's use cases: the edges, the cycle check and the `settled` event are one transaction there */
  planning: PlanningDeps
  retryMs: number
  /** lets the runner know triage changed an Issue (the loop guard keeps it from firing triage again) */
  changed(): void
}

export interface TriagePass {
  looked: number
  /** settled by the rules, needing no edges */
  settled: number
  /** settled with a kind `factory-triage` corrected */
  refined: number
  /** settled with `checkpoint: spec` set by `factory-triage` */
  flagged: number
  asked: number
  /** answers refused: one that amends an Issue instead of settling this one */
  refused: number
  problems: string[]
}

const PASS_LIMIT = 20
type Out<T> = Promise<Result<T, PortError>>

const policyOf = (deps: TriageDeps): CallPolicy => ({
  maxRounds: WORKFLOWS.settle.retry.tries,
  retryMs: deps.retryMs,
  leaseMs: AGW_CALL_LEASE_MS,
})

/** Settles with no edges; a repeat of the call settles nothing twice. */
async function settleWithout(
  deps: TriageDeps,
  issue: IssueId,
  pass: TriagePass,
  refinement: Refinement = {},
): Promise<void> {
  const settled = await settleIssue(deps.planning, { issue, after: [], ...refinement })
  if (!settled.ok) pass.problems.push(`${issue}: ${JSON.stringify(settled.error)}`.slice(0, 300))
  else if (settled.value.result === 'settled') {
    pass.settled++
    countRefinement(pass, refinement)
  }
}

function countRefinement(pass: TriagePass, refinement: Refinement): void {
  if (refinement.kind) pass.refined++
  if (refinement.checkpoint) pass.flagged++
}

async function askTriage(deps: TriageDeps, row: SettlingRow, pass: TriagePass): Promise<void> {
  const candidates = await deps.uow.run(async ({ loopReads }) =>
    ok(await loopReads.openIssues(row.repo, row.issue, MAX_CANDIDATES, deps.clock.now())),
  )
  if (!candidates.ok) {
    pass.problems.push(`${row.issue}: ${candidates.error.detail}`)
    return
  }
  const rule = settleRule(row, candidates.value)
  if (rule === 'now') {
    await settleWithout(deps, row.issue, pass)
    return
  }
  // Triage adds no edge: it is shown no Issue to wait for, so it can name none, and its kind, size and Spec flag are taken.
  const now = deps.clock.now()
  const policy = policyOf(deps)
  const claimed = await deps.uow.run<Claimed, never>(async (stores) =>
    ok(
      await claimRound(stores, {
        loop: 'triage',
        scope: row.issue,
        subject: 'settle',
        now,
        policy,
        keyFor: (round) => WORKFLOWS.settle.key(row.issue, round),
      }),
    ),
  )
  if (!claimed.ok) {
    pass.problems.push(`${row.issue}: ${claimed.error.detail}`)
    return
  }
  const plan = claimed.value
  // A replayed pass acts on the stored answer, never on a second call.
  if (plan.kind === 'answered') {
    const checked = checkSettle(row, plan.row.answer as TriageAnswer)
    await settleWithout(deps, row.issue, pass, checked.ok ? checked.refinement : {})
    return
  }
  // In flight, backing off, or out of rounds: the steward settles it with no edges once the timeout passes.
  if (plan.kind !== 'claimed') return

  pass.asked++
  const answered = await deps.agw.run('settle', settleRequest(row, [], scrub), plan.key)
  const checked = answered.ok ? checkSettle(row, answered.value) : null
  const recorded = await deps.uow.run(async ({ loops }) => {
    const at = deps.clock.now()
    if (!answered.ok) {
      await loops.finishCall(plan.key, {
        outcome: 'failed',
        answer: null,
        detail: `${answered.error.kind}: ${answered.error.detail}`.slice(0, 500),
        at,
      })
    } else if (checked && !checked.ok) {
      await loops.finishCall(plan.key, { outcome: 'rejected', answer: answered.value, detail: checked.why, at })
    } else {
      await loops.finishCall(plan.key, {
        outcome: 'answered',
        answer: answered.value,
        detail: answered.value.reason.slice(0, 500),
        at,
      })
    }
    return ok(undefined)
  })
  if (!recorded.ok) {
    pass.problems.push(`${row.issue}: ${recorded.error.detail}`)
    return
  }
  if (checked?.ok) await settleWithout(deps, row.issue, pass, checked.refinement)
  else if (checked && !checked.ok) pass.refused++
}

/**
 * One pass of the triage loop over the Issues still `settling`: settle by the rules when nothing is to be asked, else ask
 * `factory-triage` once for the Issue's kind, size and Spec flag; it adds no edge. An Issue whose answer was refused or never came stays settling
 * until the steward settles it after the timeout; nothing stays `settling` forever.
 */
export async function triagePass(deps: TriageDeps): Out<TriagePass> {
  const pass: TriagePass = {
    looked: 0,
    settled: 0,
    refined: 0,
    flagged: 0,
    asked: 0,
    refused: 0,
    problems: [],
  }
  const settling = await deps.uow.run(async ({ loopReads }) => ok(await loopReads.settling(PASS_LIMIT)))
  if (!settling.ok) return settling
  for (const row of settling.value) {
    pass.looked++
    await askTriage(deps, row, pass)
  }
  if (pass.settled > 0) deps.changed()
  return ok(pass)
}

const triageSummary = (pass: TriagePass): string =>
  `looked at ${pass.looked} settling; settled ${pass.settled}, refined ${pass.refined}, flagged ${pass.flagged}, asked ${pass.asked}, refused ${pass.refused}${pass.problems.length ? `; ${pass.problems.length} problem(s): ${pass.problems.slice(0, 3).join(' | ')}` : ''}`

/** The triage loop: its cadence, whether a change kicks it, and its limit for one pass. */
export const TRIAGE_LOOP = declareLoop({
  name: 'triage',
  onChange: true,
  askedIn: ['adapters/agw/amend.ts'],
})

/** Settles the Issues that wait on edges. Kicked by a change; the loop guard keeps its own change from firing it again. */
export const triageLoop = (wiring: LoopWiring, deps: TriageDeps): LoopSpec =>
  passLoop(wiring, {
    loop: TRIAGE_LOOP,
    pass: () => triagePass(deps),
    problems: (pass) => pass.problems,
    summary: triageSummary,
  })
