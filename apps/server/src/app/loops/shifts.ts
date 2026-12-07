import type { MemberName } from '../../kernel/events.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import type { ShiftPass } from '../team-shifts.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

/** The shift runner's beat: a pause ends a running shift on its next pass, so it never waits longer than this. */
export const SHIFTS_LOOP = declareLoop({ name: 'shifts', fixedMs: 10_000 })

export interface ShiftsLoopDeps {
  /** the members this server runs (`FACTORY_TEAM`) */
  members: readonly MemberName[]
  /** `teamShifts().pass` */
  pass(member: MemberName): Promise<Result<ShiftPass, PortError>>
}

type MemberPass = { member: MemberName; pass: ShiftPass }

const wordOf = ({ member, pass }: MemberPass): string =>
  'shift' in pass && pass.shift !== null ? `${member} ${pass.did} ${pass.shift}` : `${member} ${pass.did}`

/** One shift pass of every member side by side: a start or a held line of one never delays the other's pause. */
export function shiftsLoop(wiring: LoopWiring, deps: ShiftsLoopDeps): LoopSpec {
  return passLoop(wiring, {
    loop: SHIFTS_LOOP,
    pass: async () => {
      const passes = await Promise.all(
        deps.members.map(async (member) => ({ member, result: await deps.pass(member) })),
      )
      const done: MemberPass[] = []
      for (const { member, result } of passes) {
        if (!result.ok) return result
        done.push({ member, pass: result.value })
      }
      return ok(done)
    },
    active: (done) => done.some(({ pass }) => pass.did !== 'idle' && pass.did !== 'running'),
    problems: (done) =>
      done.flatMap(({ member, pass }) => (pass.did === 'waiting' ? [`${member} waits: ${pass.why}`] : [])),
    summary: (done) => done.map(wordOf).join(', '),
  })
}
