import {
  limitName,
  type QueueListEntry,
  type QueueListModel,
  type RunwayModel,
  runwayHoursWords,
  lowerFirst,
  waitTimeWords,
  NOW_WORDS,
} from '@software-factory/contract'
import { format } from './format.ts'

/** The rows drawn before "all N" is asked for. */
export const ROWS_SHOWN = 100

export interface QueueGroup {
  kind: string
  words: string
  ends: string
  entries: QueueListEntry[]
}

export interface QueueView {
  queued: number
  canStart: QueueListEntry[]
  cannot: QueueGroup[]
  /** the rows the filters keep, before `ROWS_SHOWN` */
  matched: number
}

/** The two parts of the page under the filters: what can start in the factory's order, and the rest grouped, the largest first. */
export function queueViewOf(model: QueueListModel, filter: { product: string; reason: string }): QueueView {
  const entries = (model.entries ?? []).filter(
    (entry) =>
      (filter.product === '' || entry.product === filter.product) &&
      (filter.reason === '' || entry.reasons[0]?.kind === filter.reason),
  )
  const groups = new Map<string, QueueGroup>()
  for (const entry of entries) {
    const first = entry.reasons[0]
    if (entry.canStart || !first) continue
    const group = groups.get(first.kind) ?? {
      kind: first.kind,
      words: first.words,
      ends: entry.ends?.words ?? '',
      entries: [],
    }
    group.entries.push(entry)
    groups.set(first.kind, group)
  }
  return {
    queued: model.counts?.queued ?? 0,
    canStart: entries.filter((entry) => entry.canStart),
    cannot: [...groups.values()].sort((a, b) => b.entries.length - a.entries.length || a.words.localeCompare(b.words)),
    matched: entries.length,
  }
}

/** The first `n` rows in the order they are drawn: what can start, then group by group. */
export function firstRows(view: QueueView, n: number): QueueView {
  let left = n
  const take = <T>(rows: T[]): T[] => {
    const kept = rows.slice(0, Math.max(0, left))
    left -= kept.length
    return kept
  }
  const canStart = take(view.canStart)
  const cannot = view.cannot.flatMap((group) => {
    const entries = take(group.entries)
    return entries.length === 0 ? [] : [{ ...group, entries }]
  })
  return { ...view, canStart, cannot }
}

/** The reasons to filter by: each kind the queue holds a row under, the largest first. */
export function reasonOptions(model: QueueListModel): { value: string; count: number; label: string }[] {
  return model.groups.map((group) => ({ value: group.kind, count: group.count, label: group.words }))
}

/** The answer of the room: how many wait and how many of them can start. */
export function queuedWords({ counts }: Pick<QueueListModel, 'counts'>): string {
  if (!counts) return 'The line was not read yet'
  if (counts.queued === 0) return 'Nothing waits in line'
  return `${counts.queued} in line, ${counts.canStart} ${NOW_WORDS.canStart.word}`
}

/** "Lasts about 14 h. argo runs dry in 3 h.": the factory's hours and the first project that runs out before them. */
export function lastsWords(model: RunwayModel): string {
  const all = model.all.hours
  if (all === null) return model.all.why ?? 'How long it lasts is not known.'
  const hours = runwayHoursWords(all)
  const head = hours.startsWith('under') ? `Lasts ${hours}.` : `Lasts about ${hours}.`
  const [first] = model.projects
    .flatMap((project) =>
      project.hours === null || project.ready + project.blocked + project.running === 0 || project.hours >= all
        ? []
        : [{ name: project.project, hours: project.hours }],
    )
    .sort((a, b) => a.hours - b.hours || a.name.localeCompare(b.name))
  return first ? `${head} ${first.name} runs dry in ${runwayHoursWords(first.hours)}.` : head
}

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

/** The other reasons of a row, by name. */
export const otherWords = (entry: QueueListEntry): string | null => {
  const others = [...new Set(entry.reasons.slice(1).map((reason) => limitName(reason.kind)))]
  return others.length === 0 ? null : `also: ${others.join(', ')}`
}
