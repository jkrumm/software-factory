import { TEAM_ACT_WINDOW_MS } from '@software-factory/contract'
import { isMemberActor, type MemberName, memberActor } from '../../kernel/events.ts'

/** A member's acts of the last 24 hours, and those someone else undid since. */
interface ActCount {
  total: number
  reversed: { issue: string; act: FieldWrite['act']; at: string; by: string; reversedAt: string }[]
}

/** Whose later change undoes a member's act: a person, a lead or another member. The factory's own loops never do. */
const undoes = (actor: string, own: string): boolean =>
  actor !== own &&
  (actor === 'owner' ||
    actor === 'orchestrator' ||
    actor === 'owner:hermes' ||
    actor === 'lead' ||
    isMemberActor(actor))

/** One write of an act's field on an Issue, by anyone: what a member did, or what came after it. */
export type FieldWrite = { issue: string; actor: string; at: Date; order: number } & (
  | { act: 'note' }
  /** the facts the amend changed; `body` stands for the free text */
  | { act: 'amend'; fields: readonly string[] }
  | { act: 'seat'; value: string }
  | { act: 'prio'; value: number }
)

/**
 * Whether `later` undoes what `act` wrote: the same field of the same Issue, written again. A note has one field, what
 * the lead was last told, so another's note replaces it; a seat or a priority set to the value it has changes nothing.
 */
function replaces(later: FieldWrite, act: FieldWrite): boolean {
  if (later.act === 'note') return act.act === 'note'
  if (later.act === 'amend') return act.act === 'amend' && later.fields.some((field) => act.fields.includes(field))
  if (later.act === 'seat') return act.act === 'seat' && later.value !== act.value
  return act.act === 'prio' && later.value !== act.value
}

/** The member's acts since `from`, oldest first, each with the first write of someone else that undid it. */
export function actList(writes: readonly FieldWrite[], member: MemberName, from: Date) {
  const own = memberActor(member)
  return writes
    .filter((write) => write.actor === own && write.at.getTime() >= from.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order || a.issue.localeCompare(b.issue))
    .map((act) => {
      const undo = writes
        .filter(
          (later) =>
            later.issue === act.issue &&
            later.act === act.act &&
            (later.at.getTime() - act.at.getTime() || later.order - act.order) > 0 &&
            undoes(later.actor, own) &&
            replaces(later, act),
        )
        .sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order)[0]
      return {
        issue: act.issue,
        act: act.act,
        at: act.at,
        reversed: undo ? { by: undo.actor, at: undo.at } : null,
      }
    })
}

/** The member's acts of the last 24 hours, and those someone else undid since (each once, by the first to do it). */
export function actsOf(writes: readonly FieldWrite[], member: MemberName, now: Date): ActCount {
  const acts = actList(writes, member, new Date(now.getTime() - TEAM_ACT_WINDOW_MS))
  const reversed = acts.flatMap((act) =>
    act.reversed
      ? [
          {
            issue: act.issue,
            act: act.act,
            at: act.at.toISOString(),
            by: act.reversed.by,
            reversedAt: act.reversed.at.toISOString(),
          },
        ]
      : [],
  )
  return { total: acts.length, reversed }
}
