import {
  amendReason,
  type CheckedPlan,
  edgeNote,
  type IssuePrioOp,
  joinNote,
  joinReason,
  type PlanEvent,
  PLAN_STEWARD,
  planEditFacts,
  planEditTitle,
  prioNote,
  proofText,
  type RowEdit,
  rowEditText,
} from '../domains/planning/plan-steward.ts'
import { SEAT_WHY_MAX } from '@software-factory/contract'
import { repoTextOf, type StoredProject } from '../domains/planning/sync.ts'
import type { IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { amendStewardKey } from './issue-amend.ts'
import { seatIssue } from './issue-owner.ts'
import { fileIn, recordIn, recordIssueEvent } from './issues.ts'
import type { SeatRoles } from './seat.ts'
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
  /** Issues whose `steward` key the call wrote */
  amended: IssueId[]
  /** Issues the call seated */
  seated: IssueId[]
  /** duplicates the call closed, with the Issue each joined */
  joined: { issue: IssueId; into: IssueId }[]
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

/** One line of what a seat's `why` takes: no line break, at most the length the seat allows. */
const oneLine = (text: string): string => text.replaceAll(/\s+/g, ' ').trim().slice(0, SEAT_WHY_MAX)

/** What the steward writes on the Issue the call is about: its own key, its seat, its being a duplicate. */
async function changeSubject(
  deps: PlanningDeps & { roles: SeatRoles },
  input: {
    call: string
    event: PlanEvent
    reason: string
    checked: CheckedPlan
    /** the subject's title and the words it was filed with, for the note a join leaves on the other Issue */
    subject: { title: string; words: string }
  },
  applied: Applied,
): Promise<void> {
  const writes = { clock: deps.clock, ids: deps.ids, uow: deps.uow }
  for (const op of input.checked.amends) {
    const issueId = op.issue as IssueId
    const amended = await amendStewardKey(writes, {
      issueId,
      value: op.text,
      reason: amendReason({ reason: input.reason, proof: op.proof }),
      call: input.call,
      actor: PLAN_STEWARD,
    })
    if (!amended.ok) applied.failed.push(`${op.id} amend ${op.issue}: ${amended.error.kind}`)
    else if (amended.value.result === 'applied') applied.amended.push(issueId)
    else if (amended.value.result !== 'replayed')
      applied.failed.push(`${op.id} amend ${op.issue}: ${amended.value.result}`)
  }
  for (const op of input.checked.seats) {
    const issueId = op.issue as IssueId
    const seated = await seatIssue(
      { ...writes, roles: deps.roles },
      {
        issueId,
        seat: { tier: op.tier, effort: op.effort, why: oneLine(op.why) },
        actor: PLAN_STEWARD,
        call: input.call,
      },
    )
    if (!seated.ok) applied.failed.push(`${op.id} seat ${op.issue}: ${seated.error.kind}`)
    else if (seated.value.result === 'applied') applied.seated.push(issueId)
    else if (seated.value.result !== 'replayed')
      applied.failed.push(`${op.id} seat ${op.issue}: ${seated.value.result}`)
  }
  for (const op of input.checked.joins) {
    const issue = op.issue as IssueId
    const into = op.into as IssueId
    const reason = joinReason(into, input.reason)
    // the duplicate says what it is first: a closed Issue takes no note
    const named = await note(
      deps,
      issue,
      key(PLAN_STEWARD, 'join', input.call, issue, 'duplicate'),
      `the plan steward reads this as a duplicate of ${into} (issue_waiting): ${input.reason}\nproof: ${proofText(op.proof)}`,
    )
    if (!named.ok) {
      applied.failed.push(`${op.id} join ${op.issue}: ${named.error.kind}`)
      continue
    }
    const closed = await recordIssueEvent(writes, {
      issueId: issue,
      key: key(PLAN_STEWARD, 'join', input.call, issue),
      event: { kind: 'closed', payload: { attempt: null, outcome: 'dropped', reason }, actor: PLAN_STEWARD },
    })
    if (!closed.ok) {
      applied.failed.push(`${op.id} join ${op.issue}: ${closed.error.kind}`)
      continue
    }
    if (closed.value.result !== 'applied' && closed.value.result !== 'replayed') {
      applied.failed.push(`${op.id} join ${op.issue}: ${closed.value.result}`)
      continue
    }
    const moved = await note(
      deps,
      into,
      key(PLAN_STEWARD, 'join', input.call, issue, 'words'),
      joinNote({
        duplicate: issue,
        title: input.subject.title,
        words: input.subject.words,
        reason: input.reason,
        proof: op.proof,
      }),
    )
    if (!moved.ok)
      applied.failed.push(`${op.id} join ${op.issue}: the words did not reach ${into}: ${moved.error.kind}`)
    if (closed.value.result === 'applied') applied.joined.push({ issue, into })
  }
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
 * the proof; each priority through `setPrio`, with the same note; on an Issue that waits its own `steward` key, its seat and its
 * being a duplicate (`changeSubject`); the edits of unfiled rows as one plan-edit Issue per project. An
 * op that cannot run (the edge was taken out already, the Issue closed since) is named in `failed` and stops no other.
 */
export async function applyChecked(
  deps: PlanningDeps,
  input: {
    project: StoredProject
    call: string
    event: PlanEvent
    reason: string
    checked: CheckedPlan
    roles: SeatRoles
    subject: { title: string; words: string }
  },
): Promise<Result<Applied, PortError>> {
  const { checked, event } = input
  const applied: Applied = {
    freed: [],
    freedEdges: [],
    raised: [],
    amended: [],
    seated: [],
    joined: [],
    edits: 0,
    rows: [],
    planIssue: null,
    failed: [],
  }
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
    } else applied.failed.push(`${edge.id} edge_remove ${edge.issue}: ${removed.error.kind}`)
  }
  for (const op of checked.prios) {
    const raised = await raise(deps, { call: input.call, event, reason: input.reason, op })
    if (!raised.ok) applied.failed.push(`${op.id} prio ${op.issue}: ${raised.error.kind}`)
    else if (raised.value) applied.raised.push(op.issue as IssueId)
  }
  await changeSubject(
    { ...deps, roles: input.roles },
    { call: input.call, event, reason: input.reason, checked, subject: input.subject },
    applied,
  )
  if (checked.rowEdits.length > 0) {
    const filed = await filePlanEdit(deps, { project: input.project, call: input.call, event, edits: checked.rowEdits })
    if (!filed.ok) return filed
    applied.edits = checked.rowEdits.length
    applied.rows = [...new Set(checked.rowEdits.map((edit) => `${input.project.name}:${edit.row}`))]
    applied.planIssue = filed.value
  }
  return ok(applied)
}
