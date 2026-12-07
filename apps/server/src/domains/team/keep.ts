import { MEMBER_NAMES, type MemberName } from '../../kernel/events.ts'
import type { TeamEvent } from './record.ts'

/**
 * What keeps a member's session alive (row tm-member-keep), as folds of the team record: which transcript it writes, when
 * its hooks last spoke, whether its account refused it, and whether its context is due to be cleared. The events come
 * oldest first, as the store lists them, and ties in time keep the order they were written in.
 */

/** The terminal key of a member's tab: its label `factory.key` and its `FACTORY_SESSION`. */
export const memberKey = (member: MemberName): string => `team-${member}`

/** The role row a member runs on (`config/roles.json`), its session's `FACTORY_ROLE`. */
export const memberRole = (member: MemberName): string => `member-${member}`

/** The member whose session a hook line names, or null when it is no member's. */
export const memberOfKey = (session: string): MemberName | null =>
  MEMBER_NAMES.find((member) => memberKey(member) === session) ?? null

/** The transcript the member's session writes now: the last one a hook named. */
export function memberTranscript(events: readonly TeamEvent[], member: string): string | null {
  let path: string | null = null
  for (const event of events)
    if (event.member === member && event.kind === 'hooked') path = event.payload.transcriptPath ?? path
  return path
}

/** When the member's session last reported a hook; null when it never did. */
export function lastHookAt(events: readonly TeamEvent[], member: string): Date | null {
  let at: Date | null = null
  for (const event of events) if (event.member === member && event.kind === 'hooked') at = event.at
  return at
}

/** The account the member's session was last started on; null before the first start. */
export function memberAccount(events: readonly TeamEvent[], member: string): string | null {
  let account: string | null = null
  for (const event of events)
    if (event.member === member && event.kind === 'tab_started') account = event.payload.account
  return account
}

/** The wall the member's session sits at: a `limit_stop` since its last start, and when it came. Null: none. */
export function memberWall(events: readonly TeamEvent[], member: string): { account: string | null; at: Date } | null {
  let account: string | null = null
  let walled: Date | null = null
  for (const event of events) {
    if (event.member !== member) continue
    if (event.kind === 'tab_started') {
      account = event.payload.account
      walled = null
    } else if (event.kind === 'hooked' && event.payload.hook === 'limit_stop') walled = event.at
  }
  return walled ? { account, at: walled } : null
}

/** How often the server started a session again for shift `shift`. */
export const restartsOf = (events: readonly TeamEvent[], member: string, shift: string): number =>
  events.filter(
    (event) =>
      event.member === member &&
      event.kind === 'tab_started' &&
      event.payload.shift === shift &&
      event.payload.why !== 'wake',
  ).length

/**
 * The shift after which the session's context is to be cleared: the member's last closed shift, when it did not fail, held
 * more than `bound` tokens, and neither a clear nor a fresh session came after it. Null: nothing to clear.
 */
export function clearDue(
  events: readonly TeamEvent[],
  member: string,
  bound: number,
): { shift: string; contextTokens: number } | null {
  let due: { shift: string; contextTokens: number } | null = null
  for (const event of events) {
    if (event.member !== member) continue
    if (event.kind === 'shift_logged') {
      const { shift, endState, contextTokens } = event.payload
      due =
        endState !== 'failed' && contextTokens !== undefined && contextTokens > bound ? { shift, contextTokens } : null
    } else if (event.kind === 'cleared' || event.kind === 'tab_started') due = null
  }
  return due
}
