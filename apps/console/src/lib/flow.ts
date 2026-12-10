import { format } from './format.ts'
import {
  addIssue,
  emptyWorkCounts,
  ISSUE_ORIGINS,
  type IssueKind,
  type IssueOrigin,
  OPEN_ISSUE_STATES,
  type OpenIssueState,
  type FlowIssue,
  type FlowModel,
  type FlowTrendSeries,
  REASON_COUNTS,
  type WorkCounts,
  reasonOf,
} from '@software-factory/contract'
import type { LozengeState } from '@/components/kit/lozenge'
import { countLabel, reasonSentence } from '@/lib/standing'

/** An Issue's place in the three counts, or `closed` for one that is done, dropped, healed or cancelled lately: the key of `cardsOf`. */
const STATE_KEYS = [...REASON_COUNTS, 'closed'] as const
export type StateKey = (typeof STATE_KEYS)[number]

/** What the list can be opened on: one of the three counts, or what closed lately. */
export type ListState = StateKey

export const LIST_LABEL: Record<ListState, string> = {
  notStarted: countLabel('notStarted'),
  inWork: countLabel('inWork'),
  checking: countLabel('checking'),
  closed: 'Closed recently',
}

/** The list a stored state, or a word an old link carries, opens. */
const LEGACY_STATE: Readonly<Record<string, ListState>> = {
  working: 'inWork',
  waiting: 'inWork',
  queued: 'notStarted',
  settling: 'notStarted',
  watching: 'checking',
  running: 'inWork',
}

/** A `state` search value that names a list, or undefined; the names of an old link read as the count that replaced them. */
export const listStateOf = (value: unknown): ListState | undefined =>
  STATE_KEYS.find((key) => key === value) ??
  (typeof value === 'string' && Object.hasOwn(LEGACY_STATE, value) ? LEGACY_STATE[value] : undefined)

/** An Issue's origin as the word the owner reads. */
const ORIGIN_LABEL: Readonly<Record<IssueOrigin, string>> = {
  you: 'You',
  application: 'Application',
  infrastructure: 'Infrastructure',
  github: 'GitHub',
  feedback: 'Feedback',
  factory: 'Factory',
}
export type Origin = IssueOrigin
const ORIGIN_ORDER = ISSUE_ORIGINS

export const originWord = (origin: string): string => ORIGIN_LABEL[origin as IssueOrigin] ?? origin

/** One Issue as the list and the project page show it: the same shape for an open and a closed Issue. `since` is when it entered its state (closed: when it closed). */
export interface FlowCard {
  key: string
  /** the Issue's number, the address of its page (`/issues/<number>`) */
  number: number
  title: string
  repo: string
  origin: string
  kind: IssueKind
  /** Running for an Issue a lead works on now, else the count it is in; a closed Issue's outcome */
  state: LozengeState
  /** the queue or wait reason, or the outcome of a closed one; null: no line */
  reason: string | null
  /** the reason table's word for why it stands there, whatever the line says; null for a closed one */
  word: string | null
  /** the seat of its lead for the badge (planned: not started yet); null: none known */
  seat: FlowIssue['seat']
  since: string
}

export interface FlowFilters {
  project?: string
  origin?: string
  /** Chooses which Issues the list shows (`/?state=running`); it never filters the cards of `cardsOf`. */
  state?: ListState
}

type OpenIssue = FlowModel['states'][OpenIssueState]['issues'][number]

const reasonOfIssue = (issue: OpenIssue, state: OpenIssueState) =>
  reasonOf({ state, waitReason: issue.waitReason, queueKind: issue.queue?.kind ?? null })

/**
 * The open Issues of each project or origin by the three counts, before any filter. A closed Issue is never counted, so a
 * value whose Issues all closed has no entry at all.
 */
export function openSplits(data: FlowModel, field: 'repo' | 'origin'): Record<string, WorkCounts> {
  const splits: Record<string, WorkCounts> = {}
  for (const state of OPEN_ISSUE_STATES) {
    for (const issue of data.states[state].issues) {
      addIssue((splits[issue[field]] ??= emptyWorkCounts()), {
        state,
        waitReason: issue.waitReason,
        queueKind: issue.queue?.kind ?? null,
      })
    }
  }
  return splits
}

