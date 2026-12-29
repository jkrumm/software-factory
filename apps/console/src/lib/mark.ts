import type { PlanStep, PlanStepKind } from '@software-factory/contract'
import type { ChangeState } from 'basalt-ui/ui/change-mark'
import type { Square } from './at-work.ts'
import type { PlanFigures } from './talk.ts'
import { NOW_WORDS } from '@software-factory/contract'

// One change is one mark, the same everywhere (docs/design/clear.md, "The grammar"): the id every mark of a change
// shares, its look by where it stands, and the marks a plan's bar draws.

/** The id of a change on a page: the Issue's number, so its square, its bar cell and its row light together. */
export const changeId = (issue: number): string => String(issue)

/** A square of the belt or of Flow. Stuck is amber whether or not an act of his helps: the words say which. */
export const SQUARE_STATE = {
  plain: 'working',
  stuck: 'stuck',
  act: 'stuck',
  ready: 'ready',
  blocked: 'blocked',
} as const satisfies Record<Square['tone'], ChangeState>

/** What a key says of a square whose step has not begun, the same on Flow and under a plan's marks. */
export const WAITING_WORDS = { ready: NOW_WORDS.canStart.word, blocked: 'cannot start yet' } as const satisfies Partial<
  Record<ChangeState, string>
>

export const STEP_STATE = {
  shipped: 'shipped',
  stuck: 'stuck',
  at_work: 'working',
  can_start: 'ready',
  cannot_yet: 'blocked',
} as const satisfies Record<PlanStepKind, ChangeState>

export interface PlanMark {
  /** shared with every other mark of the change on the page */
  change: string
  /** null: a row no Issue was filed for, or a step the read does not name */
  issue: number | null
  label: string | null
  state: ChangeState
}

const stepMark = (plan: string, step: PlanStep, at: number): PlanMark => ({
  change: step.issue === null ? `${plan}:${step.key ?? at}` : changeId(step.issue),
  issue: step.issue,
  label: step.short ?? step.title ?? step.key ?? (step.issue === null ? null : `#${step.issue}`),
  state: STEP_STATE[step.kind],
})

/**
 * The marks of a plan's bar, one a step in the order the server sends them (shipped, stuck, at work, can start, cannot
 * yet). A finished or a later plan has a count and no steps: its marks name nothing.
 */
export function planMarks(plan: string, { steps, built, total }: PlanFigures): PlanMark[] {
  if (steps) return steps.map((step, at) => stepMark(plan, step, at))
  return Array.from({ length: total ?? 0 }, (_, at) => ({
    change: `${plan}:${at}`,
    issue: null,
    label: null,
    state: at < (built ?? 0) ? 'shipped' : 'blocked',
  }))
}

/** The marks of the steps not yet built: what a plan's row draws beside the length of the built ones. */
export const openMarks = (plan: string, figures: PlanFigures): PlanMark[] =>
  planMarks(plan, figures).filter((mark) => mark.state !== 'shipped')
