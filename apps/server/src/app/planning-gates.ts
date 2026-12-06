import {
  checkDue,
  type GatePort,
  type GatePorts,
  type GateKind,
  isOpen,
  passes,
  type Reading,
} from '../domains/planning/gates.ts'
import type { PlanningGate } from '../domains/planning/plan-tables.ts'
import { projectOf } from '../domains/planning/sync.ts'
import type { ReviewPort } from '../domains/work/reviews.ts'
import type { Clock } from '../kernel/clock.ts'
import type { IssueId } from '../kernel/ids.ts'
import { throwIfStopping } from '../kernel/pass-stop.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps } from './planning-deps.ts'

/** The `date` port: the clock. It reads nothing outside the process. */
const dateGatePort = (clock: Clock): GatePort => ({
  async check() {
    return ok({ kind: 'date', now: clock.now() })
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
  const ports: GatePorts = { date: dateGatePort(deps.clock), ...deps.gates }
  const read = await deps.uow.run(async ({ planning, reads }) =>
    ok({ gates: await planning.gates(), open: await reads.open(), projects: await planning.projects() }),
  )
  if (!read.ok) return read
  const repoOf = new Map(read.value.open.map((issue) => [issue.id as string, issue.repo]))
  const now = deps.clock.now()
  const due = read.value.gates.filter((gate) => isOpen(gate) && repoOf.has(gate.issue) && checkDue(gate, now))

  const pass: GatesPass = { checked: 0, passed: [], errors: [] }
  const looks: Look[] = []
  for (const gate of due) {
    throwIfStopping()
    const port = ports[gate.kind]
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

  const recorded = await deps.uow.run(async ({ planning }) => {
    const passed: GatesPass['passed'] = []
    const stored = await planning.gates()
    for (const { gate, read: reading } of looks) {
      const current = stored.find((g) => g.issue === gate.issue && g.kind === gate.kind && g.ref === gate.ref)
      if (!current || !isOpen(current)) continue
      const done = reading.ok && passes(current, reading.value)
      // a date that has not come needs no record: the queue reads its time from the gate
      if (gate.kind === 'date' && !done) continue
      await planning.markGate({
        issue: gate.issue as IssueId,
        kind: gate.kind,
        ref: gate.ref,
        checkedAt: now,
        ...(done ? { passedAt: now } : {}),
      })
      if (done) passed.push({ issue: gate.issue as IssueId, kind: gate.kind, ref: gate.ref })
    }
    return ok(passed)
  })
  if (!recorded.ok) return recorded
  pass.passed = recorded.value
  return ok(pass)
}
