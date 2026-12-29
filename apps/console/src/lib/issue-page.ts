import { format } from './format.ts'
import {
  type ChainModel,
  type ChainNode,
  type ReadIssueDetail,
  ISSUE_KINDS,
  ISSUE_OUTCOMES,
  type IssueKind,
  lowerFirst,
  waitTimeWords,
} from '@software-factory/contract'
import type { LozengeState } from '@/components/kit/lozenge'
import type { Tone } from '@/components/kit/tone'
import type { Step } from '@/components/kit/step-rail'
import { attemptOf, originWords } from './issue.ts'
import { standingState } from './standing.ts'
import { aboutLine, plainLine } from './plain.ts'
import { ageWords } from './age.ts'

/** The pure data of the Issue page's tabs and charts: shapes the API's detail for the screen, adds no figure of its own. */

type Ship = ReadIssueDetail['shipping'][number]

export const TAB_KEYS = ['way', 'overview', 'activity', 'evidence', 'checkpoints'] as const
export type TabKey = (typeof TAB_KEYS)[number]

export const TAB_LABEL: Record<TabKey, string> = {
  way: 'Its way',
  overview: 'Overview',
  activity: 'History',
  evidence: 'Evidence',
  checkpoints: 'Asks',
}

/** The tab a URL value names; anything unknown or missing is none, and the page takes the one of its state. */
export const tabOf = (value: unknown): TabKey | undefined => TAB_KEYS.find((key) => key === value)

/** The bare address of a change: its way once it is closed, else the overview. */
export const defaultTab = (closed: boolean): TabKey => (closed ? 'way' : 'overview')

/** The tabs in the order the page offers them: its way first for a closed change, second for an open one. */
export const tabOrder = (closed: boolean): readonly TabKey[] =>
  closed ? TAB_KEYS : ['overview', 'way', ...TAB_KEYS.filter((key) => key !== 'way' && key !== 'overview')]

/** What the lozenge shows: the outcome once the Issue closed with a known one, else the count it stands in. */
export function lozengeStateOf(issue: Pick<ReadIssueDetail, 'state' | 'outcome' | 'stands'>): LozengeState {
  const standing = standingState(issue.stands)
  if (standing) return standing
  return ISSUE_OUTCOMES.find((outcome) => outcome === issue.outcome) ?? 'closed'
}

/** The Issue's kind when it is one of the five known, else null. */
export const kindOf = (kind: string | null): IssueKind | null => ISSUE_KINDS.find((known) => known === kind) ?? null

