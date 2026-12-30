import type { IssueId } from './ids.ts'
import { differentCommands } from './same-command.ts'

/** Pure: which open Errands are one matter of the owner's, and which matters rest (`matter later`). */

export interface Joinable {
  id: string
  need?: string | null | undefined
  thing?: string | null | undefined
  command: string | null
  since: string
}

/** Open Errands with the same need and thing are one matter, unless their commands differ: his hands would run only one. */
export function joinByThing<T extends Joinable>(items: readonly T[]): T[][] {
  const out: T[][] = []
  const byThing = new Map<string, T[][]>()
  // oldest first, so a matter is named by its oldest item
  for (const item of items.toSorted((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id))) {
    if (item.thing === undefined || item.thing === null) {
      out.push([item])
      continue
    }
    const key = `${item.need ?? ''}|${item.thing}`
    const same = byThing.get(key) ?? []
    const group = same.find((members) => members.every((one) => !differentCommands(one.command, item.command)))
    if (group) group.push(item)
    else {
      const started = [item]
      byThing.set(key, [...same, started])
      out.push(started)
    }
  }
  return out
}

/** A told Errand that has closed: the ones that were open with it and are the same matter go on resting by its row. */
export type ClosedMember = Joinable & { doneAt: string }

export interface Rest {
  matterId: string
  at: Date
  closed?: ClosedMember | null
}

export const wasWith = (closed: ClosedMember, members: readonly Joinable[]): boolean =>
  members.some((one) => one.since <= closed.doneAt && joinByThing([closed, one]).length === 1)

/** The open rows that rest a matter: those of its items, and those of closed Errands its items were open with. */
export function restsOn<R extends Rest>(members: readonly Joinable[], rows: readonly R[]): R[] {
  return rows.filter(
    (row) => members.some((one) => one.id === row.matterId) || (!!row.closed && wasWith(row.closed, members)),
  )
}

/** The ids of the items whose matter rests: every item of a group a row holds. */
export function restingIds(items: readonly Joinable[], rows: readonly Rest[]): Set<string> {
  return new Set(
    joinByThing(items)
      .filter((members) => restsOn(members, rows).length > 0)
      .flatMap((members) => members.map((one) => one.id)),
  )
}

export const latestRest = <R extends Rest>(rows: readonly R[]): R | undefined =>
  rows.toSorted((a, b) => b.at.getTime() - a.at.getTime())[0]

/** A matter of Yours as a rest needs it (`read/yours.ts` `laterMatters`). */
export interface LaterMatter {
  ids: string[]
  /** the same items, as `restsOn` groups them */
  members: Joinable[]
  /** the Issues whose lead hears of it */
  issues: IssueId[]
  /** a Decision's or a gate's default, which a rest does not move; null when it has none */
  taken: { answer: string; at: Date } | null
}
