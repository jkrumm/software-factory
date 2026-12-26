import { AWAY_REASON_PREFIX, type Away, dateIn, hostTimeZone, hourIn } from '../domains/capacity/away.ts'
import type { QueuePause } from '../domains/team/letter.ts'
import {
  type AwayLetterFacts,
  awayLetterOf,
  LETTER_SINCE_MS,
  type LetterCredit,
  type LetterDrain,
  type LetterIncident,
  type LetterLogin,
  type LetterParked,
  type LetterShipped,
} from '../domains/capacity/away-letter.ts'
import { letterPageKey, redact } from '../domains/checkpoints/page.ts'
import { OWNER_DAY_HOUR } from '../kernel/clock.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import type { CheckpointDeps } from './checkpoints.ts'
import { APPROVED_RUN_STALE_MS } from './checkpoints-approve.ts'
import { type AwayParked, awayParked, awayRecord } from './checkpoints-away.ts'

/**
 * What the away letter reads besides the checkpoints and the record: each a read the factory already has (the Pulse and the flow
 * counts, the accounts' health, the incident pages, the credit cap against the spend, the drains the away holds). A source that
 * fails costs its section, never the letter.
 */
export interface AwayLetterSources {
  /** the last 24 hours' ships against the median day of the last seven, and the ready and queued Issues */
  shipped(now: Date): Promise<LetterShipped>
  /** every login and token with the time it ends (`factory accounts status`, the health rows' `ends_at`) */
  logins(now: Date): Promise<readonly LetterLogin[]>
  /** the incidents whose page went out since `since`, and how each stands */
  incidents(input: { since: Date; now: Date }): Promise<readonly LetterIncident[]>
  /** the cap against the spend; null with no cap */
  credit(now: Date): Promise<LetterCredit | null>
  /** the queue switches the away record holds */
  drains(now: Date): Promise<readonly LetterDrain[]>
}

export interface AwayLetterDeps extends CheckpointDeps {
  letter: AwayLetterSources
}

/** A letter as the owner reads it: its date, its text, and whether it is the sent one or a preview. */
export interface AwayLetterRead {
  day: string
  text: string
  /** `log`: the page the queue kept; `preview`: built now, sent nowhere */
  source: 'log' | 'preview'
  status: 'pending' | 'sent' | 'failing' | 'cancelled' | 'preview'
  sentAt: Date | null
}

/** The queue switches the away record holds: the drains whose reason is the away's (`away until <date>`). */
export const awayDrains = (pauses: readonly QueuePause[]): LetterDrain[] =>
  pauses
    .filter((pause) => pause.reason?.startsWith(AWAY_REASON_PREFIX) === true)
    .map((pause) => ({ project: pause.project ?? 'the whole queue', reason: pause.reason }))

/** A read of the letter's that fails says so in its section (`unread`) and in the log; the letter still goes. */
const settled = async <T, U>(what: string, read: () => Promise<T>, unread: U): Promise<T | U> => {
  try {
    return await read()
  } catch (cause) {
    reportLine('warn', `away letter: ${what} could not be read: ${String(cause)}`, 'away_letter.read_failed')
    return unread
  }
}

/**
 * What came of the one run a signed command gets, in the letter's words. Null while it is still the signature's: not begun,
 * or going and younger than the age at which a run counts as lost.
 */
function signedTrouble(errand: AwayParked['errands'][number], now: Date): string | null {
  if (errand.approvedAt === null) return null
  switch (errand.runStatus) {
    case 'running':
      return errand.runAt !== null && now.getTime() - errand.runAt.getTime() < APPROVED_RUN_STALE_MS
        ? null
        : 'cut off, no result'
    case 'failed':
    case 'timeout':
      return `signed command ${errand.runStatus}`
    // exit 0 with the check still needed: recorded as done, then cleared
    case 'done':
    case null:
      return 'ran, still needed'
  }
}

