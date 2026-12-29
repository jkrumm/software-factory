import type { IssueSpans, ReadIssueDetail, SessionStory, ThreadAgentState, WorkKind } from '@software-factory/contract'
import { WORK_KINDS, STATE_LABELS } from '@software-factory/contract'
import { format } from './format.ts'
import { isFile, PHASE_WORD, type StoryEntry } from './work-lines.ts'

/** What the page of one agent says about where it stands: the present step in words, the bar of its phases, the whole. */

/** A silence this long is said: the story ends a stretch after as long with nothing running. */
const QUIET_MS = 10 * 60_000

type Card = ReadIssueDetail['sessions'][number]
type Station = IssueSpans['station']

export interface Present {
  words: string
  since: string | null
  /** `live`: the lamp is lit; `wait`: it waits or sleeps; `quiet`: nothing is heard */
  tone: 'live' | 'wait' | 'quiet'
}

const STATION_WORD: Partial<Record<NonNullable<Station>['kind'], string>> = {
  ci: 'waits for CI',
  merge_line: 'waits in the merge line',
  merge_window: 'holds the merge window',
  slot_wait: 'waits for a test slot',
  owner: 'waits for you',
}

/** What ends a sleep, in the words that follow "Asleep until". */
const SLEEP_UNTIL: Record<string, string> = {
  timer: 'a set time',
  dependency: 'what it waits on is done',
  review: 'the review is in',
  external: 'the review by someone else is in',
  errand: 'your hands are done',
  decision: 'you answer',
  paused: 'it is told to go on',
  wall: 'its account opens again',
  unreported: 'the factory has heard from it',
}

const DOING: Record<WorkKind, string> = {
  reading: 'Reading',
  changing: 'Writing the change',
  checking: 'Running the checks',
  reviewing: 'In review',
  landing: 'Landing',
}

const minutes = (ms: number): number => Math.floor(ms / 60_000)

export const clockTime = (iso: string): string => format.time(new Date(iso))

/**
 * An attempt's agent is over once its Issue closed or a later attempt took over. A dead session alone is not the end:
 * the factory ends the process of a lead that waits and starts it again.
 */
export function agentOver(issue: Pick<ReadIssueDetail, 'state' | 'reason' | 'sessions'>, session: string): boolean {
  if (issue.state === 'closed' || issue.sessions.at(-1)?.id !== session) return true
  // a lead that was lost is no sleeping one: the steward starts another attempt
  if (issue.state === 'waiting' && issue.reason !== 'lead_gone') return false
  return issue.sessions.at(-1)?.state === 'dead'
}

/** A chat's agent with no turn open says where it stands, whatever its story last did. */
const CHAT_STANDS: Partial<Record<ThreadAgentState, Omit<Present, 'since'>>> = {
  starting: { words: 'Starting up', tone: 'live' },
  helpers: { words: 'Its helpers are at work', tone: 'live' },
  resting: { words: 'Asleep until it is written to. It wakes by itself', tone: 'wait' },
  error: { words: "Stopped at a limit or a fault of the model's service", tone: 'wait' },
}

export function presentStep(input: {
  now: number
  present: SessionStory['present']
  heardAt: string | null
  station: Station
  /** the Issue's state and wait; absent for a chat's agent */
  issue?: Pick<ReadIssueDetail, 'state' | 'reason' | 'waitingOnOwner' | 'summary' | 'edges'>
  card?: Pick<Card, 'state' | 'summary'>
  /** a chat's agent */
  agent?: { state: ThreadAgentState; since: string }
}): Present {
  const { now, present, heardAt, station, issue, card, agent } = input
  const stands = agent ? CHAT_STANDS[agent.state] : undefined
  if (agent && stands) return { ...stands, since: agent.since }
  if (issue?.waitingOnOwner) return { words: 'Waits for you', since: station?.since ?? null, tone: 'wait' }
  if (issue?.state === 'waiting' && issue.reason === 'paused')
    return { words: 'On hold until you let it go on', since: station?.since ?? heardAt, tone: 'wait' }
  if (issue?.state === 'waiting') {
    const awaited = issue.edges.after.filter((edge) => edge.open && !edge.satisfied)
    const named = awaited.map((edge) => edge.issue.replace('issue_', 'Issue ')).join(' and ')
    const until =
      issue.reason === 'dependency' && named ? `${named} is done` : issue.reason ? SLEEP_UNTIL[issue.reason] : undefined
    return {
      words: until ? `Asleep until ${until}. It wakes by itself` : (issue.summary ?? 'Asleep'),
      since: station?.since ?? heardAt,
      tone: 'wait',
    }
  }
  if (issue?.state === 'watching' && !present)
    return { words: 'Proving its change in production', since: station?.since ?? null, tone: 'wait' }
  if (card && (card.state === 'walled' || card.state === 'blocked' || card.state === 'stuck'))
    return { words: card.summary, since: heardAt, tone: 'wait' }
  const waits = station ? STATION_WORD[station.kind] : undefined
  if (station && waits) {
    const doing = present ? DOING[present.work] : station.kind === 'slot_wait' ? 'Checks' : 'Landing'
    return { words: `${doing}: ${waits}`, since: station.since, tone: 'wait' }
  }
  if (present) {
    const long = minutes(now - Date.parse(present.since))
    return present.work === 'changing' && long >= 2
      ? { words: `${DOING.changing}, ${long} minutes`, since: null, tone: 'live' }
      : { words: DOING[present.work], since: present.since, tone: 'live' }
  }
  if (heardAt && now - Date.parse(heardAt) >= QUIET_MS)
    return {
      words: `Last heard at ${clockTime(heardAt)}. After three silent hours the factory ends its turn and nudges it`,
      since: null,
      tone: 'quiet',
    }
  if (card?.state === 'idle') return { words: card.summary, since: heardAt, tone: 'wait' }
  if (card?.state === 'starting') return { words: 'Starting up', since: null, tone: 'live' }
  return { words: STATE_LABELS.atWork, since: heardAt, tone: 'live' }
}

