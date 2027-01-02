import type { GateOption } from '@software-factory/contract'
/** The plan's tables as the store port reads and writes them (`migrations/*_plan_tables.sql`). */

import type { PlanEventKind } from '../../kernel/plan-status.ts'

export { PLAN_EVENT_KINDS, type PlanEventKind } from '../../kernel/plan-status.ts'

export const GATE_KINDS = ['date', 'release', 'owner', 'pr'] as const
export type GateKind = (typeof GATE_KINDS)[number]

export const GATE_ANSWERERS = ['owner', 'orchestrator', 'owner:hermes', 'factory'] as const
export type GateAnswerer = (typeof GATE_ANSWERERS)[number]

/** One plan of a project; its rank and status are the fold of its `PlanEvent`s, not fields. */
export interface PlanRecord {
  /** `<project>/<plan>` */
  id: string
  project: string
  plan: string
  product: string | null
  /** the plan.md's readable title; null until a sync has read it */
  title: string | null
  name: string | null
  /** the projects the plan builds; null until a sync has read the plan.md */
  about: string[] | null
  outcome: string | null
  appetite: unknown
  decided: unknown
  /** the `chunks` of the plan.md: chunk name to row-key segments; null: none written */
  chunks: unknown
  /** the plan.md `not_looked_at`; null: it says none */
  notLookedAt: string | null
  /** the plan.md's later block as parsed; null: none */
  later: unknown
  /** `together`: one full test run and one release after its last row has landed (`kernel/plan-together.ts`); null: not said */
  release: 'together' | null
  /** the document ids the plan.md names; null until a sync has read it */
  documents: string[] | null
  /** the git blob and the commit it was read at */
  blob: string
  commit: string
  /** why the `plan.md` of `blob` was not taken over; the fields above are the last good ones */
  parseError: string | null
  syncedAt: Date
}

/**
 * One initiative file (`docs/roadmap/<slug>.md`). A file that does not parse sets `parseError` and keeps the last good
 * fields; they are null until a good read.
 */
export interface InitiativeRecord {
  /** `<project>/<slug>` */
  id: string
  project: string
  slug: string
  name: string | null
  outcome: string | null
  window: unknown
  /** its plans as `<project>/<plan>`, first to last */
  plans: string[] | null
  /** the git blob and the commit it was read at */
  blob: string
  commit: string
  parseError: string | null
  syncedAt: Date
}

export interface PlanEvent {
  id: bigint
  plan: string
  kind: PlanEventKind
  /** the plan it was ranked above, for `ranked` */
  above: string | null
  actor: string
  reason: string | null
  at: Date
}

/**
 * One plan row file. A file that does not parse sets `parseError` and keeps the last good `head` and `facts` (empty when it
 * never parsed). A row whose open file is gone from the branch stays, `open` false; a done one is removed.
 */
export interface PlanRowRecord {
  project: string
  key: string
  plan: string
  path: string
  open: boolean
  blob: string
  commit: string
  head: unknown
  facts: unknown
  paths: string[]
  parseError: string | null
  syncedAt: Date
}

export interface PlanningGate {
  /** the gate's number: `gate_<id>` */
  id: number
  issue: string
  kind: GateKind
  ref: string
  defaultAnswer: string | null
  /** an owner gate's answers and what each does, in the row's order; absent for a gate whose row stated none */
  answers?: readonly GateOption[]
  due: Date | null
  source: string
  createdAt: Date
  checkedAt: Date | null
  passedAt: Date | null
  defaultedAt: Date | null
  /** what the passing look found (`merged`, `released 3.2.0`), or an owner gate's answer; null or absent while open and for a date */
  outcome?: string | null
  /** an owner gate's answer: when and by whom (`factory` took the default for the owner); absent until then */
  answeredAt?: Date
  answeredBy?: GateAnswerer
  note?: string
}
