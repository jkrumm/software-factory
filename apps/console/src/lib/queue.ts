import { type QueueListEntry, lowerFirst, waitTimeWords } from '@software-factory/contract'
import { format } from './format.ts'

/** Who goes before an entry that was put first: fixes, landings and the older ones put first. */
function behindWords(entry: Pick<QueueListEntry, 'issue' | 'next'>, canStart: readonly QueueListEntry[]): string {
  const at = entry.next?.at
  const ahead = canStart.filter(
    (other) =>
      other.issue !== entry.issue &&
      (other.first !== null || (other.next !== null && (at === undefined || other.next.at <= at))),
  )
  const count = (n: number, one: string, many: string): string[] => (n === 0 ? [] : [`${n} ${n === 1 ? one : many}`])
  const fixes = ahead.filter((other) => other.first === 'fix').length
  const landings = ahead.filter((other) => other.first === 'landing').length
  const parts = [
    ...count(fixes, 'fix', 'fixes'),
    ...count(landings, 'landing', 'landings'),
    ...count(ahead.length - fixes - landings, 'other put first', 'others put first'),
  ]
  return parts.length === 0 ? 'next' : `next, behind ${parts.join(' and ')}`
}

/** The line of a row that was put first: where it stands, or what still holds it. */
export function nextWords(entry: QueueListEntry, canStart: readonly QueueListEntry[]): string {
  if (entry.canStart) return behindWords(entry, canStart)
  if (entry.waitsOn) return `next, once ${entry.waitsOn.title} is live`
  return `next, ${(entry.ends?.words ?? 'once it can start').replace(/^starts /, '')}`
}

const pauseBy = (by: string): string => (by === 'owner' ? 'you' : by === 'orchestrator' ? 'your planner' : by)

/** What this row adds to its group's "ends" line: who paused it, what it waits on or its date; else nothing. */
export function endsWords(entry: QueueListEntry, now: number): string {
  const cause = entry.reasons[0]?.cause
  if (cause) return lowerFirst(waitTimeWords(cause, { now: new Date(now) }))
  if (entry.pause)
    return `paused by ${pauseBy(entry.pause.by)} since ${format.date(Date.parse(entry.pause.since), 'day')}`
  if (entry.waitsOn) return `once ${entry.waitsOn.title} is live`
  const opens = entry.reasons[0]?.opensAt
  if (opens && Date.parse(opens) > now) return `from ${format.date(Date.parse(opens), 'day')}`
  return ''
}
