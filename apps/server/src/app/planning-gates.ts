import { whenWords } from '@software-factory/contract'
import {
  checkDue,
  type GatePort,
  type GatePorts,
  type GateKind,
  isOpen,
  outcomeOf,
  type PackageRegistry,
  passes,
  type Reading,
  releaseRef,
} from '../domains/planning/gates.ts'
import { gateRef } from '../kernel/gate-ref.ts'
import type { PlanningGate } from '../domains/planning/plan-tables.ts'
import { projectOf } from '../domains/planning/sync.ts'
import type { ReviewPort } from '../domains/work/reviews.ts'
import type { Clock } from '../kernel/clock.ts'
import type { OwnerActor } from '../kernel/events.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { throwIfStopping } from '../kernel/pass-stop.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { digest } from './checkpoints.ts'
import { recordIn } from './issues.ts'
import type { PlanningDeps, PlanningError } from './planning-deps.ts'

/** The `date` port: the clock. It reads nothing outside the process. */
const dateGatePort = (clock: Clock): GatePort => ({
  async check() {
    return ok({ kind: 'date', now: clock.now() })
  },
})

/** The `owner` port: the clock, which ends a gate with a default once its date has passed. His answer is `answerGate`. */
const ownerGatePort = (clock: Clock): GatePort => ({
  async check() {
    return ok({ kind: 'owner', now: clock.now() })
  },
})

/** The `pr` port: the reader `defer --review` uses (`gh pr view`, `glab mr view`). Reads only. */
export const prGatePort = (review: ReviewPort): GatePort => ({
  async check({ gate, where }) {
    const looked = await review.look({ cwd: where.cwd, ref: gate.ref, work: where.work })
    if (!looked.ok) return looked
    const { state, decision } = looked.value
    return ok({ kind: 'pr', state, approved: decision === 'approved' })
  },
})

/** The `release` port: the package registry, read once per package in a pass however many gates name it. Reads only. */
export function releaseGatePort(registry: PackageRegistry, clock: Clock): GatePort {
  const forPass = (): GatePort => {
    const reads = new Map<string, ReturnType<PackageRegistry['versions']>>()
    return {
      async check({ gate }) {
        const wanted = releaseRef(gate.ref)
        if (!wanted) return err(portError('unreadable', 'not a <package>@<range> reference'))
        let read = reads.get(wanted.name)
        if (!read) {
          read = registry.versions(wanted.name)
          reads.set(wanted.name, read)
        }
        const versions = await read
        return versions.ok ? ok({ kind: 'release', versions: versions.value, now: clock.now() }) : versions
      },
    }
  }
  return { check: (input) => forPass().check(input), forPass }
}

/** What the row said an answer does, as one line of the lead's note; none for an answer the row did not name. */
const effectOf = (gate: PlanningGate, answer: string | null): string[] =>
  (gate.answers ?? []).filter((option) => option.answer === answer).map((option) => `It does: ${option.does}`)

/** What the lead reads of a default taken for the owner. */
const defaultedText = (gate: PlanningGate): string =>
  [
    `The owner did not answer ${gateRef(gate.id)} by ${gate.due ? whenWords(gate.due) : 'its date'}, so the factory took its default for the owner.`,
    `Question: ${gate.ref}`,
    `Answer: ${gate.defaultAnswer}`,
    ...effectOf(gate, gate.defaultAnswer),
    'The owner can still overrule it.',
  ].join('\n')

export interface GateAnswered {
  gate: string
  issue: IssueId
  answer: string
  /** `replayed`: this caller had given this answer already */
  result: 'answered' | 'replayed'
  /** the answer this one takes the place of: the default, or the orchestrator's; null for a gate still open */
  replaced: string | null
}

/** The terms of an owner gate as they were put to him: an answer written for other terms is not taken. */
export const gateDigest = (gate: PlanningGate): string =>
  digest(JSON.stringify([gate.ref, gate.answers ?? [], gate.defaultAnswer, gate.due?.toISOString() ?? null]))

/**
 * The owner's answer to an owner gate, recorded under the caller's own actor and noted on the Issue for its lead; the
 * Issue is a candidate again at the next admission. A default taken for him can be overruled, and so can the
 * orchestrator's answer by the owner; the owner's own answer stands.
 */