/** `issue_12` is Issue 12. */
export const numberOf = (id: string): number => Number(id.replace(/^issue_/, ''))

export type Cards = Record<StateKey, FlowCard[]>

const keep = (filters: FlowFilters, card: { repo: string; origin: string }): boolean =>
  (!filters.project || card.repo === filters.project) && (!filters.origin || card.origin === filters.origin)

/** The cards of every state under the project and origin filters, in the order the server sent them. */
export function cardsOf(data: FlowModel, filters: FlowFilters = {}): Cards {
  const cards: Cards = { notStarted: [], inWork: [], checking: [], closed: [] }
  for (const state of OPEN_ISSUE_STATES) {
    for (const issue of data.states[state].issues) {
      if (!keep(filters, issue)) continue
      const row = reasonOfIssue(issue, state)
      if (!row) continue
      cards[row.count].push({
        key: issue.id,
        number: numberOf(issue.id),
        title: issue.title,
        repo: issue.repo,
        origin: issue.origin,
        kind: issue.kind,
        state: row.kind === 'working' ? 'running' : row.count,
        word: row.word,
        reason:
          row.count === 'notStarted'
            ? (issue.queue?.message ?? reasonSentence({ state, queueKind: issue.queue?.kind ?? null }))
            : row.count === 'inWork' && row.kind !== 'working'
              ? reasonSentence({ state, waitReason: issue.waitReason })
              : null,
        seat: issue.seat,
        since: issue.since,
      })
    }
  }
  cards.closed = data.closedRecently
    .filter((issue) => keep(filters, issue))
    .map((issue) => ({
      key: issue.id,
      number: numberOf(issue.id),
      title: issue.title,
      repo: issue.repo,
      origin: issue.origin,
      kind: issue.kind,
      state: issue.outcome,
      word: null,
      reason: null,
      seat: issue.seat,
      since: issue.closedAt,
    }))
  return cards
}

/** The projects present in the data, sorted. */
export function projectsOf(data: FlowModel): string[] {
  const repos = new Set([...data.perProject.map((p) => p.repo), ...data.closedRecently.map((c) => c.repo)])
  return [...repos].sort((a, b) => a.localeCompare(b))
}

/** The origins present in the data, in the fixed order of the words. */
export function originsOf(data: FlowModel): Origin[] {
  const present = new Set<string>([
    ...OPEN_ISSUE_STATES.flatMap((state) => data.states[state].issues.map((i) => i.origin)),
    ...data.closedRecently.map((c) => c.origin),
  ])
  return ORIGIN_ORDER.filter((origin) => present.has(origin))
}

export const countsOf = (cards: Cards): Record<StateKey, number> =>
  Object.fromEntries(STATE_KEYS.map((key) => [key, cards[key].length])) as Record<StateKey, number>

/**
 * The Issues the list shows: one word's (or what closed lately), or with no `state` every open Issue and then what closed
 * lately. The project and origin filters are already in `cards`.
 */
export function listOf(cards: Cards, state?: ListState): FlowCard[] {
  return (state ? [state] : STATE_KEYS).flatMap((key) => cards[key])
}

/** The project the whole list belongs to when it is one, for the chain link; null when the rows span several. */
export function singleProject(cards: readonly FlowCard[]): string | null {
  const repos = new Set(cards.map((card) => card.repo))
  return repos.size === 1 ? ([...repos][0] ?? null) : null
}

/** "2 decision, 1 review": counts by word, biggest first; null counts as `none`. */
export function countWords(words: readonly (string | null)[], none: string): string {
  const counts = new Map<string, number>()
  for (const word of words) {
    const key = (word ?? none).replaceAll('_', ' ')
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([word, n]) => `${n} ${word}`)
    .join(', ')
}

/** A bucket's start as the chart words it: an hour in the viewer's zone, a day as its UTC date (the buckets sit on UTC days). */
export function bucketWords(at: number, bucket: FlowTrendSeries['bucket']): string {
  const date = new Date(at)
  if (bucket === 'day') return format.date(date, 'day', { weekday: 'short', timeZone: 'UTC' })
  return `${format.date(date, 'weekday')} ${format.time(date, { hour: '2-digit', minute: '2-digit' })}`
}