export type ActivityStep = Step & { kind: string }
export interface ActivityGroup {
  key: string
  title: string
  steps: ActivityStep[]
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const FAILED_KINDS = new Set(['stalled', 'regressed'])

/** "9 Nov 14:02": History's own times, a day and a minute. */
const dayWords = (date: Date): string =>
  `${date.getDate()} ${MONTHS[date.getMonth()]} ${format.time(date, { hour12: false, hour: '2-digit', minute: '2-digit' })}`

/** The part of "Stalled: reason" after the first ": "; undefined for the bare "Stalled.". */
const detailOf = (text: string): string | undefined => {
  const index = text.indexOf(': ')
  return index === -1 ? undefined : text.slice(index + 2)
}

/** The event kinds that only move the agents: History leaves them out until asked. */
const AGENT_KINDS = new Set(['admitted', 'lead_started', 'seated', 'noted', 'woken', 'lead_gone'])

/** The lines a person reads History for: all but the agents' own steps. */
export const milestoneLines = (timeline: ReadIssueDetail['timeline']): ReadIssueDetail['timeline'] =>
  timeline.filter((line) => !AGENT_KINDS.has(line.kind))

/** A timeline line as a step, without its duration. */
function stepOf(line: ReadIssueDetail['timeline'][number], index: number, at: string): ActivityStep {
  const failed = FAILED_KINDS.has(line.kind)
  const label = plainLine(line.text)
  return {
    id: `${index}-${line.kind}`,
    kind: line.kind,
    label,
    at,
    failed: failed || undefined,
    detail: failed ? detailOf(label) : undefined,
  }
}

/** History at rest: the milestones, oldest first, with no attempt and no duration. */
export const milestoneActivity = (timeline: ReadIssueDetail['timeline']): ActivityStep[] =>
  milestoneLines(timeline).map((line, index) => stepOf(line, index, dayWords(new Date(line.at))))

/** The figures the closed fold "How the agent worked" says: attempts, active time, turns, cost; never a counted zero. */
export function workedWords(input: {
  attempts: number
  /** null while no working time is counted */
  active: string | null
  turns: number
  cost: string | null
}): string[] {
  if (input.attempts === 0) return ['no attempt yet']
  const plural = (n: number, word: string) => `${format.number(n)} ${word}${n === 1 ? '' : 's'}`
  // an attempt that has only just begun: one phrase, not a row of "not yet"
  if (input.active === null && input.turns === 0 && input.cost === null)
    return [plural(input.attempts, 'attempt'), 'figures not counted yet']
  return [
    plural(input.attempts, 'attempt'),
    input.active === null ? 'no active time yet' : `${input.active} active`,
    input.turns === 0 ? 'no turns yet' : plural(input.turns, 'turn'),
    input.cost ?? 'cost not counted',
  ]
}

/** The reason the cost is a dash. */
export const COST_NOT_COUNTED = 'The usage data has no cost for this Issue yet.'

/** The timeline as steps grouped by attempt; a line with no known attempt joins the previous line's group. */
export function activityGroups(input: {
  timeline: ReadIssueDetail['timeline']
  sessions: ReadIssueDetail['sessions']
  now: number
  closed: boolean
}): ActivityGroup[] {
  const groups: ActivityGroup[] = []
  let current: number | null | undefined
  input.timeline.forEach((line, index) => {
    const attempt = attemptOf(input.sessions, line.session)
    const last = groups.at(-1)
    if (last === undefined || (attempt !== null && attempt !== current)) {
      current = attempt
      groups.push({
        key: `${index}-${attempt === null ? 'before' : `attempt-${attempt}`}`,
        title: attempt === null ? 'Before the first attempt' : `Attempt ${attempt}`,
        steps: [],
      })
    }
    const at = Date.parse(line.at)
    const next = input.timeline[index + 1]
    const end = next ? Date.parse(next.at) : input.closed ? null : input.now
    groups.at(-1)?.steps.push({
      ...stepOf(line, index, dayWords(new Date(at))),
      durationMs: end === null ? undefined : Math.max(0, end - at),
    })
  })
  return groups
}

/** One entry per session, oldest first, for the per-attempt charts. */
export function attemptSeries(sessions: ReadIssueDetail['sessions']): {
  labels: string[]
  workingMs: number[]
  turns: number[]
  tokensOut: number[]
} {
  return {
    labels: sessions.map((_, index) => `Attempt ${index + 1}`),
    workingMs: sessions.map((s) => s.insights.workingMs),
    turns: sessions.map((s) => s.insights.turns),
    tokensOut: sessions.map((s) => s.insights.tokens.output),
  }
}

/** The share of prompt tokens read from the cache; null when no prompt tokens are counted. */
export function cacheShare(tokens: ReadIssueDetail['insights']['tokens']): number | null {
  const total = tokens.cacheRead + tokens.input + tokens.cacheWrite
  return total === 0 ? null : tokens.cacheRead / total
}

type Insights = ReadIssueDetail['insights']

/** The reason a token figure is a dash. */
export const TOKENS_NOT_COUNTED = 'No tokens counted yet.'
/** The reason a tool-call figure is a dash. */
export const TOOL_CALLS_NOT_COUNTED = 'The usage data does not count tool calls.'
/** The reason a subagent figure is a dash. */
export const SUBAGENTS_NOT_COUNTED = 'The usage data has no sessions for this Issue yet.'

/**
 * Whether the token figures are real: any counted token is shown (a floor while `partial`); all zeros is a dash while the
 * counting is partial, and when turns ran.
 */
export function tokensCounted(insights: Pick<Insights, 'partial' | 'turns'> & { tokens: Insights['tokens'] }): boolean {
  const { input, output, cacheRead, cacheWrite } = insights.tokens
  if (input + output + cacheRead + cacheWrite > 0) return true
  return !insights.partial && insights.turns === 0
}

/** Whether the tool-call figure is real: the usage data counts none, so it is a number only when a source says so. */
export const toolCallsCounted = (insights: Pick<Insights, 'toolCalls'>): boolean => insights.toolCalls !== null

/** Dollars as the Issue page shows them: cents under ten, whole dollars above; null is a dash. */
export function dollars(cost: number | null): string | null {
  if (cost === null) return null
  const digits = cost < 10 ? 2 : 0
  return format.money(cost, 'USD', { digits, currencyDisplay: 'narrowSymbol' })
}

/** When the Issue's first triage line was filed: the Issue's creation; an amendment keeps its own time. */
export function triageAt(issue: Pick<ReadIssueDetail, 'createdAt' | 'triage'>, index: number): string {
  return index === 0 ? issue.createdAt : (issue.triage[index]?.at ?? issue.createdAt)
}

/** How often a ship's watch came back regressed: the timeline's lines or the ships' watches, whichever counts more. */
export function regressionCount(issue: Pick<ReadIssueDetail, 'shipping' | 'timeline'>): number {
  const lines = issue.timeline.filter((line) => line.kind === 'regressed').length
  const ships = issue.shipping.filter((ship) => ship.watch?.answer === 'regressed').length
  return Math.max(lines, ships)
}

/** The Asks tab's counts: Decisions, artifacts, notes and what waits on the owner (`atOwner`, the word Needs you uses). */
export function checkpointTally(issue: Pick<ReadIssueDetail, 'asks' | 'artifacts' | 'notes' | 'atOwner'>): {
  decisions: number
  artifacts: number
  notes: number
  open: number
} {
  return {
    decisions: issue.asks.length,
    artifacts: issue.artifacts.length,
    notes: issue.notes.length,
    open: issue.atOwner.decisions.length + (issue.atOwner.review ? 1 : 0),
  }
}

export interface ChainLink {
  node: ChainNode
  closed: boolean
}

const byOpenThenTitle = (a: ChainLink, b: ChainLink): number =>
  Number(a.closed) - Number(b.closed) || a.node.title.localeCompare(b.node.title)

/** The nodes an Issue waits on (`blockedBy`) and the ones waiting on it (`blocks`); open links first, then by title. */
export function chainAround(input: { chain: Pick<ChainModel, 'nodes' | 'edges'>; ref: string }): {
  blockedBy: ChainLink[]
  blocks: ChainLink[]
} {
  const nodes = new Map(input.chain.nodes.map((node) => [node.id, node]))
  const links = (side: 'from' | 'to', other: 'from' | 'to'): ChainLink[] =>
    input.chain.edges
      .filter((edge) => edge[side] === input.ref)
      .flatMap((edge) => {
        const node = nodes.get(edge[other])
        return node ? [{ node, closed: edge.closed }] : []
      })
      .sort(byOpenThenTitle)
  return { blockedBy: links('from', 'to'), blocks: links('to', 'from') }
}

/** The count each tab shows beside its label; null where the tab has none. */
export function tabCounts(
  issue: Pick<ReadIssueDetail, 'timeline' | 'shipping' | 'evidence' | 'asks' | 'artifacts' | 'notes' | 'atOwner'>,
): Record<TabKey, number | null> {
  const tally = checkpointTally(issue)
  return {
    way: null,
    overview: null,
    activity: milestoneLines(issue.timeline).length,
    evidence: issue.shipping.length + issue.evidence.length,
    checkpoints: tally.decisions + tally.artifacts,
  }
}

/** A ship's standing in a few words and the tone it is painted in (the kit's `Tone` members); never green over a statement not met. */
/** Whether the change was tried in use and where it runs; null when the ship said neither. */
export function shownLine({ tried, live }: { tried: 'live' | 'tested' | null; live: string | null }): string | null {
  if (tried === 'tested') return 'Tested, not tried live'
  const where = live ? `Live on ${live}` : null
  if (tried === 'live') return where ? `${where}, tried live` : 'Tried live'
  return where
}

export function shipStatus(ship: Ship): { label: string; tone: 'good' | 'bad' | 'neutral' | 'warn' } {
  if (ship.result === 'refused') return { label: 'Refused', tone: 'bad' }
  const answer = ship.watch?.answer
  if (answer === 'regressed') return { label: 'Regressed', tone: 'bad' }
  if (answer === 'passed') {
    const notMet = ship.acceptance?.filter((line) => line.status !== 'met').length ?? 0
    return notMet > 0 ? { label: `Passed, ${notMet} not met`, tone: 'warn' } : { label: 'Passed', tone: 'good' }
  }
  if (ship.watch !== null && answer === null) return { label: 'Under watch', tone: 'warn' }
  return { label: 'Shipped', tone: 'neutral' }
}

type SessionState = ReadIssueDetail['sessions'][number]['state']

/** The tone each session state is painted in, decided here and nowhere else: never derived from the word. */
export const SESSION_TONES: Record<SessionState, Tone> = {
  starting: 'neutral',
  working: 'accent',
  idle: 'neutral',
  waiting: 'neutral',
  walled: 'warn',
  blocked: 'warn',
  stuck: 'warn',
  dead: 'neutral',
}

/** The tone of a Decision's status lozenge: open waits on the owner, answered is done, withdrawn is quiet. */
export const ASK_TONES: Record<ReadIssueDetail['asks'][number]['status'], Tone> = {
  open: 'warn',
  answered: 'good',
  withdrawn: 'neutral',
}

const artifactNoun = (kind: string): string => `${kind.charAt(0).toUpperCase()}${kind.slice(1)}`

/** What the Issue waits on the owner for: the strip under the title. */
export interface Waiting {
  kind: 'decision' | 'artifact'
  /** the Decision's or the artifact's id */
  id: string
  /** what to do, one sentence */
  what: string
  /** the button's words */
  action: string
  /** since when it waits (ISO) */
  since: string
}

/**
 * The first open Decision that is with the owner, else the artifact a review holds for him; null for a closed Issue. What
 * is with him is the server's word (`atOwner`, the rules of Needs you), never guessed from the state or the artifacts.
 */
export function waitingOnYou(issue: Pick<ReadIssueDetail, 'state' | 'asks' | 'atOwner'>): Waiting | null {
  if (issue.state === 'closed') return null
  const { decisions, review } = issue.atOwner
  const ask = issue.asks.find((one) => decisions.includes(one.id))
  if (ask)
    return { kind: 'decision', id: ask.id, what: ask.question, action: 'Answer on Needs you', since: ask.askedAt }
  if (!review) return null
  const noun = artifactNoun(review.kind)
  return {
    kind: 'artifact',
    id: review.artifactId,
    what: `Give your verdict on the ${noun}.`,
    action: `Open the ${noun}`,
    since: review.since,
  }
}

const SIZE_LETTERS: Record<string, string> = { small: 'S', medium: 'M', large: 'L' }

/** Triage's size as its letter; a size this does not know stays as it is. */
export const sizeLetter = (size: string): string => SIZE_LETTERS[size] ?? size

export interface Milestone {
  key: 'filed' | 'settled' | 'started' | 'redo' | 'asked' | 'submitted' | 'shipped' | 'closed'
  label: string
  /** when it happened (ISO); null while it has not */
  at: string | null
  /** `you`: it waits on the owner; `next`: the first one still to come, `later`: what follows it */
  mark: 'you' | 'next' | 'later' | null
}

const filedBy = (origin: string | undefined): string => {
  if (!origin) return 'Filed'
  const words = originWords(origin)
  return `Filed by ${words === 'GitHub' ? words : words.charAt(0).toLowerCase() + words.slice(1)}`
}

/** The latest reopen or regression: a timeline line, or the last ship's watch that came back regressed. */
function redoOf(issue: Pick<ReadIssueDetail, 'timeline' | 'shipping'>): { label: string; at: string } | null {
  const line = issue.timeline.findLast((one) => one.kind === 'reopened' || one.kind === 'regressed')
  const watch = issue.shipping.findLast((ship) => ship.result === 'accepted')?.watch
  const watched = watch?.answer === 'regressed' ? watch.answeredAt : null
  if (watched && (!line || watched > line.at)) return { label: 'Regressed', at: watched }
  return line ? { label: line.kind === 'regressed' ? 'Regressed' : 'Reopened', at: line.at } : null
}

/**
 * Where the Issue stands: what happened, by its date, then what is still to come (filed, triaged, started, submitted,
 * shipped). A step passed over (a later one happened without it) is left out, as is a submit nothing asks for (only a gate
 * Issue is certain to submit). A closed Issue has nothing to come, and one closed without a ship ends in how it closed. A
 * reopen or a regression is a row of its own: the submit and the ship before it stay as history, and are to come again.
 * What waits on the owner is marked as his; nothing is then `next`.
 */
export function milestones(
  issue: Pick<
    ReadIssueDetail,
    'state' | 'outcome' | 'gate' | 'createdAt' | 'closedAt' | 'timeline' | 'shipping' | 'triage' | 'asks' | 'atOwner'
  >,
): Milestone[] {
  const { timeline } = issue
  const redo = redoOf(issue)
  const closed = issue.state === 'closed'
  const waiting = waitingOnYou(issue)
  const review = waiting?.kind === 'artifact' ? issue.atOwner.review : null
  const since = (at: string | undefined): boolean => at !== undefined && (!redo || Date.parse(at) > Date.parse(redo.at))
  const first = (kind: string) => timeline.find((line) => line.kind === kind)?.at
  const latest = (kind: string) => timeline.findLast((line) => line.kind === kind)?.at
  // a ship is a timeline line, a row of the Issue's ships, or both
  const ships = issue.shipping.filter((ship) => ship.result === 'accepted')
  const shippedAt = [latest('shipped'), ...ships.map((ship) => ship.at)]
    .filter((at) => at !== undefined)
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .at(-1)
  const times = Math.max(ships.length, timeline.filter((line) => line.kind === 'shipped').length)
  const steps = [
    { key: 'filed', done: filedBy(issue.triage[0]?.origin), todo: 'It is filed', at: issue.createdAt },
    { key: 'settled', done: 'Triaged', todo: 'It is triaged', at: first('settled') },
    { key: 'started', done: 'Lead started', todo: 'A lead starts', at: first('lead_started') },
    {
      key: 'submitted',
      done: review ? `${artifactNoun(review.kind)} submitted` : 'Submitted for review',
      todo: 'It is submitted for review',
      at: latest('submitted'),
    },
    {
      key: 'shipped',
      done: times > 1 ? `Shipped ${times}×` : 'Shipped',
      todo: shippedAt === undefined ? 'It ships' : 'It ships again',
      at: shippedAt,
    },
  ] as const
  // what a reopen or a regression undid is to come again
  const stands = steps.map((step) =>
    step.key === 'submitted' || step.key === 'shipped' ? since(step.at) : step.at !== undefined,
  )
  const reached = stands.lastIndexOf(true)
  const done: Milestone[] = []
  const ahead: Milestone[] = []
  steps.forEach((step, index) => {
    if (step.at !== undefined) {
      const you = step.key === 'submitted' && review !== null
      done.push({ key: step.key, label: step.done, at: step.at, mark: you ? 'you' : null })
    }
    if (!stands[index] && !closed && index > reached && (step.key !== 'submitted' || issue.gate)) {
      ahead.push({ key: step.key, label: step.todo, at: null, mark: 'later' })
    }
  })
  if (redo) done.push({ key: 'redo', label: redo.label, at: redo.at, mark: null })
  if (waiting?.kind === 'decision') done.push({ key: 'asked', label: 'Decision asked', at: waiting.since, mark: 'you' })
  if (closed && !since(shippedAt))
    done.push({
      key: 'closed',
      label: `Closed: ${issue.outcome?.replaceAll('_', ' ') ?? 'no outcome'}`,
      at: issue.closedAt,
      mark: null,
    })
  done.sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? ''))
  const upcoming = ahead[0]
  if (upcoming && !waiting) upcoming.mark = 'next'
  return [...done, ...ahead]
}

