import type { PlanAnswer, PlanEventKind, PlanOp, PlanProof } from '@software-factory/contract'
import { OWNER_WAIT_MS } from './replan.ts'

// The plan steward (`app/loops/plan-steward.ts`): on an event of the plan it asks `factory-plan` what stands in the way of the work
// behind a stopped head and applies the part of the answer it may. This file is the rules, pure: what an op needs to be applied.

/** The loop, the actor of its notes and its ledger judge: one name. */
export const PLAN_STEWARD = 'plan-steward' as const

/**
 * Whether an Issue is admitted without waiting for one of its repo's places, as an incident is: an incident, and the plan steward's
 * own edit of the plan file (it changes one file and frees work that waits).
 */
export const isUrgent = (issue: { kind: string; loop?: string | null | undefined }): boolean =>
  issue.kind === 'incident' || issue.loop === PLAN_STEWARD

/** An Issue that has waited this long without a lead is read once per version, whatever filed it. */
export const PLAN_STEWARD_ISSUE_WAIT_MS = 10 * 60_000

/** A head that waited this long on an Errand, a Decision or a timer, with work behind it, is an event. */
export const PLAN_STEWARD_WAIT_MS = OWNER_WAIT_MS

/** What the factory saw: the `event` of the request, the subject being an Issue id or a plan row key. */
export interface PlanEvent {
  kind: PlanEventKind
  subject: string
  /** changes whenever the subject's facts, notes or state change; a repeat of the same version is the same call */
  version: string
  detail: string
}

/** The subject of the call's ledger row: the same event is the same call, whatever the pass. */
export const callSubjectOf = (event: PlanEvent): string => `${event.kind}:${event.subject}:${event.version}`

/** The title of the one Issue per project that edits the plan file for the steward. */
export const planEditTitle = (project: string): string => `Plan steward: ${project}`

const isIssueId = (id: string): boolean => /^issue_[1-9][0-9]*$/.test(id)

/** What the check knows of a target: an open Issue of the project, or a plan row not yet filed. */
export interface Member {
  kind: 'issue' | 'row'
  /** an Issue's state; null for a row */
  state: string | null
  /** the priority it has now: an Issue's newest, a row's own */
  prio: number
  /** the row (or the row the Issue was filed from) says `checkpoint: gate`: a gate is never changed */
  gate: boolean
  /** a row's own `after` entries (`key` or `project:key`): an edge a row edit takes out must be one of them */
  after?: readonly string[] | undefined
  /** an Issue's open blockers whose edge the factory inferred (`inferred_by` is set): the only edges a waiting Issue loses */
  inferred?: ReadonlySet<string> | undefined
  /** an Issue's filer stated its seat, or the owner or the orchestrator set one: the steward never changes it */
  statedSeat?: boolean | undefined
  /** the open Issues that wait after this one: an Issue with some is no duplicate to drop */
  dependents?: number | undefined
}

export interface IssueEdgeOp {
  id: string
  issue: string
  after: string
  proof: PlanProof
}

export interface IssuePrioOp {
  id: string
  issue: string
  from: number
  value: number
  proof: PlanProof
}

/** An op whose target is an unfiled row: an edit of the plan file, which the server cannot make. */
export type RowEdit =
  | { id: string; kind: 'edge_remove'; row: string; after: string; proof: PlanProof }
  | { id: string; kind: 'prio'; row: string; from: number; value: number; proof: PlanProof }

/** An op of an Issue that waits, applied to the subject alone. */
export interface AmendOp {
  id: string
  issue: string
  text: string
  proof: PlanProof
}

export interface SeatOp {
  id: string
  issue: string
  tier: 'haiku' | 'sonnet' | 'opus'
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  why: string
}

export interface JoinOp {
  id: string
  issue: string
  into: string
  proof: PlanProof
}

export interface RefusedOp {
  id: string
  kind: string
  target: string
  why: string
}

export interface CheckedPlan {
  edges: IssueEdgeOp[]
  prios: IssuePrioOp[]
  rowEdits: RowEdit[]
  /** the subject's own `steward` key, on an Issue that waits */
  amends: AmendOp[]
  seats: SeatOp[]
  joins: JoinOp[]
  /** every other op (`edge_add`, `split`, and what an event of another kind does not apply): stored with the call, applied by no one yet */
  unapplied: PlanOp[]
  refused: RefusedOp[]
}

/** Issues no lead has started: a priority is the queue's to move only there. */
const UNSTARTED = new Set(['settling', 'queued'])

