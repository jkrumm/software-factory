/** The plan's tables as the store port reads and writes them (`migrations/1118_plan_tables.sql`). */

export const PLAN_EVENT_KINDS = ['ranked', 'paused', 'resumed', 'shelved', 'closed'] as const
export type PlanEventKind = (typeof PLAN_EVENT_KINDS)[number]

export const GATE_KINDS = ['date', 'release', 'owner', 'pr'] as const
export type GateKind = (typeof GATE_KINDS)[number]

/** One plan of a project; its rank and status are the fold of its `PlanEvent`s, not fields. */
export interface PlanRecord {
  /** `<project>/<plan>` */
  id: string
  project: string
  plan: string
  product: string | null
  appetite: unknown
  decided: unknown
  /** the git blob and the commit it was read at */
  blob: string
  commit: string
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

/** One plan row file; a file that does not parse is a row with `parseError` and no `head` or `facts`. */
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
  issue: string
  kind: GateKind
  ref: string
  defaultAnswer: string | null
  due: Date | null
  source: string
  createdAt: Date
  checkedAt: Date | null
  passedAt: Date | null
  defaultedAt: Date | null
}