/** The state sentences that only repeat the state chip. */
const SAYS_NOTHING = new Set(['Running: a lead is on it.'])

/** The summary under the title; null where the chips or the strip already say it. */
export function headerSummary(
  issue: Pick<ReadIssueDetail, 'summary' | 'state' | 'asks' | 'atOwner' | 'waitCause'>,
): string | null {
  if (!issue.summary || SAYS_NOTHING.has(issue.summary) || waitingOnYou(issue)) return null
  if (!issue.waitCause?.time) return issue.summary
  // the server's sentence is in its own zone: the count and reason it opens with stay, the wait is written again in the reader's
  const lead = issue.summary.slice(0, issue.summary.indexOf(': ') + 2)
  return `${lead}${lowerFirst(waitTimeWords(issue.waitCause.time))}.`
}

/**
 * The two lines that say what the Issue is, each said once: the header takes the state's summary, else what it is; the
 * overview's "What it is" takes what the header did not.
 */
export function descriptions(
  issue: Parameters<typeof headerSummary>[0] & Pick<ReadIssueDetail, 'about' | 'title' | 'filedTitle'>,
): { header: string | null; overview: string | null } {
  const summary = headerSummary(issue)
  const about = aboutLine(issue.about, issue.title, issue.filedTitle)
  if (summary === null) return { header: about, overview: null }
  return { header: summary, overview: about }
}