export async function answerGate(
  deps: PlanningDeps,
  input: { gate: number; answer: string; note?: string | undefined; actor: OwnerActor; form?: string },
): Promise<Result<GateAnswered, PlanningError | PortError>> {
  const name = gateRef(input.gate)
  return deps.uow.run<GateAnswered, PlanningError>(async ({ planning, work, reads }) => {
    const gate = (await planning.gates()).find((g) => g.id === input.gate && g.kind === 'owner')
    if (!gate) return err({ kind: 'unknown_gate', gate: name })
    const issue = gate.issue as IssueId
    const answered: GateAnswered = {
      gate: name,
      issue,
      answer: input.answer,
      result: 'answered',
      replaced: gate.outcome ?? null,
    }
    if (gate.answeredBy === input.actor && gate.outcome === input.answer) {
      return ok({ ...answered, result: 'replayed', replaced: null })
    }
    if ((await reads.statesOf([issue])).get(issue) === 'closed') return err({ kind: 'issue_closed', issue })
    if (input.form !== undefined && input.form !== gateDigest(gate)) {
      return err({ kind: 'refused', detail: 'the question was asked again since' })
    }
    const at = deps.clock.now()
    const note = input.note ?? null
    if (!(await planning.answerGate({ id: gate.id, answer: input.answer, note, by: input.actor, at }))) {
      return err({
        kind: 'refused',
        detail: `${name} was answered by the ${gate.answeredBy ?? 'owner'}: "${gate.outcome ?? ''}". File the change as a note on Issue ${issueNumber(issue)}`,
      })
    }
    const told = await recordIn(work, deps, {
      issueId: issue,
      key: key('gate', 'answer', gate.id, input.actor, at.toISOString()),
      event: {
        kind: 'noted',
        payload: {
          text: [
            `${name} is answered.`,
            `Question: ${gate.ref}`,
            `Answer: ${input.answer}`,
            ...effectOf(gate, input.answer),
            ...(note ? [`Note: ${note}`] : []),
            ...(gate.outcome ? [`It replaces "${gate.outcome}", which the ${gate.answeredBy} gave.`] : []),
          ].join('\n'),
        },
        actor: input.actor,
      },
    })
    if (!told.ok) {
      return told.error.kind === 'version_conflict'
        ? err({ kind: 'version_conflict', issue })
        : err({ kind: 'refused', detail: JSON.stringify(told.error) })
    }
    return ok(answered)
  })
}

export interface GatesPass {
  /** gates looked at through a port */
  checked: number
  /** gates this pass found passed */
  passed: { issue: IssueId; kind: GateKind; ref: string }[]
  errors: string[]
}

type Look = { gate: PlanningGate; read: Result<Reading, PortError> }

/**
 * The gates step of the planning pass. The open gates of the Issues that are not closed are read in one transaction; each
 * one due (`checkDue`) is looked at through its kind's port with no transaction open; then the looks are recorded in a new
 * one that reads every gate again, so a gate another pass passed meanwhile, or a replay of this one, records nothing
 * twice. A port that fails is an entry in `errors` and leaves the gate closed, looked at now (the next look is
 * `GATE_CHECK_MS` on). A date that has not come is recorded as nothing: the clock ends it.
 */
export async function checkGates(deps: PlanningDeps & { gates?: GatePorts }): Promise<Result<GatesPass, PortError>> {
  const ports: GatePorts = { date: dateGatePort(deps.clock), owner: ownerGatePort(deps.clock), ...deps.gates }
  const read = await deps.uow.run(async ({ planning, reads }) =>
    ok({ gates: await planning.gates(), open: await reads.open(), projects: await planning.projects() }),
  )
  if (!read.ok) return read
  const repoOf = new Map(read.value.open.map((issue) => [issue.id as string, issue.repo]))
  const now = deps.clock.now()
  const due = read.value.gates.filter((gate) => isOpen(gate) && repoOf.has(gate.issue) && checkDue(gate, now))

  const pass: GatesPass = { checked: 0, passed: [], errors: [] }
  const looks: Look[] = []
  const opened: GatePorts = {}
  for (const gate of due) {
    throwIfStopping()
    const port = (opened[gate.kind] ??= ports[gate.kind]?.forPass?.() ?? ports[gate.kind])
    if (!port) continue
    const repo = repoOf.get(gate.issue) as string
    const project = projectOf(read.value.projects, repo)
    const cwd = project?.repo ?? (repo.startsWith('/') ? repo : null)
    const work = project ? project.source !== 'file' || project.project.work : false
    const read1 = await port.check({ gate, where: { cwd, work } })
    pass.checked++
    if (!read1.ok) pass.errors.push(`gate ${gate.issue} ${gate.kind} ${gate.ref}: ${read1.error.detail}`.slice(0, 300))
    looks.push({ gate, read: read1 })
  }
  if (looks.length === 0) return ok(pass)

  const recorded = await deps.uow.run(async ({ planning, work }) => {
    const passed: GatesPass['passed'] = []
    const stored = await planning.gates()
    for (const { gate, read: reading } of looks) {
      const current = stored.find((g) => g.issue === gate.issue && g.kind === gate.kind && g.ref === gate.ref)
      if (!current || !isOpen(current)) continue
      const done = reading.ok && passes(current, reading.value)
      // a date that has not come needs no record: the queue reads its time from the gate
      if ((gate.kind === 'date' || gate.kind === 'owner') && !done) continue
      if (gate.kind === 'owner') {
        // an answer given meanwhile wins: the default is taken only on a gate still open
        if (!(await planning.defaultGate({ id: current.id, at: now }))) continue
        const told = await recordIn(work, deps, {
          issueId: gate.issue as IssueId,
          key: key('gate', 'default', current.id),
          event: { kind: 'noted', payload: { text: defaultedText(current) }, actor: 'factory' },
        })
        if (!told.ok) return err(portError('refused', JSON.stringify(told.error)))
        passed.push({ issue: gate.issue as IssueId, kind: gate.kind, ref: gate.ref })
        continue
      }
      await planning.markGate({
        issue: gate.issue as IssueId,
        kind: gate.kind,
        ref: gate.ref,
        checkedAt: now,
        ...(done ? { passedAt: now } : {}),
        ...(done && reading.ok ? { outcome: outcomeOf(current, reading.value) ?? undefined } : {}),
      })
      if (done) passed.push({ issue: gate.issue as IssueId, kind: gate.kind, ref: gate.ref })
    }
    return ok(passed)
  })
  if (!recorded.ok) return recorded
  pass.passed = recorded.value
  return ok(pass)
}
