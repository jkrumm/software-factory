import { CheckoutPath, PlanAnswer, type PlanRequest } from '@software-factory/contract'
import type { CallPolicy } from '../../domains/planning/calls.ts'
import {
  callSubjectOf,
  checkPlanOps,
  type Member,
  PLAN_STEWARD,
  PLAN_STEWARD_WAIT_MS,
  type PlanEvent,
} from '../../domains/planning/plan-steward.ts'
import { rowSheet, type PlanRow } from '../../domains/planning/plan.ts'
import type { StoppedHead } from '../../domains/planning/ports.ts'
import { stalledReplanProjects } from '../../domains/planning/replan.ts'
import { projectOf, type StoredProject } from '../../domains/planning/sync.ts'
import { AGW_CALL_LEASE_MS, type AgwPort } from '../../kernel/agw.ts'
import type { Clock } from '../../kernel/clock.ts'
import type { IssueId } from '../../kernel/ids.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import { sheetText } from '../../kernel/sheet.ts'
import { WORKFLOWS } from '../../kernel/workflows.ts'
import { applyChecked, type Applied } from '../planning-steward.ts'
import type { PlanningDeps } from '../planning-deps.ts'
import { planViews } from '../planning-pass.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { type Claimed, claimRound } from './claim.ts'
import type { LoopReads, LoopStore } from './stores.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

export type PlanStewardStores = { loops: LoopStore; loopReads: LoopReads }

export interface PlanStewardDeps {
  uow: UnitOfWork<PlanStewardStores>
  clock: Clock
  agw: AgwPort
  /** planning's use cases: `removeAfter`, `setPrio`, the plan-edit Issue and the reads of the chain */
  planning: PlanningDeps
  /** a failed call of an event is asked again this long on */
  retryMs: number
  /** lets the runner know the loop changed an Issue (the loop guard keeps it from firing the loop again) */
  changed(): void
}

export interface PlanStewardPass {
  /** events found: a stopped or waiting head with work behind it, a held row */
  looked: number
  asked: number
  /** edges taken out between Issues */
  freed: number
  /** priorities raised */
  raised: number
  /** edits of a plan file handed to a plan-edit Issue */
  edits: number
  /** ops kept with the call, applied by no one: every op that is no `edge_remove` or `prio` */
  unapplied: number
  /** ops the check refused (a gate row, a target that is no member, a prio that does not raise) */
  refused: number
  problems: string[]
}

/** Events asked about in one pass: a call is a model run with a shell. */
const ASK_LIMIT = 3
const LISTED = 20
type Out<T> = Promise<Result<T, PortError>>

const policyOf = (deps: PlanStewardDeps): CallPolicy => ({
  maxRounds: WORKFLOWS.plan.retry.tries,
  retryMs: deps.retryMs,
  leaseMs: AGW_CALL_LEASE_MS,
})

/** An event of one project, with what its request needs of the subject. */
interface Candidate {
  project: StoredProject
  event: PlanEvent
  /** an Issue or a plan row of the project */
  subject: { kind: 'issue'; id: IssueId } | { kind: 'row'; key: string }
}

const hours = (ms: number): string => `${Math.round(ms / 360_000) / 10} h`

function heldText(held: {
  issues: readonly { issue: string; after: readonly string[] }[]
  rows: readonly { row: string; after: readonly string[] }[]
}): string[] {
  const lines = [
    ...held.issues
      .slice(0, LISTED)
      .map((h) => `waiting issue: ${h.issue}, after ${h.after.join(', ') || 'nothing stored'}`),
    ...held.rows.slice(0, LISTED).map((h) => `waiting row: ${h.row}, after ${h.after.join(', ') || 'nothing stored'}`),
  ]
  const more = held.issues.length + held.rows.length - lines.length
  return more > 0 ? [...lines, `(${more} more not listed)`] : lines
}

