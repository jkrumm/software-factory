import {
  type AtWork,
  type AtWorkAgent,
  AT_WORK_STATIONS,
  dayWords,
  type LeadSeat,
  type Matter,
  NOW_WORDS,
  OTHER_WORK,
  type QueueListEntry,
  type QueueListModel,
  WAIT_CAUSE_KINDS,
  WAIT_CAUSE_WORDS,
  type WaitCauseKind,
} from '@software-factory/contract'
import { ageShort } from './age.ts'
import { numberOf } from './flow.ts'
import { endsWords, nextWords } from './queue.ts'
import { capital } from './standing.ts'
import { WHY_WORDS, type WorkRow } from './work.ts'

/**
 * Work as one list: the changes in the order of their stations, with what cannot start yet beside them. Pure, over
 * `GET /v1/at-work`, `/v1/queue`, Yours and what closed in the last day; nothing here fetches or draws.
 */

export const STATIONS = [
  'stuck',
  'asks',
  ...AT_WORK_STATIONS,
  'proving',
  'can_start',
  'cannot',
  'aside',
  'closed',
] as const
export type Station = (typeof STATIONS)[number]

export const STATION_LABELS: Record<Station, string> = {
  stuck: capital(NOW_WORDS.stuck.word),
  asks: capital(NOW_WORDS.asksYou.word),
  building: capital(NOW_WORDS.building.word),
  checking: capital(NOW_WORDS.checking.word),
  reviewing: capital(NOW_WORDS.reviewing.word),
  landing: capital(NOW_WORDS.landing.word),
  going_live: capital(NOW_WORDS.goingLive.word),
  unknown: 'Not known',
  proving: capital(NOW_WORDS.proving.word),
  can_start: capital(NOW_WORDS.canStart.word),
  cannot: capital(NOW_WORDS.cannotYet.word),
  aside: capital(NOW_WORDS.setAside.word),
  closed: 'Closed in the last day',
}

export const CAUSES = ['can_start', ...WAIT_CAUSE_KINDS] as const
export type Cause = (typeof CAUSES)[number]

export const CAUSE_LABELS: Record<Cause, string> = {
  can_start: STATION_LABELS.can_start,
  ...(Object.fromEntries(WAIT_CAUSE_KINDS.map((kind) => [kind, capital(WAIT_CAUSE_WORDS[kind])])) as Record<
    WaitCauseKind,
    string
  >),
}

export interface WorkItem {
  id: string
  /** null: a matter of Yours that is about no change */
  number: number | null
  title: string
  product: string
  seat: string
  /** where it stands; a stuck one is listed first, apart, and still answers the filter of its station */
  station: Station
  stuck?: true
  /** waits for him: listed under Asks you, and still answers the filter of its station */
  asks?: true
  /** what the "Only" filter reads: its station, and Asks you when it asks */
  heads: readonly Station[]
  /** '' for what is not in line */
  cause: Cause | ''
  detail: string
  value: string
  /** minutes at its station against the usual ones; null where nothing says */
  here: number | null
  usual: number | null
  /** the matter of Yours a press opens */
  matter: string | null
  /** of a change that cannot start: the thing it waits for, as the head of its run of rows */
  after: { key: string; label: string } | null
}

/** What closed, from the flow's rows: each named by its product, not its repo, so a product filter keeps it. */
export function closedItems(rows: readonly WorkRow[], productOf: (repo: string) => string): ClosedRow[] {
  return rows
    .filter((row) => row.state === 'closed')
    .map((row) => ({
      id: row.id,
      number: row.number,
      title: row.title,
      product: productOf(row.project),
      since: row.since,
      why: row.reason ? (WHY_WORDS[row.reason] ?? '') : '',
    }))
}

/** A closed change of the last day, as `lib/work.ts` reads it off the flow. */
export interface ClosedRow {
  id: string
  number: number
  title: string
  product: string
  since: string
  why: string
}

const seatWords = (seat: LeadSeat | null): string => (seat ? `${capital(seat.tier)}, ${seat.effort}` : '')
const minutes = (from: string, now: number): string => ageShort(Math.max(0, now - Date.parse(from)))

/** A row before it knows which filters it answers. */
type Row = Omit<WorkItem, 'heads'>

const headsOf = ({ station, asks }: Row): Station[] => (asks && station !== 'asks' ? [station, 'asks'] : [station])

const base = { number: null, seat: '', cause: '' as const, detail: '', value: '', here: null, usual: null }

