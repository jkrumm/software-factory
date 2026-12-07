import type { HookEventAnswer } from '@software-factory/contract'
import type { SpoolLine } from '@software-factory/contract/spool'
import { memberAccount } from '../domains/team/keep.ts'
import type { TeamStore } from '../domains/team/ports.ts'
import type { MemberName } from '../kernel/events.ts'
import { key } from '../kernel/keys.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The unit of work over the team record, as the composition hands it on. */
export type TeamUow = UnitOfWork<{ team: TeamStore }>

export interface MemberHookDeps {
  uow: TeamUow
  /** marks an account limit-hit until the window it ran into resets, so the picker leaves it out */
  hit(account: string, at: Date): Promise<unknown>
}

/**
 * Stores one hook event of a member's session in the team record. The line's key makes a replay one event. A `limit_stop`
 * marks the session's account first: the wall is then the shift runner's to answer (`team-shifts.ts`).
 */
export function memberHooks(deps: MemberHookDeps) {
  return async (member: MemberName, line: SpoolLine): Promise<Result<HookEventAnswer, PortError>> => {
    const at = new Date(line.at)
    const eventKey = key('hook', line.key)
    if (line.kind === 'limit_stop') {
      // A replayed line marks nothing: the session may be on another account by now.
      const account = await deps.uow.run(async ({ team }) => {
        const events = await team.events()
        return ok(events.some((event) => event.key === eventKey) ? null : memberAccount(events, member))
      })
      if (account.ok && account.value) await deps.hit(account.value, at)
    }
    const transcriptPath = line.payload?.transcriptPath
    return deps.uow.run(async ({ team }) =>
      ok<HookEventAnswer>({
        recorded: await team.append({
          key: eventKey,
          member,
          at,
          kind: 'hooked',
          payload: {
            hook: line.kind,
            ...(typeof transcriptPath === 'string' && transcriptPath !== '' ? { transcriptPath } : {}),
          },
        }),
        reacted: null,
      }),
    )
  }
}
