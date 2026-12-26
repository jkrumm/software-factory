import { format } from './format.ts'
import type {
  AccountHealthRow,
  AccountMode,
  AccountModeBody,
  AccountRow,
  AccountsView,
  Kpi,
} from '@software-factory/contract'
import type { Tone } from '../components/kit/tone.ts'
import { theMachine } from './machine-names.ts'
import { resetWords } from './strip.ts'

// The Accounts screen's words. Every verdict (state, lane, forecast, ledger, order) is `packages/accounts`': this file only
// words them and builds the bodies of the four intents. No limit, threshold or rule lives here.

/** What the owner calls each mode kind. */
const MODE_WORDS: Record<AccountMode['kind'], string> = {
  normal: 'Normal',
  drain: 'Fill first',
  reserve: 'Reserved',
  paused: 'Paused',
}

/** The tone of each mode kind, decided here and nowhere else: never derived from the word. */
export const MODE_TONES: Record<AccountMode['kind'], Tone> = {
  normal: 'neutral',
  drain: 'accent',
  reserve: 'accent',
  paused: 'warn',
}

/** The mode as a short label: "Fill first", "Holds fable", "Paused"; "Normal" for none. */
export const modeLabel = (mode: Pick<AccountMode, 'kind' | 'for'>): string =>
  mode.kind === 'reserve' ? `Holds ${mode.for ?? 'a model'}` : MODE_WORDS[mode.kind]

/** When the mode ends, in words: "until Sun 18:00", "until the reset", "until cleared". */
export function modeUntil(mode: Pick<AccountMode, 'until' | 'until_at'>, now: Date): string {
  const at = mode.until_at ? resetWords(new Date(mode.until_at).toISOString(), now, 'short') : null
  if (mode.until === 'reset') return at ? `until the reset, ${at}` : 'until the reset'
  if (at) return `until ${at}`
  return 'until cleared'
}

/** Where the mode in force came from. */
export const modeSource = (mode: Pick<AccountMode, 'source'>): string =>
  mode.source === 'override' ? 'Set by hand' : 'In the registry'

/** One limit of an account as the package reports it, read defensively (the contract keeps the record open). */
export interface LimitView {
  key: 'session' | 'weekly_all' | 'weekly_scoped'
  label: string
  percent: number | null
  resetsAt: string | null
}

const LIMIT_KEYS = ['session', 'weekly_all', 'weekly_scoped'] as const

export function limitsOf(row: Pick<AccountRow, 'limits'>): LimitView[] {
  const out: LimitView[] = []
  for (const limit of row.limits) {
    const key = LIMIT_KEYS.find((k) => k === limit.kind)
    if (!key) continue
    const model = typeof limit.model === 'string' ? limit.model : null
    out.push({
      key,
      label: key === 'session' ? '5 h' : key === 'weekly_all' ? 'This week' : `${model ?? 'Scoped'} this week`,
      percent: typeof limit.percent === 'number' ? Math.min(100, Math.max(0, Math.round(limit.percent))) : null,
      resetsAt: typeof limit.resets_at === 'string' ? limit.resets_at : null,
    })
  }
  return out
}

export interface LedgerBar {
  at: string
  weekly: number | null
  manual: boolean
  rule: string | null
}

/** The last resets of an account, oldest first, at most `limit`. */
export function ledgerBars(row: Pick<AccountRow, 'resets'>, limit = 8): LedgerBar[] {
  return [...row.resets]
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-limit)
    .map((r) => ({ at: r.at, weekly: r.weekly === null ? null : Math.round(r.weekly), manual: r.manual, rule: r.rule }))
}

/** The tone of each grade the package gives a health row, decided here and nowhere else. */
const HEALTH_TONES: Record<AccountHealthRow['state'], Tone> = { ok: 'good', warn: 'warn', fail: 'bad' }

export interface LoginLine {
  key: string
  machine: string
  /** what the row checks: the login, or the quota sample the login should be keeping alive */
  label: 'Login' | 'Quota' | 'Reach'
  state: AccountHealthRow['state']
  tone: Tone
  /** the line in words: "Valid until Sun 29 Nov · 6.9 d left", or the package's own detail when it has no date */
  words: string
}

const shortDate = (at: string): string => format.date(new Date(at), 'day', { weekday: 'short' })

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

function loginWords(row: AccountHealthRow, now: Date): string {
  if (row.check !== 'login' || row.ends_at === undefined) return capital(row.detail)
  const date = shortDate(row.ends_at)
  if (new Date(row.ends_at) <= now) return `Expired ${date}`
  // counted from the date, not from the figure stored at the read: the read may be an hour old, the date does not age
  const days = Math.round(((new Date(row.ends_at).getTime() - now.getTime()) / 86_400_000) * 10) / 10
  const left = ` · ${days} d left`
  return `${row.state === 'ok' ? 'Valid until' : 'Ends'} ${date}${left}`
}

/**
 * The login and quota rows of one account, this machine first. The grade of each row is the package's (`health.ts`): nothing
 * here weighs a date against a limit; the words and tones only present it.
 */
export function loginLines(view: Pick<AccountsView, 'health' | 'machine'>, account: string, now: Date): LoginLine[] {
  const rows = (view.health?.rows ?? []).filter((r) => r.id === account && (r.check === 'login' || r.check === 'quota'))
  const place = (r: AccountHealthRow) => (r.machine === view.machine ? 0 : 1)
  return rows
    .toSorted((a, b) => place(a) - place(b) || a.machine.localeCompare(b.machine) || a.check.localeCompare(b.check))
    .map((r) => ({
      key: `${r.machine}/${r.check}`,
      machine: r.machine,
      label: r.check === 'quota' ? 'Quota' : 'Login',
      state: r.state,
      tone: HEALTH_TONES[r.state],
      words: loginWords(r, now),
    }))
}

