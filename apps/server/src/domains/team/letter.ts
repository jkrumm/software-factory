import { TEAM_IDLE_SHARE_MAX } from '@software-factory/contract'
import { localDay, weekStart } from '../../kernel/clock.ts'
import { MEMBER_NAMES, type MemberName } from '../../kernel/events.ts'
import { ALL, BUDGET, idleShifts, lastLines, openReferrals, pauseState, type TeamEvent } from './record.ts'

/**
 * The owner's daily letter (row tm-letter): built in code from the record, so no model writes a word of it (a member's
 * line is its own end state, quoted). A section is a list of lines; another track appends one to `LETTER_SECTIONS`,
 * adding the facts it reads to `LetterFacts`, and `letterOf` stays as it is. Pure: the same facts give the same text.
 */

/** Where a tap on the day's letter goes: the Console's Needs-you page, with the day so the first visit by it is logged as the letter's open. */
export const letterLink = (base: string, day: string): string => `${base.replace(/\/+$/, '')}/needs-you?letter=${day}`

/** The most lines a letter has; the last one counts what did not fit. */
export const LETTER_MAX_LINES = 10
/** The longest line; a longer one is cut with `…`. */
export const LETTER_LINE_MAX = 160

/** How long a member's line and a `needs-owner` end are news: since the letter before. */
const NEWS_MS = 24 * 3_600_000

const NAMES: Record<MemberName, string> = {
  'queue-manager': 'Queue Manager',
  'basalt-maintainer': 'Basalt Maintainer',
}
const nameOf = (member: string): string => (member === ALL ? 'the team' : (NAMES[member as MemberName] ?? member))

/** A queue switch that is not `run`: of one project, or of the whole queue (`project` null). */
export interface QueuePause {
  project: string | null
  by: string | null
  reason: string | null
}

/** A Report that asks for the owner's comments and that he has not opened; `by`: from when its author may take its defaults. */
export interface LetterAsk {
  title: string
  by: Date
}

export interface LetterFacts {
  /** the unopened comment asks, the one whose time comes first first */
  commentAsks: readonly LetterAsk[]
  now: Date
  /** the Pulse's headline line; null: it could not be read */
  headline: string | null
  /** the whole team record */
  events: readonly TeamEvent[]
  queuePauses: readonly QueuePause[]
}

export interface LetterSection {
  key: string
  lines(facts: LetterFacts): string[]
}

const recent = (at: Date, now: Date): boolean => now.getTime() - at.getTime() <= NEWS_MS

/** One line per member: its newest end state line, if it is news. */
function memberLines({ events, now }: LetterFacts): string[] {
  const lines = lastLines(events)
  return MEMBER_NAMES.map((member) => {
    const name = NAMES[member]
    const last = lines[member]
    if (!last || !recent(last.at, now)) return `${name} - no shift in 24 h`
    return last.line.startsWith(name) ? last.line : `${name} - ${last.line}`
  })
}

/** Every stop someone set: of the team or a member, and of the queue. A budget park is the budget line's. */
function pauseLines({ events, now, queuePauses }: LetterFacts): string[] {
  const set = pauseState(
    events.filter((event) => event.kind !== 'budget_parked'),
    now,
  )
  const team = [...(set.all ? [[ALL, set.all] as const] : []), ...Object.entries(set.members)]
  return [
    ...team.map(([target, pause]) => `Paused: ${nameOf(target)} by ${pause.by}: ${pause.reason}`),
    ...queuePauses.map(
      (pause) =>
        `Drain: ${pause.project ?? 'the whole queue'} by ${pause.by ?? 'nobody recorded'}: ${pause.reason ?? 'no reason given'}`,
    ),
  ]
}

/** The members parked by their budget, and those past 80 percent of it this week. */
function budgetLines({ events, now }: LetterFacts): string[] {
  // without the pauses someone set, which would hide a park under a stop of the whole team
  const parked = pauseState(
    events.filter((event) => event.kind !== 'paused'),
    now,
  ).members
  const week = localDay(weekStart(now))
  const named = MEMBER_NAMES.flatMap((member) => {
    const facts = events.findLast(
      (event) =>
        event.member === member &&
        (event.kind === 'budget_warned' || event.kind === 'budget_parked') &&
        event.payload.week === week,
    )
    if (facts?.kind !== 'budget_warned' && facts?.kind !== 'budget_parked') return []
    const { spent, budget } = facts.payload
    return parked[member]?.by === BUDGET
      ? [`${NAMES[member]} parked, ${spent} of ${budget} $ spent`]
      : [`${NAMES[member]} past 80 % of its ${budget} $ week`]
  })
  return named.length === 0 ? [] : [`Budget: ${named.join('; ')}`]
}

/** What waits on the owner from the team, in one line: shifts that ended `needs-owner` and referrals past their date. */
function ownerLines({ events, now }: LetterFacts): string[] {
  const asking = new Set(
    events.flatMap((event) =>
      event.kind === 'shift_logged' && event.payload.endState === 'needs-owner' && recent(event.at, now)
        ? [nameOf(event.member)]
        : [],
    ),
  )
  const overdue = openReferrals(events, now).filter((referral) => referral.overdue)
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
      ? `defaults from ${localDay(first.by)} ${String(first.by.getHours()).padStart(2, '0')}:${String(first.by.getMinutes()).padStart(2, '0')}`
      : 'defaults due'
  return [`Your comments: ${head}, ${when}: ${commentAsks.map((ask) => ask.title).join('; ')}`]
}

/** A member whose shifts of 7 days ended `nothing` more often than not: its wake rule is too loose. */
function idleLines({ events, now }: LetterFacts): string[] {
  return MEMBER_NAMES.flatMap((member) => {
    const { shifts, nothing } = idleShifts(events, member, now)
    return shifts > 0 && nothing / shifts > TEAM_IDLE_SHARE_MAX
      ? [`Idle: ${NAMES[member]}, ${nothing} of ${shifts} shifts in 7 days ended nothing`]
      : []
  })
}

/** The registry: the letter's sections in their order. */
const LETTER_SECTIONS: readonly LetterSection[] = [
  { key: 'headline', lines: ({ headline }) => [headline ?? 'The headline could not be read'] },
  { key: 'members', lines: memberLines },
  { key: 'budget', lines: budgetLines },
  { key: 'owner', lines: ownerLines },
  { key: 'comments', lines: commentLines },
  { key: 'idle', lines: idleLines },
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