const agentItem = (agent: AtWorkAgent): Row => ({
  ...base,
  id: agent.issue,
  number: numberOf(agent.issue),
  title: agent.short,
  product: agent.product ?? OTHER_WORK,
  seat: seatWords(agent.seat),
  station: agent.station,
  ...(agent.stuck ? { stuck: true as const } : {}),
  detail: agent.say.words,
  value: agent.hereMinutes === null ? '' : ageShort(agent.hereMinutes * 60_000),
  here: agent.hereMinutes,
  usual: agent.usualMinutes,
  matter: null,
  after: null,
})

const matterItem = (matter: Matter): Row => ({
  ...base,
  id: `matter_${matter.id}`,
  title: matter.act,
  product: matter.product ?? OTHER_WORK,
  station: 'asks',
  asks: true,
  detail: matter.place,
  value: matter.minutes === null ? '' : `takes ${matter.minutes} min`,
  matter: matter.id,
  after: null,
})

/** The head of the rows that wait for the same thing: the change, plan or product they name, else the day they start. */
function afterOf(entry: QueueListEntry, now: number): WorkItem['after'] {
  const { kind, on, until } = entry.waitCause
  const [ref] = on
  if (ref) return { key: `${kind}|${ref.id}`, label: kind === 'change' ? `After ${ref.short}` : ref.short }
  if (until === null) return null
  const day = dayWords(until, { now: new Date(now) })
  return { key: `${kind}|${day}`, label: capital(day) }
}

function queueItem(entry: QueueListEntry, line: readonly QueueListEntry[], now: number): Row {
  const { canStart, waitCause } = entry
  return {
    ...base,
    id: entry.issue,
    number: numberOf(entry.issue),
    title: entry.short,
    product: entry.product,
    station: canStart ? 'can_start' : 'cannot',
    cause: canStart ? 'can_start' : waitCause.kind,
    detail: entry.next ? capital(nextWords(entry, line)) : canStart ? '' : capital(endsWords(entry, now)),
    // ages only: a dated "since" reserves its width in every row of the list
    value: minutes(entry.since, now),
    matter: null,
    after: canStart ? null : afterOf(entry, now),
  }
}

/** Each read on its own: the one that was not read gives no rows, and the page says so beside the others. */
export interface WorkReads {
  work: AtWork | undefined
  queue: QueueListModel | undefined
  matters: readonly Matter[]
  closed: readonly ClosedRow[]
}

/** Every row of Work, each in the order its station keeps: the longest first, the queue in the factory's own. */
export function workItems({ work, queue, matters, closed }: WorkReads, clock: number): WorkItem[] {
  // ages count up to now, and never from before the answer
  const now = work ? Math.max(clock, Date.parse(work.at)) : clock
  const entries = queue?.entries ?? []
  const line = entries.filter((entry) => entry.canStart)
  // what he put first stands first at once, before the factory's next look orders it
  const inLine = [...line.filter((entry) => entry.next), ...line.filter((entry) => !entry.next)]
  const agents = (work?.agents ?? []).toSorted((a, b) => (b.hereMinutes ?? -1) - (a.hereMinutes ?? -1))
  const open: Row[] = [
    ...agents.filter((agent) => agent.stuck).map(agentItem),
    ...agents.filter((agent) => !agent.stuck).map(agentItem),
    ...(work?.proving ?? []).map((change): Row => ({
      ...base,
      id: change.issue,
      number: numberOf(change.issue),
      title: change.short,
      product: change.product ?? OTHER_WORK,
      station: 'proving',
      detail: 'Watched on the live product',
      value: change.until === null ? '' : `${ageShort(Math.max(0, Date.parse(change.until) - now))} left`,
      matter: null,
      after: null,
    })),
    ...inLine.map((entry) => queueItem(entry, line, now)),
    ...entries.filter((entry) => !entry.canStart).map((entry) => queueItem(entry, line, now)),
    ...(work?.aside ?? []).map((change): Row => ({
      ...base,
      id: change.issue,
      number: numberOf(change.issue),
      title: change.short,
      product: change.product ?? OTHER_WORK,
      station: 'aside',
      detail: capital(change.reason.replaceAll('_', ' ')),
      value: minutes(change.since, now),
      matter: null,
      after: null,
    })),
  ]
  // a change that asks him is its own row, marked: under Asks you, or still under Stuck, with what it asks as its line
  const marked = open.map((row): Row => {
    const mine = matters.filter((matter) => matter.about.some((ref) => numberOf(ref) === row.number))
    const [first] = mine
    if (!first) return row
    const value = row.stuck || first.minutes === null ? row.value : `takes ${first.minutes} min`
    return { ...row, asks: true, matter: first.id, detail: mine.map((matter) => matter.act).join(' · '), value }
  })
  // a matter about no listed change stands for itself
  const listed = new Set(open.map((row) => row.number))
  const alone = matters.filter((matter) => !matter.about.some((ref) => listed.has(numberOf(ref)))).map(matterItem)
  const asked = [...marked.filter((row) => row.asks && !row.stuck), ...alone]
  const inMatterOrder = matters.flatMap((matter) => asked.filter((row) => row.matter === matter.id))
  const rows: Row[] = [
    ...marked.filter((row) => row.stuck),
    ...inMatterOrder,
    ...marked.filter((row) => !row.stuck && !row.asks),
    ...closed.map((row): Row => ({
      ...base,
      id: row.id,
      number: row.number,
      title: row.title,
      product: row.product,
      station: 'closed',
      detail: row.why,
      value: minutes(row.since, now),
      matter: null,
      after: null,
    })),
  ]
  return rows.map((row) => ({ ...row, heads: headsOf(row) }))
}

