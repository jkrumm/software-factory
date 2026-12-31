import { pauseWords, PLAN_VERDICT_WORDS, type PlanVerdict } from '@software-factory/contract'
import { localDay } from '../../kernel/clock.ts'
import type { MemberName } from '../../kernel/events.ts'
import { ALL, openReferrals, pauseState, PLANNING, type TeamEvent } from './record.ts'

/**
 * The owner's daily letter (row tm-letter): built in code from the reads and the team record, so no model writes a word
 * of it. A section is a list of lines; another track appends one to `LETTER_SECTIONS`,
 * adding the facts it reads to `LetterFacts`, and `letterOf` stays as it is. Pure: the same facts give the same text.
 */

/** Where a tap on the day's letter goes: the Console's Yours page, with the day so the first visit by it is logged as the letter's open. */
export const letterLink = (base: string, day: string): string => `${base.replace(/\/+$/, '')}/yours?letter=${day}`

/** The most lines a letter has; the last one counts what did not fit. */
export const LETTER_MAX_LINES = 10
/** The longest line; a longer one is cut with `…`. */
export const LETTER_LINE_MAX = 160

/** How long a `needs-owner` end is news: since the letter before. */
const NEWS_MS = 24 * 3_600_000

const NAMES: Record<MemberName, string> = {
  'queue-manager': 'Queue Manager',
  'basalt-maintainer': 'Basalt Maintainer',
  'throughput-manager': 'Throughput Manager',
}
const nameOf = (member: string): string => (member === ALL ? 'the team' : (NAMES[member as MemberName] ?? member))

/** A queue switch that is not `run`: of one project, or of the whole queue (`project` null). */
export interface QueuePause {
  project: string | null
  by: 'owner' | 'orchestrator' | 'owner:hermes' | null
  reason: string | null
  /** set where the product is paused: since when, and the open Issues of it that are not started */
  paused?: { since: string; waiting: number }
}

/** A Report that asks for the owner's comments and that he has not opened; `by`: from when its author may take its defaults. */
export interface LetterAsk {
  title: string
  by: Date
}

/** What the night since the quiet hours began did (`read/letter.ts`). */
export interface LetterNight {
  since: Date
  shipped: number
  /** the longest stretch of an hour or more with nothing ready to start; `to` null: it still runs */
  idle: { from: Date; to: Date | null } | null
  /** nothing is ready to start right now */
  idleNow: boolean
}

/** A plan the letter names, by where it stands (`kernel/plan-state.ts`); a waiting one only when the owner holds it. */
export type LetterPlan = { name: string } & (
  | { state: 'building'; built: number; buildTotal: number }
  /** `until`: the day its last dated read is due; null: no date is known */
  | { state: 'proving'; until: Date | null }
  | { state: 'waiting_on_you' }
  /** it ended since the letter before */
  | { state: 'over'; verdict: PlanVerdict }
)

export interface LetterFacts {
  /** in the roadmap's order */
  plans: readonly LetterPlan[]
  /** the unopened comment asks, the one whose time comes first first */
  commentAsks: readonly LetterAsk[]
  now: Date
  /** the Pulse's headline line; null: it could not be read */
  headline: string | null
  /** the whole team record */
  events: readonly TeamEvent[]
  queuePauses: readonly QueuePause[]
  /** the step hosts that give nothing while the mini waits (`read/host-lines.ts`): only he can open a lid */
  hostLines?: readonly string[]
  /** absent: it could not be read */
  night?: LetterNight
}

export interface LetterSection {
  key: string
  lines(facts: LetterFacts): string[]
}

const recent = (at: Date, now: Date): boolean => now.getTime() - at.getTime() <= NEWS_MS

/** One line listing the most items that fit beside the count of the rest; no items, no line. */
function listLine(head: string, items: readonly string[]): string[] {
  if (items.length === 0) return []
  const listing = (count: number): string => {
    const rest = items.length - count
    return `${head}: ${items.slice(0, count).join(', ')}${rest > 0 ? `, +${rest} more` : ''}`
  }
  let count = items.length
  while (count > 1 && listing(count).length > LETTER_LINE_MAX) count--
  return [listing(count)]
}

const clockTime = (at: Date): string =>
  `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`

function nightLines({ night }: LetterFacts): string[] {
  if (!night) return []
  const { since, shipped, idle } = night
  const empty = idle
    ? `; nothing was ready from ${clockTime(idle.from)} ${idle.to ? `to ${clockTime(idle.to)}` : 'until now'}`
    : ''
  return [`Night: ${shipped} shipped since ${clockTime(since)}${empty}`]
}

const buildingLines = ({ plans }: LetterFacts): string[] =>
  listLine(
    'Building',
    plans.flatMap((plan) => (plan.state === 'building' ? [`${plan.name} ${plan.built}/${plan.buildTotal}`] : [])),
  )

const waitingLines = ({ plans }: LetterFacts): string[] =>
  listLine(
    'Waiting for you',
    plans.flatMap((plan) => (plan.state === 'waiting_on_you' ? [plan.name] : [])),
  )

