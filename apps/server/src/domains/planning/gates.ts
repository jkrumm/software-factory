import { notBeforeMs } from '@software-factory/contract'
import type { PortError, Result } from '../../kernel/result.ts'
import type { GateKind, PlanningGate } from './plan-tables.ts'

/**
 * A gate is a wait on something outside the chain: a date, a pull request's review, a release, the owner's answer. The
 * list of kinds is closed and a gate holds no shell command, so a plan row can never make the server run one. A gate
 * holds its Issue out of the queue until the planning pass has read it through its port and found it passed.
 */
export type { GateKind } from './plan-tables.ts'

/** What a gate is, as the queue reads it: its kind, what it names, and when the pass last looked. */
export type OpenGate = Pick<PlanningGate, 'kind' | 'ref' | 'checkedAt' | 'passedAt'>

/** What a port read of the world for one gate. Each kind has its own reading; `release` and `owner` join it with their rows. */
export type Reading =
  | { kind: 'date'; now: Date }
  | { kind: 'pr'; state: 'open' | 'merged' | 'closed'; approved: boolean }

/** Where a gate's Issue lives, for a port that has to look in its repo. */
export interface GateWhere {
  /** the repo's checkout; null when no project names it */
  cwd: string | null
  /** a work repo: its account is not the owner's */
  work: boolean
}

/**
 * The one reading of the world a kind needs. A call may fail and carries a process timeout of its own; the pass calls it
 * with no transaction open, and a failure leaves the gate closed.
 */
export interface GatePort {
  check(input: { gate: PlanningGate; where: GateWhere }): Promise<Result<Reading, PortError>>
}

/** The ports by kind. A kind with no port is never checked: its gate stays closed (`release` and `owner` register theirs later). */
export type GatePorts = Partial<Record<GateKind, GatePort>>

/** A gate that waits on the world outside the factory is looked at this often, never in every pass. */
export const GATE_CHECK_MS = 15 * 60_000

/** Whether a reading ends the gate. Pure: the same gate and reading give the same answer; a reading of another kind never does. */
export function passes(gate: Pick<PlanningGate, 'kind' | 'ref'>, reading: Reading): boolean {
  if (reading.kind !== gate.kind) return false
  switch (reading.kind) {
    case 'date': {
      const at = notBeforeMs(gate.ref)
      return !Number.isNaN(at) && reading.now.getTime() >= at
    }
    case 'pr':
      return reading.state !== 'open' || reading.approved
  }
}

/** A gate the pass has not yet passed. */
export const isOpen = (gate: Pick<PlanningGate, 'passedAt'>): boolean => gate.passedAt === null

/** Whether the pass looks at this gate now: a date costs nothing to read, every other kind waits `GATE_CHECK_MS` since its last look. */
export function checkDue(gate: Pick<PlanningGate, 'kind' | 'checkedAt'>, now: Date): boolean {
  if (gate.kind === 'date' || gate.checkedAt === null) return true
  return now.getTime() - gate.checkedAt.getTime() >= GATE_CHECK_MS
}

/** When the pass looks at this gate next: a date's own time, any other kind's last look plus `GATE_CHECK_MS`, and now for one never looked at (never before `now`). */
export function nextCheck(gate: Pick<PlanningGate, 'kind' | 'ref' | 'checkedAt'>, now: Date): Date {
  if (gate.kind === 'date') {
    const at = notBeforeMs(gate.ref)
    return new Date(Number.isNaN(at) ? now.getTime() : Math.max(at, now.getTime()))
  }
  return new Date(
    gate.checkedAt === null ? now.getTime() : Math.max(now.getTime(), gate.checkedAt.getTime() + GATE_CHECK_MS),
  )
}