/** The events the factory sees now, each once per project: heads that stopped, heads that wait, rows held. */
async function candidatesOf(deps: PlanStewardDeps, now: Date): Out<Candidate[]> {
  const read = await deps.planning.uow.run(async (stores) =>
    ok({
      projects: await stores.planning.projects(),
      views: await planViews(stores, now),
      owner: await stores.reads.ownerWaits(PLAN_STEWARD_WAIT_MS, now),
      timers: await stores.reads.longWaits(PLAN_STEWARD_WAIT_MS),
    }),
  )
  if (!read.ok) return read
  const heads = await deps.uow.run(async ({ loopReads }) => ok(await loopReads.stoppedHeads(now)))
  if (!heads.ok) return heads
  const { projects, views, owner, timers } = read.value
  const found: Candidate[] = []
  const issue = (project: StoredProject, id: string, kind: PlanEvent['kind'], version: string, detail: string) =>
    found.push({
      project,
      subject: { kind: 'issue', id: id as IssueId },
      event: { kind, subject: id, version, detail },
    })

  for (const head of heads.value) {
    const project = projectOf(projects, head.repo)
    if (project) issue(project, head.issue, head.kind, `v${head.version}`, stoppedText(head))
  }
  for (const wait of owner) {
    for (const project of stalledReplanProjects(wait, projects)) {
      const text = [
        `the head waits on the owner: ${wait.owner.kind} ${wait.owner.id}, ${JSON.stringify(wait.owner.title.slice(0, 200))}`,
        `since ${wait.since.toISOString()} (${hours(now.getTime() - wait.since.getTime())})`,
        ...heldText({ issues: wait.heldIssues, rows: wait.heldRows }),
      ]
      issue(project, wait.issue, 'head_waits', `w${wait.since.getTime()}`, text.join('\n'))
    }
  }
  for (const wait of timers) {
    const project = projectOf(projects, wait.repo)
    if (!project) continue
    const text = [
      `the head waits for a timer until ${wait.until}, since ${wait.since.toISOString()}`,
      ...heldText({ issues: wait.heldIssues, rows: [] }),
    ]
    issue(project, wait.issue, 'head_waits', `w${wait.since.getTime()}`, text.join('\n'))
  }
  for (const view of views) {
    const project = projects.find((p) => p.name === view.project)
    if (!project) continue
    for (const row of view.rows) {
      const first = row.heldBy[0]
      if (!first) continue
      const detail = [
        `row ${row.project}:${row.key} is held; after_needs shipped, and these closed without shipping:`,
        ...row.heldBy.map((by) => `${by.row} (${by.issue} closed ${by.outcome})`),
      ].join('\n')
      found.push({
        project,
        subject: { kind: 'row', key: row.key },
        event: { kind: 'row_held', subject: row.key, version: `h-${first.issue}-${first.outcome}`, detail },
      })
    }
  }
  const seen = new Set<string>()
  return ok(
    found.filter((c) => {
      const id = `${c.project.name}|${callSubjectOf(c.event)}`
      return seen.has(id) ? false : (seen.add(id), true)
    }),
  )
}

function stoppedText(head: StoppedHead): string {
  return [
    head.kind === 'issue_blocked' ? 'its lead reported it blocked' : 'it stalled a second time in one attempt',
    `cause: ${head.cause}, since ${head.since.toISOString()}`,
    ...(head.detail ? [`what was said: ${JSON.stringify(head.detail.slice(0, 1000))}`] : []),
    ...heldText({ issues: head.heldIssues, rows: head.heldRows }),
  ].join('\n')
}

