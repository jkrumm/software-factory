import type { Received } from './model.ts'

/** How many of a subject's events and earlier Issues an alert's facts name, and how much of a closing reason. */
export const HISTORY_EVENTS = 10
export const BEFORE_ISSUES = 3
const REASON_CHARS = 300
/**
 * The brief clips a signal's facts at this many characters (`domains/leads/brief.ts`), and the stored facts come back
 * with their keys in jsonb's order, not this one: so the whole of them stays within it, and under `MAX_FACTS_BYTES`.
 */
const FACTS_CHARS = 6_000
/** The lengths a source's long strings are cut to, in turn, until the facts fit. */
const STRING_CAPS = [2_000, 500, 100]
/** What is left of source facts that cut strings did not make fit. */
const CLIPPED_CHARS = 1_500

export interface SubjectEvent {
  at: Date
  status: 'down' | 'up'
}

/** A subject's recorded events before the one being filed, newest first, and its `down`s of the last day and week. */
export interface Firings {
  events: readonly SubjectEvent[]
  day: number
  week: number
}

export interface EarlierIssue {
  issue: string
  /** its cause is told only to an Issue of the same repo: a moved or retuned alert files elsewhere */
  repo: string
  /** how it closed, or its state while it is not closed */
  outcome: string
  shipped: boolean
  reason: string | null
  /** what its lead stated as the cause, on the ship or the close */
  cause: string | null
  /** when it last shipped; null: never */
  shippedAt: string | null
}

/** An alert back within this long of a ship says that the fix did not hold. */
const HELD_MS = 7 * 24 * 60 * 60_000

/** The alert as filed again after a fix: its text says which Issue's fix did not hold, and the cause that Issue stated. */
export function didNotHold(received: Received, evidence: Evidence | null, now: Date): Received {
  if (!evidence || evidence === 'unread') return received
  const earlier = evidence.before.find(
    (one) =>
      one.repo === received.signal.repo &&
      one.shippedAt !== null &&
      now.getTime() - Date.parse(one.shippedAt) <= HELD_MS,
  )
  if (!earlier?.shippedAt) return received
  const cause = earlier.cause?.replace(/[.\s]+$/, '')
  const said = [
    `The fix of ${earlier.issue}, shipped ${earlier.shippedAt.slice(0, 10)}, did not hold.`,
    ...(cause ? [`Its cause was: ${cause}.`] : []),
  ].join(' ')
  const { signal } = received
  return { ...received, signal: { ...signal, text: [signal.text, said].filter(Boolean).join('\n\n') } }
}

/** What the factory's own record says of a subject; `unread` when it could not be read. */
export type Evidence = { firings: Firings; before: readonly EarlierIssue[] } | 'unread'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// All reach a shell command the lead runs and come from the payload: ids that fit this, times that parse, and every argument
// is quoted whole.
const ALERT_ID = /^[A-Za-z0-9_-]{1,64}$/
function instant(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null
  // epoch seconds or milliseconds, as an unquoted template slot sends them
  const at = /^\d+$/.test(value) ? new Date(Number(value) * (value.length <= 10 ? 1000 : 1)) : new Date(value)
  return Number.isNaN(at.getTime()) ? null : at.toISOString()
}

/** The payload's `window` as `[start, end]`; a held firing keeps the payload under `details`. */
function windowOf(facts: unknown): [string | null, string | null] {
  const own = isRecord(facts) ? facts : {}
  const window = isRecord(own.window)
    ? own.window
    : isRecord(own.details) && isRecord(own.details.window)
      ? own.details.window
      : {}
  return [instant(window.start), instant(window.end)]
}

/**
 * Whether the window the alert was evaluated over was over by `since`: it saw nothing that happened after. A payload with
 * no readable end (Kuma sends none) says nothing of what it saw, so it never counts as ended.
 */
export function alertEndedBy(facts: unknown, since: Date): boolean {
  const [, end] = windowOf(facts)
  return end !== null && Date.parse(end) <= since.getTime()
}

/** Where the window the alert was evaluated over began; null where the payload has no readable start. */
export function alertWindowStart(facts: unknown): Date | null {
  const [start] = windowOf(facts)
  return start === null ? null : new Date(start)
}

/** How long a subject must be up before its alert counts as over, when the payload names no window. */
export const DEFAULT_ALERT_WINDOW_MS = 5 * 60_000
const MIN_ALERT_WINDOW_MS = 60_000
const MAX_ALERT_WINDOW_MS = 60 * 60_000

/**
 * The alert's own interval: the window it was evaluated over, `end` minus `start` of the payload's `window` (HyperDX),
 * between a minute and an hour. A payload with no window (Kuma sends none) gets the default.
 */
export function alertWindowMs(facts: unknown): number {
  const [start, end] = windowOf(facts)
  const span = start && end ? Date.parse(end) - Date.parse(start) : Number.NaN
  if (!(span > 0)) return DEFAULT_ALERT_WINDOW_MS
  return Math.min(Math.max(span, MIN_ALERT_WINDOW_MS), MAX_ALERT_WINDOW_MS)
}