/** The lines the strip shows: only a login or quota the package grades warn or fail; an ok one adds nothing. */
export const loginAlerts = (view: Pick<AccountsView, 'health' | 'machine'>, account: string, now: Date): LoginLine[] =>
  loginLines(view, account, now).filter((line) => line.state !== 'ok')

/** The worst line of a list as the chip's mark: its label and tone (a fail outranks a warn). */
export function loginMark(lines: LoginLine[]): { label: LoginLine['label']; tone: Tone } | null {
  const worst = lines.find((l) => l.state === 'fail') ?? lines[0]
  return worst ? { label: worst.label, tone: worst.tone } : null
}

export interface MachineNote {
  key: string
  tone: Tone
  words: string
}

/** The rows of a machine as a whole (unreachable) that are not ok, in the package's words. */
const reachRows = (view: Pick<AccountsView, 'health'>): AccountHealthRow[] =>
  (view.health?.rows ?? []).filter((r) => r.id === '-' && r.state !== 'ok')

/** The same rows as lines of the account's sheet, which keeps the raw words. */
export const reachLines = (view: Pick<AccountsView, 'health'>): LoginLine[] =>
  reachRows(view).map((r) => ({
    key: `${r.machine}/${r.check}`,
    machine: r.machine,
    label: 'Reach',
    state: r.state,
    tone: 'neutral',
    words: r.detail,
  }))

/**
 * A machine that cannot be reached, in one sentence: grey for the other machine, red only when this one cannot read its own
 * accounts. A warning on the other machine means it answered by its second path, so there is nothing to say.
 */
export function machineNotes(view: Pick<AccountsView, 'health' | 'machine'>, now: Date): MachineNote[] {
  return reachRows(view).flatMap((r): MachineNote[] => {
    const key = `${r.machine}/${r.check}`
    const name = theMachine(r.machine)
    if (r.machine === view.machine)
      return [{ key, tone: 'bad', words: `${name} cannot read its own accounts, so these figures are old.` }]
    if (r.state !== 'fail') return []
    const words = r.since
      ? `${name} is away since ${resetWords(r.since, now, 'long')}, its last reading counts until then.`
      : `${name} is away, its last reading counts until it is back.`
    return [{ key, tone: 'neutral', words }]
  })
}

/** The four intents, named by what the owner wants; each builds the body of `POST /v1/accounts/:id/mode`. */
export type Intent = 'fill-first' | 'hold-for-a-model' | 'pause'

export interface ExpiryChoice {
  key: string
  label: string
  /** `until` of the body: an ISO time, `reset`, or undefined for until cleared */
  until: (now: Date) => string | undefined
}

const hours = (n: number): ExpiryChoice => ({
  key: `${n}h`,
  label: `${n} h`,
  until: (now) => new Date(now.getTime() + n * 3_600_000).toISOString(),
})
const TO_RESET: ExpiryChoice = { key: 'reset', label: 'To the reset', until: () => 'reset' }
const WEEK: ExpiryChoice = {
  key: '1w',
  label: '1 week',
  until: (now) => new Date(now.getTime() + 7 * 86_400_000).toISOString(),
}
const UNTIL_CLEARED: ExpiryChoice = { key: 'cleared', label: 'Until I clear it', until: () => undefined }

/** Each intent's expiry choices, the default first; Fill first has the reset only. */
export const EXPIRIES: Record<Intent, readonly [ExpiryChoice, ...ExpiryChoice[]]> = {
  'fill-first': [TO_RESET],
  'hold-for-a-model': [TO_RESET, WEEK, UNTIL_CLEARED],
  pause: [hours(4), hours(1), TO_RESET, UNTIL_CLEARED],
}

export const INTENT_LABELS: Record<Intent, string> = {
  'fill-first': 'Fill first',
  'hold-for-a-model': 'Hold for a model',
  pause: 'Pause',
}

/** The model a reserve starts from: the one the account holds now, else `fable`. */
export const defaultHoldModel = (row: Pick<AccountRow, 'mode' | 'reserve'>): string =>
  row.reserve?.for ?? row.mode.for ?? 'fable'

/** The body of an intent; null when a Hold for a model has no model. */
export function intentBody(intent: Intent, expiry: ExpiryChoice, now: Date, model: string): AccountModeBody | null {
  const until = expiry.until(now)
  const base = { why: 'set in the Console', ...(until === undefined ? {} : { until }) }
  if (intent === 'fill-first') return { mode: 'drain', ...base }
  if (intent === 'pause') return { mode: 'paused', ...base }
  const trimmed = model.trim()
  return trimmed === '' ? null : { mode: 'reserve', for: trimmed, ...base }
}

/**
 * Quota used at reset, from the figures read beside `queue_wait_p90`: the share and the resets under it; `unread` with the
 * reason when the ledger could not be read; null when the window had no reset. Not a KPI: no target judges it, so no history is kept.
 */
export function quotaAtReset(
  kpis: readonly Pick<Kpi, 'key' | 'beside'>[],
): { share: number; resets: number } | { unread: string } | null {
  const beside = kpis.find((k) => k.key === 'queue_wait_p90')?.beside ?? []
  const figure = beside.find((p) => p.key === 'quota_at_reset')
  if (figure) return { share: figure.value, resets: figure.count ?? 0 }
  const unread = beside.find((p) => p.key === 'quota_ledger_unread')
  return unread ? { unread: unread.label } : null
}