/**
 * Sorts an answer's ops by what the steward may do with them. `edge_remove` is applied when its target is a member that is not a
 * gate and the edge is the event's (the subject is the blocker, or the target is the subject itself); on an Issue that waits
 * (`issue_waiting`) only an edge the factory inferred, a stated one is freed on a replan event alone. `prio` only raises, only
 * an Issue no lead has started (or a row not yet filed) and never above the subject's own priority, at most one per target.
 * On `issue_waiting` alone, and on the subject alone, an Issue no lead has started takes `amend` (its own `steward` key),
 * `seat` (when no one stated one) and `join` (a duplicate of another open Issue, with nothing waiting behind it).
 * Any other op is kept unapplied, and a refused one says why.
 */
export function checkPlanOps(input: {
  answer: Pick<PlanAnswer, 'ops'>
  event: Pick<PlanEvent, 'subject'> & Partial<Pick<PlanEvent, 'kind'>>
  members: ReadonlyMap<string, Member>
  /** the subject's own priority: the bound of a prio op; null removes every one */
  subjectPrio: number | null
}): CheckedPlan {
  const out: CheckedPlan = {
    edges: [],
    prios: [],
    rowEdits: [],
    amends: [],
    seats: [],
    joins: [],
    unapplied: [],
    refused: [],
  }
  const prioTargets = new Set<string>()
  const waiting = input.event.kind === 'issue_waiting'
  const refuse = (op: PlanOp, why: string) => out.refused.push({ id: op.id, kind: op.kind, target: op.target, why })
  // a join first: a duplicate that is dropped takes no other change, whatever order the ops came in
  const ops = input.answer.ops.toSorted((a, b) => Number(b.kind === 'join') - Number(a.kind === 'join'))
  for (const op of ops) {
    if (waiting && (op.kind === 'amend' || op.kind === 'seat' || op.kind === 'join')) {
      checkOwn(op, input, out, refuse)
      continue
    }
    if (op.kind !== 'edge_remove' && op.kind !== 'prio') {
      out.unapplied.push(op)
      continue
    }
    const target = input.members.get(op.target)
    if (!target) {
      refuse(op, 'the target is no open Issue or unfiled row of the project')
      continue
    }
    if (target.gate) {
      refuse(op, 'a gate row is never changed')
      continue
    }
    if (op.kind === 'edge_remove') {
      if (op.after !== input.event.subject && op.target !== input.event.subject) {
        refuse(op, 'the edge is neither behind the subject nor the subject its own')
      } else if (waiting && target.kind === 'row') {
        refuse(op, 'a plan row is a stated edge: it is freed on a replan event alone')
      } else if (waiting && !target.inferred?.has(op.after)) {
        refuse(op, 'a stated edge is freed on a replan event alone: this one was not inferred by the factory')
      } else if (target.kind === 'row') {
        if (!(target.after ?? []).some((entry) => entry === op.after || entry.endsWith(`:${op.after}`))) {
          refuse(op, 'the row has no such after entry')
          continue
        }
        out.rowEdits.push({ id: op.id, kind: 'edge_remove', row: op.target, after: op.after, proof: op.proof })
      } else if (!isIssueId(op.after)) {
        refuse(op, 'an Issue waits for Issues; the blocker is no Issue id')
      } else {
        out.edges.push({ id: op.id, issue: op.target, after: op.after, proof: op.proof })
      }
      continue
    }
    if (input.subjectPrio === null) refuse(op, 'the caller sent no priority of the subject')
    else if (prioTargets.has(op.target)) refuse(op, 'one prio per target')
    else if (target.kind === 'issue' && !UNSTARTED.has(target.state ?? '')) refuse(op, 'a lead has started it')
    else if (op.prio > input.subjectPrio) refuse(op, `above the subject's own priority ${input.subjectPrio}`)
    else if (op.prio <= target.prio) refuse(op, `it does not raise the priority ${target.prio}`)
    else {
      prioTargets.add(op.target)
      if (target.kind === 'row') {
        out.rowEdits.push({
          id: op.id,
          kind: 'prio',
          row: op.target,
          from: target.prio,
          value: op.prio,
          proof: op.proof,
        })
      } else {
        out.prios.push({ id: op.id, issue: op.target, from: target.prio, value: op.prio, proof: op.proof })
      }
    }
  }
  return out
}

/**
 * The ops of an Issue that waits, which change the Issue itself: its own `steward` key, its seat, its being a duplicate. The
 * subject alone, only while no lead has started it, one of each kind, and a joined Issue takes no other change.
 */