/** One argument of a shell command, whatever it holds. */
const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`

const call = (tool: string, args: Record<string, string>): string =>
  `agw hdx query ${tool} ${quoted(JSON.stringify(args))}`

/** A query whose arguments jq builds from another answer of the server, so no one fills them in by hand. */
const chained = (tool: string, from: string, program: string): string =>
  `agw hdx query ${tool} "$(${from} --format json | jq -c ${quoted(program)})"`

/** A HyperDX link ends in the page that shows the alert's query: a dashboard (with the tile), or a saved search. */
const LINKED_PAGE = /\/(dashboards|search)\/([A-Za-z0-9_-]{1,64})\/?$/

/**
 * The queries that show what a log or trace alert saw, built from the alert id, window and link in its facts; null for
 * any other alert. The webhook carries no source id, so each query takes it from the server: the alert's own from the
 * definition the link names, the trace source by its kind.
 */
function lookCommands(facts: unknown): string[] | null {
  if (!isRecord(facts) || typeof facts.alertId !== 'string' || !ALERT_ID.test(facts.alertId)) return null
  const commands = [call('clickstack_get_alert', { id: facts.alertId })]
  const window = isRecord(facts.window) ? facts.window : {}
  const [startTime, endTime] = [instant(window.start), instant(window.end)]
  const times = startTime && endTime ? { startTime, endTime } : null
  const url = typeof facts.link === 'string' && URL.canParse(facts.link) ? new URL(facts.link) : null
  const [, page, id] = (url && LINKED_PAGE.exec(url.pathname)) || []
  const tileId = url?.searchParams.get('highlightedTileId') ?? ''
  if (page === 'dashboards' && id && ALERT_ID.test(tileId)) {
    const tile = { dashboardId: id, tileId }
    // the tile's definition names its source and filter; the second runs them over the window, whatever the source's kind
    commands.push(call('clickstack_get_dashboard_tile', tile))
    if (times) commands.push(call('clickstack_query_tile', { ...tile, ...times }))
  }
  if (page === 'search' && id) {
    const saved = call('clickstack_get_saved_search', { id })
    commands.push(saved)
    if (times) {
      const program = `.text|fromjson|{sourceId,where,whereLanguage:(.whereLanguage//"lucene")}+${JSON.stringify(times)}`
      commands.push(chained('clickstack_search', saved, program))
    }
  }
  if (times) {
    const breakdown = {
      select: [{ aggFn: 'count', alias: 'errors' }],
      where: 'StatusCode:"Error"',
      groupBy: "ServiceName, SpanName, SpanAttributes['error.type']",
      limit: 30,
      ...times,
    }
    const program = `{sourceId:(.text|fromjson|first(.sources[]|select(.kind=="trace")).id)}+${JSON.stringify(breakdown)}`
    // the window's error spans by span name and `error.type`
    commands.push(chained('clickstack_table', 'agw hdx query clickstack_list_sources', program))
  }
  return commands
}

/** The history as the facts say it: the event being filed first, unless the record holds it already (`filing` null). */
function historyOf(firings: Firings, filing: Date | null) {
  const own = filing ? [{ at: filing, status: 'down' as const }] : []
  return {
    events: [...own, ...firings.events]
      .slice(0, HISTORY_EVENTS)
      .map((event) => `${event.at.toISOString()} ${event.status}`),
    firings24h: firings.day + own.length,
    firings7d: firings.week + own.length,
  }
}

const fits = (facts: unknown): boolean => JSON.stringify(facts).length <= FACTS_CHARS

function cut(value: unknown, cap: number): unknown {
  if (typeof value === 'string') return value.length > cap ? `${value.slice(0, cap)}…` : value
  if (Array.isArray(value)) return value.map((item) => cut(item, cap))
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cut(v, cap)])) : value
}

/** The evidence whole, the source's facts as far as they fit beside it (the signal's text holds them too). */
function beside(own: Record<string, unknown>, rest: Record<string, unknown>): Record<string, unknown> {
  const whole = { ...own, ...rest }
  if (fits(whole)) return whole
  // a red job's `log` ends in why it failed: it gives way first, and from its front. Cutting as many characters as the
  // JSON is over always fits (each is at least one in JSON), and may take a few more than needed.
  if (typeof rest.log === 'string') {
    const over = JSON.stringify(whole).length - FACTS_CHARS
    const shorter = { ...whole, log: `…${rest.log.slice(over + 1)}` }
    if (over + 1 < rest.log.length && fits(shorter)) return shorter
  }
  for (const cap of STRING_CAPS) {
    const shorter = { ...own, ...(cut(rest, cap) as Record<string, unknown>) }
    if (fits(shorter)) return shorter
  }
  return { ...own, truncated: true, details: JSON.stringify(rest).slice(0, CLIPPED_CHARS) }
}

/**
 * The alert as filed: its facts gain `history`, `before` and `look`. `source` is the facts as the source sent them;
 * `filing` is when this `down` came, null when the record holds it already (a firing a quiet held).
 */
export function evidenced(
  received: Received,
  source: unknown,
  evidence: Evidence | null,
  filing: Date | null,
): Received {
  const { alert } = received
  if (!alert) return received
  const look = lookCommands(source)
  const own = {
    ...(evidence === 'unread' ? { history: 'could not be read' } : {}),
    ...(evidence && evidence !== 'unread'
      ? {
          history: historyOf(evidence.firings, filing),
          before: evidence.before.map(({ repo, cause, ...earlier }) => ({
            ...earlier,
            reason: earlier.reason?.slice(0, REASON_CHARS) ?? null,
            cause: repo === received.signal.repo ? (cause?.slice(0, REASON_CHARS) ?? null) : null,
          })),
        }
      : {}),
    ...(look ? { look } : {}),
  }
  if (Object.keys(own).length === 0) return received
  const base = isRecord(alert.facts) ? alert.facts : { details: alert.facts }
  const rest = Object.fromEntries(Object.entries(base).filter(([name]) => !(name in own)))
  return { ...received, alert: { ...alert, facts: beside(own, rest) } }
}
