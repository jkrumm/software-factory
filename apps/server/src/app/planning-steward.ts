import {
  type CheckedPlan,
  edgeNote,
  type IssuePrioOp,
  type PlanEvent,
  PLAN_STEWARD,
  planEditFacts,
  planEditTitle,
  prioNote,
  type RowEdit,
  rowEditText,
} from '../domains/planning/plan-steward.ts'
import { repoTextOf, type StoredProject } from '../domains/planning/sync.ts'
import type { IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { fileIn, recordIn } from './issues.ts'
import { removeAfter, setPrio } from './planning-chain.ts'
import type { PlanningDeps } from './planning-deps.ts'

/** What applying one answer did, for the call's ledger row: ids and a line for each op that did not run. */
export interface Applied {
  /** Issues freed: the edge taken out */
  freed: IssueId[]
  /** the edges taken out, so the ledger can tell one stored again from another edge of the same Issue */
  freedEdges: { issue: IssueId; after: IssueId }[]
  /** Issues whose priority was raised */
  raised: IssueId[]
  /** edits of the plan file handed to the project's plan-edit Issue */
  edits: number
  /** the rows those edits are about, as `project:key`: what Needs you shows went ahead once the plan changes */
  rows: string[]
  /** the plan-edit Issue they went to, when there was one */
  planIssue: IssueId | null
  /** ops that could not run, with why: the edge was gone already, the Issue closed */
  failed: string[]
}

const note = (deps: PlanningDeps, issue: IssueId, noteKey: ReturnType<typeof key>, text: string) =>
  deps.uow.run<null, PortError>(async ({ work }) => {
    const noted = await recordIn(work, deps, {
      issueId: issue,
      key: noteKey,
      event: { kind: 'noted', payload: { text }, actor: PLAN_STEWARD },
    })
    return noted.ok ? ok(null) : err(portError('refused', JSON.stringify(noted.error)))
  })

async function raise(deps: PlanningDeps, input: { call: string; event: PlanEvent; reason: string; op: IssuePrioOp }) {
  const { op } = input
  const set = await setPrio(deps, {
    issue: op.issue as IssueId,
    value: op.value,
    key: key(PLAN_STEWARD, 'prio', input.call, op.issue),
    actor: PLAN_STEWARD,
  })
  if (!set.ok) return set
  if (!set.value.recorded) return ok(false)
  const noted = await note(
    deps,
    op.issue as IssueId,
    key(PLAN_STEWARD, 'prio', input.call, op.issue, 'note'),
    prioNote({ event: input.event, op, reason: input.reason }),
  )
  return noted.ok ? ok(true) : noted
}

/**
 * Files the project's plan-edit Issue, or adds the edits to the one that is open (as a note): a chore whose facts hold the exact
 * edits of docs/plan.yaml. The factory settles it itself (no triage, no Spec owed, no verdict awaited) and it carries `loop:
 * plan-steward`, which admission reads as urgent: it changes one file. A replayed call files and notes nothing twice.
 */
async function filePlanEdit(
  deps: PlanningDeps,
  input: { project: StoredProject; call: string; event: PlanEvent; edits: readonly RowEdit[] },
): Promise<Result<IssueId, PortError>> {
  const texts = input.edits.map((edit) => rowEditText(edit, input.event))
  return deps.uow.run<IssueId, PortError>(async (stores) => {
    await stores.capacity.lock()
    const repo = repoTextOf(input.project)
    const open = (await stores.reads.open()).find((row) => row.loop === PLAN_STEWARD && row.repo === repo)
    if (open) {
      const digest = new Bun.CryptoHasher('sha256').update(texts.join('\n')).digest('hex').slice(0, 12)
      const noted = await recordIn(stores.work, deps, {
        issueId: open.id,
        key: key(PLAN_STEWARD, input.project.name, 'edit', digest),
        event: {
          kind: 'noted',
          payload: { text: ['More edits of the same file:', ...texts].join('\n') },
          actor: PLAN_STEWARD,
        },
      })
      return noted.ok ? ok(open.id) : err(portError('refused', JSON.stringify(noted.error)))
    }
    const base = key(PLAN_STEWARD, input.project.name, 'file', input.call)
    const filed = await fileIn(stores.work, deps, {
      key: base,
      event: {
        kind: 'filed',
        payload: {
          repo,
          title: planEditTitle(input.project.name),
          kind: 'chore',
          origin: 'factory',
          loop: PLAN_STEWARD,
        },
        actor: 'factory',
      },
    })
    if (!filed.ok) return err(portError('refused', JSON.stringify(filed.error)))
    const issue = filed.value.issue
    // a replay: the Issue was filed (and may be closed since); nothing more is written
    if (filed.value.result === 'replayed') return ok(issue.id)
    const facts = await recordIn(stores.work, deps, {
      issueId: issue.id,
      key: key(base, 'facts'),
      event: { kind: 'noted', payload: { text: planEditFacts(input.project.name, texts) }, actor: 'factory' },
    })
    if (!facts.ok) return err(portError('refused', JSON.stringify(facts.error)))
    const settled = await recordIn(stores.work, deps, {
      issueId: issue.id,
      key: key(base, 'settled'),
      event: { kind: 'settled', payload: {}, actor: 'factory' },
    })
    return settled.ok ? ok(issue.id) : err(portError('refused', JSON.stringify(settled.error)))
  })
}

/**
 * Applies what the check let through: each edge between Issues through `removeAfter`, with a note on the freed Issue that quotes
 * the proof; each priority through `setPrio`, with the same note; the edits of unfiled rows as one plan-edit Issue per project. An
 * op that cannot run (the edge was taken out already, the Issue closed since) is named in `failed` and stops no other.
 */
export async function applyChecked(
  deps: PlanningDeps,
  input: { project: StoredProject; call: string; event: PlanEvent; reason: string; checked: CheckedPlan },
): Promise<Result<Applied, PortError>> {
  const { checked, event } = input
  const applied: Applied = { freed: [], freedEdges: [], raised: [], edits: 0, rows: [], planIssue: null, failed: [] }
  for (const edge of checked.edges) {
    const removed = await removeAfter(deps, {
      issue: edge.issue as IssueId,
      after: [edge.after as IssueId],
      actor: PLAN_STEWARD,
      why: edgeNote({ event, reason: input.reason, proof: edge.proof }),
    })
    if (removed.ok) {
      applied.freed.push(edge.issue as IssueId)
      applied.freedEdges.push({ issue: edge.issue as IssueId, after: edge.after as IssueId })
    }
    else applied.failed.push(`${edge.id} edge_remove ${edge.issue}: ${removed.error.kind}`)
  }
  for (const op of checked.prios) {
    const raised = await raise(deps, { call: input.call, event, reason: input.reason, op })
    if (!raised.ok) applied.failed.push(`${op.id} prio ${op.issue}: ${raised.error.kind}`)
    else if (raised.value) applied.raised.push(op.issue as IssueId)
  }
  if (checked.rowEdits.length > 0) {
    const filed = await filePlanEdit(deps, { project: input.project, call: input.call, event, edits: checked.rowEdits })
    if (!filed.ok) return filed
    applied.edits = checked.rowEdits.length
    applied.rows = [...new Set(checked.rowEdits.map((edit) => `${input.project.name}:${edit.row}`))]
    applied.planIssue = filed.value
  }
  return ok(applied)
}