export interface CannotGroup {
  cause: Cause
  label: string
  count: number
  /** runs of rows that wait for the same thing; `label: null` for rows that name none */
  runs: { key: string; label: string | null; items: WorkItem[] }[]
}

/** What cannot start yet by cause, the largest cause first, each cause by what its rows wait for. */
export function cannotGroups(items: readonly WorkItem[]): CannotGroup[] {
  const byCause = Map.groupBy(
    items.filter((item) => item.station === 'cannot' && !item.asks),
    (item) => item.cause as Cause,
  )
  return [...byCause]
    .map(([cause, rows]) => ({
      cause,
      label: CAUSE_LABELS[cause],
      count: rows.length,
      runs: [...Map.groupBy(rows, (item) => item.after?.key ?? '')].map(([key, run]) => ({
        key,
        label: run[0]?.after?.label ?? null,
        items: run,
      })),
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

const count = (n: number, one: string, many: string): string => `${n === 1 ? 'One' : n} ${n === 1 ? one : many}`

/** Which of the two parts have answered: a part that has not says nothing, never zero. */
export interface Known {
  agents: boolean
  queue: boolean
}

/** The head of the page: what is stuck, else how it moves. */
export function workSentence(items: readonly WorkItem[], known: Known): string {
  const of = (station: Station) => items.filter((item) => item.station === station)
  const stuck = items.filter((item) => item.stuck)
  const [first] = stuck
  if (first) return stuck.length === 1 ? `${first.title} is stuck, the rest moves` : `${stuck.length} changes are stuck`
  if (!known.agents) return 'Work'
  const agents = items.filter((item) => (AT_WORK_STATIONS as readonly string[]).includes(item.station)).length
  const ready = of('can_start').length
  if (!known.queue)
    return agents === 0 ? 'No agent is at work' : `${count(agents, 'agent', 'agents')} ${NOW_WORDS.atWork.word}`
  if (agents === 0)
    return ready === 0 ? 'No agent is at work, nothing can start' : `${ready} can start, no agent is at work`
  if (ready === 0 && of('cannot').length > 0) return `${count(agents, 'agent', 'agents')} at work, nothing can start`
  return 'Everything moves'
}

/**
 * Which nodes of the chain a filter picks. A change passes as a row of the list, or, where only products narrow, by its
 * repo: a repo of no product is "Other work" on its rows, so its own name, as an old address has it, matches no row.
 */
export function chainPicks(by: {
  ids: ReadonlySet<string>
  /** only products narrow: plan rows are no rows of the list, so they pass by their repo alone */
  productsOnly: boolean
  products: readonly unknown[]
  productOf: (repo: string) => string
}): (node: { id: string; kind: string; repo: string | null }) => boolean {
  return ({ id, kind, repo }) => {
    const named = by.productsOnly && repo !== null && by.products.includes(repo)
    if (kind !== 'row') return named || by.ids.has(id)
    return named || (by.productsOnly && repo !== null && by.products.includes(by.productOf(repo)))
  }
}

export type Reads = { state: 'answered' } | { state: 'loading' } | { state: 'failed'; message: string }

/**
 * The one answer over every read a row can come from: the list and the filtered chain may say "nothing" only when it is
 * `answered`. `unread`: the queue answered, but admission has not looked yet.
 */
export function readsOf(sources: readonly { answered: boolean; failed: boolean }[], unread: boolean): Reads {
  if (!unread && sources.every((source) => source.answered)) return { state: 'answered' }
  if (sources.some((source) => !source.answered && source.failed))
    return { state: 'failed', message: 'The changes of this filter were not read' }
  return unread ? { state: 'failed', message: 'The queue is not read yet' } : { state: 'loading' }
}
