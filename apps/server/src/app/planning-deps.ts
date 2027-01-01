import type { CapacityStore } from '../domains/capacity/ports.ts'
import type { ChangeStore } from '../domains/improve/changes.ts'
import type { MergeStandings } from '../domains/improve/ports.ts'
import type { EdgeKind } from '../domains/planning/chain.ts'
import type { IssueReads, PlanningStore } from '../domains/planning/ports.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import type { LentTrees } from '../kernel/lent-trees.ts'
import type { IdSource, IssueId } from '../kernel/ids.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The stores planning and capacity write through, composed in `main.ts` beside the others. */
export interface PlanningStores {
  work: WorkStore
  planning: PlanningStore
  capacity: CapacityStore
  /** read-only SQL on the work tables */
  reads: IssueReads
  /** the acts on the machine: an entry of `queue next` is one */
  changes: ChangeStore
}

export type PlanningUow = UnitOfWork<PlanningStores>

export interface PlanningDeps {
  uow: PlanningUow
  clock: Clock
  ids: IdSource
  /** the marks `factory land` leaves on the host (`landing-leads.ts`); absent: a lead rests only after its turn */
  standings?: MergeStandings | undefined
  /** the checkouts the server made outside a project's directory that count as the project's own for a step */
  trees?: LentTrees | undefined
}

/** Why a planning verb said no. Each names what it found. */
export type PlanningError =
  | { kind: 'unknown_issue'; issue: IssueId }
  | { kind: 'issue_closed'; issue: IssueId }
  | { kind: 'wrong_state'; issue: IssueId; detail: string }
  | { kind: 'cycle'; path: IssueId[] }
  | { kind: 'unknown_edge'; issue: IssueId; after: IssueId; edge?: EdgeKind }
  | { kind: 'unknown_project'; project: string }
  | { kind: 'version_conflict'; issue: IssueId }
  | { kind: 'refused'; detail: string }
  | { kind: 'unknown_gate'; gate: string }
  | { kind: 'not_a_replan'; issue: IssueId }
  | { kind: 'not_approved'; issue: IssueId }
  | { kind: 'outside_project'; project: string; issues: IssueId[] }
