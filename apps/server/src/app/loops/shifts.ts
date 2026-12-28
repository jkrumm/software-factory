import { MEMBER_NAMES, type MemberName } from '../../kernel/events.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import type { ShiftPass } from '../team-shifts.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring, type Problem } from './runner.ts'

/**
 * The shift runner's beat: a pause ends a running shift on its next pass, so it never waits longer than this. One pass per
 * member may be in flight: a pass held by one member leaves the next beat free for the others.
 */
export const SHIFTS_LOOP = declareLoop({ name: 'shifts', fixedMs: 10_000, maxPasses: MEMBER_NAMES.length })

export interface ShiftsLoopDeps {
  /** the members this server runs (`FACTORY_TEAM`) */
  members: readonly MemberName[]
  /** `teamShifts().pass` */
  pass(member: MemberName): Promise<Result<ShiftPass, PortError>>
}

type MemberPass = { member: MemberName; pass: ShiftPass }

const wordOf = ({ member, pass }: MemberPass): string =>
  'shift' in pass && pass.shift !== null ? `${member} ${pass.did} ${pass.shift}` : `${member} ${pass.did}`

/**
 * One shift pass of every member side by side. A member whose last pass has not ended (a start, a line held while the owner
 * types) is left out of this one: it never runs twice at once, and it never delays another member's pause.
 */
export function shiftsLoop(wiring: LoopWiring, deps: ShiftsLoopDeps): LoopSpec {
  const inFlight = new Set<MemberName>()
  const passOf = async (member: MemberName) => {
    inFlight.add(member)
    try {
      return { member, result: await deps.pass(member) }
    } finally {
      inFlight.delete(member)
    }
  }
  return passLoop(wiring, {
    loop: SHIFTS_LOOP,
    pass: async () => {
      const passes = await Promise.all(deps.members.filter((member) => !inFlight.has(member)).map(passOf))
      const done: MemberPass[] = []
      for (const { member, result } of passes) {
        if (!result.ok) return result
        done.push({ member, pass: result.value })
      }
      return ok(done)
    },
    active: (done) => done.some(({ pass }) => pass.did !== 'idle' && pass.did !== 'running'),
    problems: (done) =>
      done.flatMap(({ member, pass }): Problem[] =>
        pass.did !== 'waiting'
          ? []
          : [
              {
                level: pass.failed ? 'error' : 'warn',
                code: pass.failed ? 'shift_session' : 'shift_waiting',
                line: `${member} waits: ${pass.why}`,
              },
            ],
      ),
    summary: (done) => done.map(wordOf).join(', '),
  })
}