const overLines = ({ plans }: LetterFacts): string[] =>
  listLine(
    'Over since yesterday',
    plans.flatMap((plan) => (plan.state === 'over' ? [`${plan.name} (${PLAN_VERDICT_WORDS[plan.verdict]})`] : [])),
  )

const provingLines = ({ plans }: LetterFacts): string[] =>
  listLine(
    'Proving',
    plans.flatMap((plan) => {
      if (plan.state !== 'proving') return []
      return [plan.until ? `${plan.name} until ${localDay(plan.until)}` : plan.name]
    }),
  )

/** Every stop someone set: of the team or a member, and of the queue. A budget park is nobody's stop. */
function pauseLines({ events, now, queuePauses }: LetterFacts): string[] {
  const set = pauseState(
    events.filter((event) => event.kind !== 'budget_parked' && event.kind !== 'day_parked'),
    now,
  )
  const team = [...(set.all ? [[ALL, set.all] as const] : []), ...Object.entries(set.members)]
  return [
    ...team.map(([target, pause]) => `Paused: ${nameOf(target)} by ${pause.by}: ${pause.reason}`),
    ...queuePauses.map((pause) =>
      pause.paused && pause.project !== null
        ? pauseWords({ project: pause.project, by: pause.by, ...pause.paused })
        : `Drain: ${pause.project ?? 'the whole queue'} by ${pause.by ?? 'nobody recorded'}: ${pause.reason ?? 'no reason given'}`,
    ),
  ]
}

/** What waits on the owner from the team, in one line: shifts that ended `needs-owner` and referrals past their date. */
function ownerLines({ events, now, night }: LetterFacts): string[] {
  const asking = new Set(
    events.flatMap((event) =>
      event.kind === 'shift_logged' && event.payload.endState === 'needs-owner' && recent(event.at, now)
        ? [nameOf(event.member)]
        : [],
    ),
  )
  // planning's referral that nothing is ready is old news once something is ready again
  const readyAgain = night !== undefined && !night.idleNow
  const overdue = openReferrals(events, now).filter(
    (referral) =>
      referral.overdue &&
      !(readyAgain && referral.to === PLANNING && referral.about.startsWith('the whole queue: ready 0')),
  )
  const parts = [
    ...(asking.size > 0 ? [`${[...asking].join(' and ')} ended needs-owner`] : []),
    ...(overdue.length > 0
      ? [
          `${overdue.length} referral${overdue.length === 1 ? '' : 's'} past due: ${overdue
            .map((referral) => `${referral.about} (${nameOf(referral.to)})`)
            .join(', ')}`,
        ]
      : []),
  ]
  return parts.length === 0 ? [] : [`Needs you: ${parts.join('; ')}`]
}

/** The Reports that ask for his comments and that he has not opened, in one line, with the first time defaults may be taken. */
function commentLines({ commentAsks, now }: LetterFacts): string[] {
  const [first] = commentAsks
  if (!first) return []
  const head = commentAsks.length === 1 ? '1 Report asks' : `${commentAsks.length} Reports ask`
  const when =
    first.by.getTime() > now.getTime()
      ? `defaults from ${localDay(first.by)} ${clockTime(first.by)}`
      : 'defaults due'
  return [`Your comments: ${head}, ${when}: ${commentAsks.map((ask) => ask.title).join('; ')}`]
}

/** The registry: the letter's sections in their order. */
const LETTER_SECTIONS: readonly LetterSection[] = [
  { key: 'headline', lines: ({ headline }) => [headline ?? 'The headline could not be read'] },
  { key: 'night', lines: nightLines },
  { key: 'waiting', lines: waitingLines },
  { key: 'building', lines: buildingLines },
  { key: 'proving', lines: provingLines },
  { key: 'over', lines: overLines },
  { key: 'owner', lines: ownerLines },
  { key: 'hosts', lines: ({ hostLines }) => [...(hostLines ?? [])] },
  { key: 'comments', lines: commentLines },
  // last: the one section with no bound of its own, so many drains push out nothing but each other
  { key: 'pauses', lines: pauseLines },
]

const cut = (line: string): string => {
  const flat = line.replace(/\s+/g, ' ').trim()
  return flat.length <= LETTER_LINE_MAX ? flat : `${flat.slice(0, LETTER_LINE_MAX - 1)}…`
}

/** `clean` sees each whole line before it is cut: a redaction must not meet half of what it looks for. */
export function letterOf(
  facts: LetterFacts,
  clean: (line: string) => string = (line) => line,
  sections: readonly LetterSection[] = LETTER_SECTIONS,
): string {
  const lines = sections.flatMap((section) => section.lines(facts)).map((line) => cut(clean(line)))
  if (lines.length <= LETTER_MAX_LINES) return lines.join('\n')
  const kept = lines.slice(0, LETTER_MAX_LINES - 1)
  return [...kept, `+${lines.length - kept.length} more lines: factory read team, factory read flow`].join('\n')
}