function checkOwn(
  op: Extract<PlanOp, { kind: 'amend' | 'seat' | 'join' }>,
  input: { event: Pick<PlanEvent, 'subject'>; members: ReadonlyMap<string, Member> },
  out: CheckedPlan,
  refuse: (op: PlanOp, why: string) => void,
): void {
  const subject = input.members.get(input.event.subject)
  if (op.target !== input.event.subject) return refuse(op, 'this op changes the subject alone')
  if (subject?.kind !== 'issue') return refuse(op, 'the subject is no open Issue of the project')
  if (subject.gate) return refuse(op, 'a gate row is never changed')
  if (!UNSTARTED.has(subject.state ?? ''))
    return refuse(op, 'a lead has started it: no amendment reaches a working lead')
  if (out.joins.length > 0) return refuse(op, 'the subject is dropped as a duplicate: nothing else changes on it')
  if (op.kind === 'amend') {
    if (out.amends.length > 0) return refuse(op, 'one amend per Issue')
    out.amends.push({ id: op.id, issue: op.target, text: op.text, proof: op.proof })
    return
  }
  if (op.kind === 'seat') {
    if (subject.statedSeat)
      return refuse(op, 'its filer, the owner or the orchestrator stated a seat: it is not changed')
    if (out.seats.length > 0) return refuse(op, 'one seat per Issue')
    out.seats.push({ id: op.id, issue: op.target, tier: op.tier, effort: op.effort, why: op.why })
    return
  }
  const into = input.members.get(op.into)
  if (op.into === op.target) return refuse(op, 'an Issue is no duplicate of itself')
  if (into?.kind !== 'issue' || !isIssueId(op.into))
    return refuse(op, 'the Issue it joins is no open Issue of the project')
  if ((subject.dependents ?? 0) > 0) return refuse(op, 'Issues wait behind it: it is not dropped')
  out.joins.push({ id: op.id, issue: op.target, into: op.into, proof: op.proof })
}

/** A proof in one line, for a note: `path:line "quote"`, or the quote alone. */
export function proofText(proof: PlanProof): string {
  const at = proof.path ? `${proof.path}${proof.line === null ? '' : `:${proof.line}`}` : ''
  const quote = proof.quote ? `"${proof.quote.replaceAll(/\s+/g, ' ').trim()}"` : ''
  return [at, quote].filter(Boolean).join(' ') || 'no proof stated'
}

/** The note on a freed Issue: what the steward did, for what, and the proof it quotes. */
export function edgeNote(input: { event: PlanEvent; reason: string; proof: PlanProof }): string {
  return `the plan steward took the edge out (${input.event.kind} ${input.event.subject}): ${input.reason}\nproof: ${proofText(input.proof)}`
}

export function prioNote(input: { event: PlanEvent; op: IssuePrioOp; reason: string }): string {
  return `the plan steward raised the priority from ${input.op.from} to ${input.op.value} (${input.event.kind} ${input.event.subject}): ${input.reason}\nproof: ${proofText(input.op.proof)}`
}

/** The reason on the amend of the `steward` key: what the plan steward added, and the proof it quotes. */
export function amendReason(input: { reason: string; proof: PlanProof }): string {
  return `the plan steward added to the facts (issue_waiting): ${input.reason}\nproof: ${proofText(input.proof)}`.slice(
    0,
    1_900,
  )
}

/** The note on the Issue a duplicate was dropped for: the duplicate's own words, and the proof of the likeness. */
export function joinNote(input: {
  duplicate: string
  title: string
  words: string
  reason: string
  proof: PlanProof
}): string {
  return [
    `the plan steward closed ${input.duplicate} as a duplicate of this Issue (issue_waiting): ${input.reason}`,
    `proof: ${proofText(input.proof)}`,
    `its title: ${input.title}`,
    `its words:\n${input.words}`,
  ].join('\n')
}

/** The reason an Issue was dropped for being a duplicate: it names the other. */
export const joinReason = (into: string, reason: string): string =>
  `duplicate of ${into}: ${reason}; the plan steward noted its words on ${into}`.slice(0, 1_900)

/** One edit of the plan file as the Issue's facts hold it: the row, the change, the proof. */
export function rowEditText(edit: RowEdit, event: PlanEvent): string {
  const change =
    edit.kind === 'edge_remove'
      ? `row ${edit.row}: take \`${edit.after}\` out of its \`after\``
      : `row ${edit.row}: set \`prio\` from ${edit.from} to ${edit.value}`
  return `- ${change}\n  event: ${event.kind} ${event.subject}\n  proof: ${proofText(edit.proof)}`
}

/** The first note of the plan-edit Issue: what it is, and the edits. Later edits reach the open Issue as notes. */
export function planEditFacts(project: string, edits: readonly string[]): string {
  return [
    `Plan steward edit of ${project}'s docs/plan.yaml. Make exactly these edits, nothing else, and ship them through the project's ship path.`,
    'It owes no Spec and waits for no verdict: it changes one file. The rows named here are not filed yet; the proof lines are what the steward read.',
    ...edits,
  ].join('\n')
}