/** How long it has waited, in the ages' own units: "2 h", "4 min". */
export const waitedWords = (ms: number): string => (ms < 60_000 ? 'under 1 min' : ageWords(ms).replace(/ ago$/, ''))

export type OptionChip = 'Recommended' | 'Default' | 'Answer'

/** The chips an option of a Decision carries; the recommendation is matched on the label, case-insensitively, whole or as its start. */
export function optionChips(
  option: string,
  ask: Pick<ReadIssueDetail['asks'][number], 'recommendation' | 'default' | 'answer'>,
): OptionChip[] {
  const label = option.trim().toLowerCase()
  const recommendation = ask.recommendation.trim().toLowerCase()
  const chips: OptionChip[] = []
  const next = recommendation.charAt(label.length)
  if (label !== '' && recommendation.startsWith(label) && !/[\p{L}\p{N}]/u.test(next)) chips.push('Recommended')
  if (option === ask.default) chips.push('Default')
  if (option === ask.answer) chips.push('Answer')
  return chips
}

const VERIFY_RESULTS: Record<string, boolean> = { green: true, red: false, blocked: false }

/** Whether a verify run passed; any result but the passing one (red, blocked, unknown) counts as failed. */
export const checkPassed = (result: string): boolean => VERIFY_RESULTS[result] === true