/** What the project holds now: the members an op may name, with what the check needs of each, and the subject's priority. */
async function worldOf(
  deps: PlanStewardDeps,
  candidate: Candidate,
): Out<{ members: Map<string, Member>; subjectPrio: number; facts: string; notes: PlanRequest['notes'] }> {
  return deps.planning.uow.run(async (stores) => {
    const projects = await stores.planning.projects()
    const project = projects.find((p) => p.name === candidate.project.name) ?? candidate.project
    const views = await planViews(stores, deps.clock.now())
    const rows = views.find((v) => v.project === project.name)?.rows ?? []
    const plan = new Map((project.plan?.rows ?? []).map((row: PlanRow) => [row.key, row]))
    const gated = new Set(
      rows.flatMap((r) => (plan.get(r.key)?.checkpoint === 'gate' && r.issue ? [r.issue as string] : [])),
    )
    const prios = await stores.planning.prios()
    const members = new Map<string, Member>()
    for (const open of await stores.reads.open()) {
      if (projectOf(projects, open.repo)?.name !== project.name) continue
      members.set(open.id, {
        kind: 'issue',
        state: open.state,
        prio: prios.get(open.id) ?? 0,
        gate: gated.has(open.id),
      })
    }
    for (const status of rows) {
      const row = plan.get(status.key)
      if (status.issue !== null || !row) continue
      members.set(status.key, {
        kind: 'row',
        state: null,
        prio: row.prio ?? 0,
        gate: row.checkpoint === 'gate',
        after: row.after ?? [],
      })
    }
    if (candidate.subject.kind === 'row') {
      const row = plan.get(candidate.subject.key)
      return ok({
        members,
        subjectPrio: row?.prio ?? 0,
        facts: row ? sheetText(rowSheet(row)) : '',
        notes: [],
      })
    }
    const history = await stores.work.history(candidate.subject.id)
    const filed = history?.find((record) => record.kind === 'filed')
    const title = (filed?.payload as { title?: unknown } | undefined)?.title
    const noted = (history ?? []).flatMap((record) => {
      const text = (record.payload as { text?: unknown } | null)?.text
      return record.kind === 'noted' && typeof text === 'string' ? [{ at: record.at.toISOString(), text }] : []
    })
    const [first, ...rest] = noted
    return ok({
      members,
      subjectPrio: prios.get(candidate.subject.id) ?? 0,
      facts: [typeof title === 'string' ? title : '', first?.text ?? ''].filter(Boolean).join('\n\n'),
      notes: rest.slice(-100),
    })
  })
}

async function requestOf(deps: PlanStewardDeps, candidate: Candidate): Out<PlanRequest | string> {
  const world = await worldOf(deps, candidate)
  if (!world.ok) return world
  const checkout = CheckoutPath.safeParse(candidate.project.repo)
  if (!checkout.success) return ok(`the checkout of ${candidate.project.name} is no path the workflow takes`)
  const { members, subjectPrio, facts, notes } = world.value
  return ok({
    project: candidate.project.name,
    checkout: checkout.data,
    event: { ...candidate.event, detail: scrub(candidate.event.detail).slice(0, 8_000) },
    members: [...members.keys()].slice(0, 1_000),
    prio: subjectPrio,
    facts: scrub(facts).slice(0, 60_000),
    notes: notes.map((n) => ({ at: n.at.slice(0, 40), text: scrub(n.text).slice(0, 20_000) })),
  })
}

/** Applies the stored or fresh answer: the check against what the project holds now, then each op it let through. */
async function applyAnswer(
  deps: PlanStewardDeps,
  candidate: Candidate,
  call: { key: string },
  answer: PlanAnswer,
  pass: PlanStewardPass,
): Promise<void> {
  const world = await worldOf(deps, candidate)
  if (!world.ok) {
    pass.problems.push(`${candidate.event.subject}: ${world.error.detail}`)
    return
  }
  const checked = checkPlanOps({
    answer,
    event: candidate.event,
    members: world.value.members,
    subjectPrio: world.value.subjectPrio,
  })
  const applied = await applyChecked(deps.planning, {
    project: candidate.project,
    call: call.key,
    event: candidate.event,
    reason: answer.reason,
    checked,
  })
  if (!applied.ok) {
    pass.problems.push(`${candidate.event.subject}: ${applied.error.detail}`)
    return
  }
  const done: Applied = applied.value
  pass.freed += done.freed.length
  pass.raised += done.raised.length
  pass.edits += done.edits
  pass.unapplied += checked.unapplied.length
  pass.refused += checked.refused.length
  pass.problems.push(...done.failed.map((why) => `${candidate.event.subject}: ${why}`))
  const recorded = await deps.uow.run(async ({ loops }) => {
    await loops.recordApplied(call.key, {
      ...done,
      refused: checked.refused,
      unapplied: checked.unapplied.map((op) => ({ id: op.id, kind: op.kind, target: op.target })),
    })
    return ok(undefined)
  })
  if (!recorded.ok) pass.problems.push(`${candidate.event.subject}: ${recorded.error.detail}`)
}