/** The facts of the letter at `now`: the park query, and the reads of `deps.letter`, each read once, side by side. */
async function awayLetterFacts(deps: AwayLetterDeps, now: Date): Promise<Result<AwayLetterFacts, PortError>> {
  const parked = await awayParked(deps)
  if (!parked.ok) return err(portError('unreadable', JSON.stringify(parked.error)))
  const { letter } = deps
  const since = new Date(now.getTime() - LETTER_SINCE_MS)
  const [shipped, logins, incidents, credit, drains] = await Promise.all([
    settled('shipped', () => letter.shipped(now), null),
    settled('logins', () => letter.logins(now), null),
    settled('incidents', () => letter.incidents({ since, now }), null),
    settled('credit', () => letter.credit(now), 'unread' as const),
    settled('drains', () => letter.drains(now), null),
  ])
  const waiting: LetterParked[] = [
    ...parked.value.decisions.map((d) => ({ class: 'Decision' as const, issue: d.issue, ageMinutes: d.ageMinutes })),
    ...parked.value.gates.map((g) => ({ class: 'gate' as const, issue: g.issue, ageMinutes: g.ageMinutes })),
  ]
  // an Errand he signed for is no wait of his until its one run did not do it; those are named first
  const hands = parked.value.errands
    .flatMap((e) => {
      const trouble = e.signed ? signedTrouble(e, now) : null
      if (e.signed && trouble === null) return []
      const summary = trouble === null ? e.summary : `${trouble}: ${e.summary}`
      return [{ issue: e.issue, summary, ageMinutes: e.ageMinutes, failed: trouble !== null }]
    })
    .sort((a, b) => Number(b.failed) - Number(a.failed) || b.ageMinutes - a.ageMinutes)
  return ok({
    now,
    shipped,
    parked: [...waiting, ...hands.map((e) => ({ class: 'Errand' as const, issue: e.issue, ageMinutes: e.ageMinutes }))],
    errands: hands.map(({ issue, summary, ageMinutes }) => ({ issue, summary, ageMinutes })),
    logins,
    incidents,
    credit,
    drains,
  })
}

/** The letter's text: the facts through the one text builder, every line redacted as a page's are. */
async function buildAwayLetter(deps: AwayLetterDeps, now: Date): Promise<Result<string, PortError>> {
  const facts = await awayLetterFacts(deps, now)
  return facts.ok ? ok(awayLetterOf(facts.value, redact)) : facts
}

export type LetterPlanned = 'not_due' | 'planned' | 'kept'

/**
 * From 07:00 in the record's `letterTz`, while the record is active and lets the letter reach him, the day's letter is built once
 * and put in the page queue under its date: the queue claims it, retries a failed send, sends it at least once and never twice.
 * Built once means the same words on every retry. Nothing is planned for `reach: none`.
 */
export async function planAwayLetter(deps: AwayLetterDeps, away: Away): Promise<Result<LetterPlanned, PortError>> {
  const now = deps.clock.now()
  if (away.reach !== 'letter' || hourIn(now, away.letterTz) < OWNER_DAY_HOUR) return ok('not_due')
  const day = dateIn(now, away.letterTz)
  const key = letterPageKey(day)
  const stored = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.pageOf(key)))
  if (!stored.ok) return stored
  if (stored.value !== null) return ok('kept')
  const text = await buildAwayLetter(deps, now)
  if (!text.ok) return text
  const planned = await deps.uow.run(async ({ checkpoints }) =>
    ok(
      await checkpoints.planPage(
        {
          key,
          kind: 'letter',
          checkpoint: day,
          issueId: '',
          title: `Factory away ${day}`,
          body: text.value,
          link: deps.consoleUrl,
          actions: [],
        },
        now,
      ),
    ),
  )
  return planned.ok ? ok('planned') : planned
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * `GET /v1/away/letter?date=`: the letter of a date as the log kept it (the page the queue sent or holds), else, for today, the
 * letter built now. Sends nothing and plans nothing. Null: no letter of that date. A date that is no `YYYY-MM-DD` is refused.
 */
export async function readAwayLetter(
  deps: AwayLetterDeps,
  input: { date: string | undefined },
): Promise<Result<AwayLetterRead | null, PortError>> {
  if (input.date !== undefined && !DAY.test(input.date))
    return err(portError('refused', `${input.date} is no date: factory away letter --date 2026-12-09`))
  const now = deps.clock.now()
  const away = await awayRecord(deps)
  const today = dateIn(now, away?.letterTz ?? hostTimeZone())
  const day = input.date ?? today
  const stored = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.pageOf(letterPageKey(day))))
  if (!stored.ok) return stored
  if (stored.value !== null) {
    const { body, status, sentAt } = stored.value
    return ok({ day, text: body, source: 'log', status, sentAt })
  }
  if (day !== today) return ok(null)
  const text = await buildAwayLetter(deps, now)
  return text.ok ? ok({ day, text: text.value, source: 'preview', status: 'preview', sentAt: null }) : text
}