/** Whether his word holds the Issue: it goes on only when he says so. */
export const onHold = (issue: Pick<ReadIssueDetail, 'state' | 'reason'>): boolean =>
  issue.state === 'waiting' && issue.reason === 'paused'

/** His latest message to this lead and what became of it, from the record; null while he has written none. */
export function latestMessage(
  issue: Pick<ReadIssueDetail, 'state' | 'reason' | 'notes'>,
  session: string,
): { text: string; state: string } | null {
  const note = issue.notes.at(-1)
  if (!note || (note.session !== null && note.session !== session)) return null
  const state = note.typedAt
    ? `typed ${clockTime(note.typedAt)}`
    : onHold(issue)
      ? 'goes in when you let it go on'
      : issue.state === 'waiting'
        ? 'goes in when it wakes'
        : 'goes in when its turn ends'
  return { text: note.text, state }
}

export interface Phase {
  work: WorkKind
  label: string
  ms: number
  /** its width among the others: its minutes, at least one */
  share: number
  state: 'done' | 'current' | 'ahead'
}

const shareOf = (ms: number): number => Math.max(1, Math.round(ms / 60_000))

const lengthOf = (entry: StoryEntry): number => Math.max(0, Date.parse(entry.to) - Date.parse(entry.from))

const msByWork = (entries: readonly StoryEntry[]): Map<WorkKind, number> => {
  const sums = new Map<WorkKind, number>()
  for (const entry of entries)
    if (entry.kind === 'stretch' && entry.work) sums.set(entry.work, (sums.get(entry.work) ?? 0) + lengthOf(entry))
  return sums
}

/** The five phases of a change at work: what each took, which runs now, and what is still to come. */
export function phases(entries: readonly StoryEntry[], present: SessionStory['present'], now: number): Phase[] {
  const sums = msByWork(entries)
  // nothing runs: it stands at the furthest step it reached, not at the last thing it looked at
  const current = present?.work ?? WORK_KINDS.findLast((work) => sums.has(work)) ?? null
  if (present) sums.set(present.work, (sums.get(present.work) ?? 0) + Math.max(0, now - Date.parse(present.since)))
  const at = current ? WORK_KINDS.indexOf(current) : -1
  return WORK_KINDS.map((work, index) => ({
    work,
    label: PHASE_WORD[work],
    ms: sums.get(work) ?? 0,
    share: shareOf(sums.get(work) ?? 0),
    state: work === current ? 'current' : index > at && !sums.has(work) ? 'ahead' : 'done',
  }))
}

export interface Segment {
  kind: WorkKind | 'waiting'
  ms: number
  share: number
  from: string
}

const WAIT_SPANS = new Set(['wait_start', 'owner', 'slot_wait', 'ci', 'merge_line', 'merge_window'])

/** The whole of an ended agent's time in order: its stretches, and the waits of its change that fell between them. */
export function timeline(entries: readonly StoryEntry[], spans: IssueSpans['attempts'][number]['spans']): Segment[] {
  const work = entries.flatMap((e): Segment[] =>
    e.kind === 'stretch' && e.work
      ? [{ kind: e.work, ms: lengthOf(e), share: shareOf(lengthOf(e)), from: e.from }]
      : [],
  )
  const busy = entries.filter((e) => e.kind === 'stretch')
  // the change's spans reach back before this agent: only what lay within its own story is its time
  const first = Math.min(...entries.map((e) => Date.parse(e.from)))
  const last = Math.max(...entries.map((e) => Date.parse(e.to)))
  const waits = spans.flatMap((span): Segment[] => {
    if (!WAIT_SPANS.has(span.kind) || !span.to) return []
    const from = Math.max(first, Date.parse(span.from))
    const to = Math.min(last, Date.parse(span.to))
    // a wait the agent worked through is work, not waiting
    const worked = busy.reduce(
      (sum, e) => sum + Math.max(0, Math.min(to, Date.parse(e.to)) - Math.max(from, Date.parse(e.from))),
      0,
    )
    const ms = to - from - worked
    return ms > 0 ? [{ kind: 'waiting', ms, share: shareOf(ms), from: new Date(from).toISOString() }] : []
  })
  return [...work, ...waits].toSorted((a, b) => Date.parse(a.from) - Date.parse(b.from))
}

/** The files behind every stretch of changing, each once. */
export const changedFiles = (entries: readonly StoryEntry[]): string[] => [
  ...new Set(
    entries
      .filter((e) => e.kind === 'stretch' && e.work === 'changing')
      .flatMap((e) => e.names)
      // a message or log written at the root for one command is no part of the change
      .filter((name) => isFile(name) && !/^\.[\w-]+\.(md|txt|log)$/.test(name)),
  ),
]

/** From its first entry to its last, or to now while it works. */
export function storySpan(entries: readonly StoryEntry[], now: number | null): { ms: number; to: string } | null {
  const [first] = entries
  const last = entries.at(-1)
  if (!first || !last) return null
  const to = now ?? Date.parse(last.to)
  return { ms: Math.max(0, to - Date.parse(first.from)), to: new Date(to).toISOString() }
}

export const lastSentenceOf = (entries: readonly StoryEntry[]): string | null =>
  entries.findLast((entry) => entry.kind === 'sentence')?.text ?? null