async function stewardEvent(deps: PlanStewardDeps, candidate: Candidate, pass: PlanStewardPass): Promise<void> {
  const { project, event } = candidate
  const now = deps.clock.now()
  const claimed = await deps.uow.run<Claimed, never>(async (stores) =>
    ok(
      await claimRound(stores, {
        loop: PLAN_STEWARD,
        scope: project.name,
        subject: callSubjectOf(event),
        now,
        policy: policyOf(deps),
        keyFor: (round) => WORKFLOWS.plan.key(project.name, event.kind, event.subject, event.version, round),
      }),
    ),
  )
  if (!claimed.ok) {
    pass.problems.push(`${event.subject}: ${claimed.error.detail}`)
    return
  }
  const plan = claimed.value
  // A replayed pass acts on the stored answer once: a call whose answer was applied is left as it is.
  if (plan.kind === 'answered') {
    if (plan.row.applied !== null) return
    const stored = PlanAnswer.safeParse(plan.row.answer)
    if (stored.success) await applyAnswer(deps, candidate, plan.row, stored.data, pass)
    else pass.problems.push(`${event.subject}: the stored answer of ${plan.row.key} does not parse`)
    return
  }
  // In flight, backing off or out of rounds: nothing until the lease or the retry window passes.
  if (plan.kind !== 'claimed') return

  const finish = (outcome: 'answered' | 'failed', answer: unknown, detail: string) =>
    deps.uow.run(async ({ loops }) => {
      await loops.finishCall(plan.key, { outcome, answer, detail: detail.slice(0, 500), at: deps.clock.now() })
      return ok(undefined)
    })
  const request = await requestOf(deps, candidate)
  if (!request.ok || typeof request.value === 'string') {
    await finish('failed', null, request.ok ? String(request.value) : request.error.detail)
    pass.problems.push(
      `${event.subject}: no request: ${request.ok ? String(request.value) : request.error.detail}`.slice(0, 300),
    )
    return
  }
  pass.asked++
  const answered = await deps.agw.run('plan', request.value, plan.key)
  if (!answered.ok) {
    await finish('failed', null, `${answered.error.kind}: ${answered.error.detail}`)
    pass.problems.push(`${event.subject}: ${answered.error.kind}: ${answered.error.detail}`.slice(0, 300))
    return
  }
  const recorded = await finish('answered', answered.value, answered.value.reason)
  if (!recorded.ok) {
    pass.problems.push(`${event.subject}: ${recorded.error.detail}`)
    return
  }
  await applyAnswer(deps, candidate, { key: plan.key }, answered.value, pass)
}

/**
 * One pass of the plan steward over the events of the plan: a head that was reported blocked or stalled twice in one attempt, a
 * head that has waited two hours on an Errand, a Decision or a timer, a row held behind a row that closed without shipping, each
 * with work behind it. For each, `factory-plan` is asked once (the key is project, event, subject and version) and the answer's
 * `edge_remove` and `prio` ops are applied by the rules of `checkPlanOps`; every other op stays stored with the call.
 */
export async function planStewardPass(deps: PlanStewardDeps): Out<PlanStewardPass> {
  const pass: PlanStewardPass = {
    looked: 0,
    asked: 0,
    freed: 0,
    raised: 0,
    edits: 0,
    unapplied: 0,
    refused: 0,
    problems: [],
  }
  const candidates = await candidatesOf(deps, deps.clock.now())
  if (!candidates.ok) return candidates
  for (const candidate of candidates.value) {
    pass.looked++
    if (pass.asked >= ASK_LIMIT) break
    await stewardEvent(deps, candidate, pass)
  }
  if (pass.freed + pass.raised + pass.edits > 0) deps.changed()
  return ok(pass)
}

const summary = (pass: PlanStewardPass): string =>
  `looked at ${pass.looked} event(s); asked ${pass.asked}, freed ${pass.freed}, raised ${pass.raised}, plan edits ${pass.edits}, unapplied ${pass.unapplied}, refused ${pass.refused}${pass.problems.length ? `; ${pass.problems.length} problem(s): ${pass.problems.slice(0, 3).join(' | ')}` : ''}`

/** The plan steward loop: its cadence, and that a change kicks it. */
export const PLAN_STEWARD_LOOP = declareLoop({ name: PLAN_STEWARD, onChange: true, leastMs: 60_000 })

/** Frees what waits behind a stopped head and files the plan edits the server cannot make. Kicked by a change; its own change does not kick it again. */
export const planStewardLoop = (wiring: LoopWiring, deps: PlanStewardDeps): LoopSpec =>
  passLoop(wiring, {
    loop: PLAN_STEWARD_LOOP,
    pass: () => planStewardPass(deps),
    problems: (pass) => pass.problems,
    summary,
    active: (pass) => pass.asked > 0,
  })
