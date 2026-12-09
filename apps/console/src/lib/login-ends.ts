import type { AccountHealthRow, AccountsView } from '@software-factory/contract'
import { createFormat } from 'basalt-ui'

const format = createFormat({ locale: 'en-GB' })
const round1 = (value: number): number => Math.round(value * 10) / 10
const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

/** A login that ends within this many days is marked: the owner has to log it in again by hand. */
export const LOGIN_WARN_DAYS = 14

export interface LoginEnd {
  id: string
  /** days left, one decimal; 0 once ended; null where the package gave no date (logged out, expiry unreadable) */
  days: number | null
  ended: boolean
  /** the package grades it warn or fail, or it ends within the warning days */
  soon: boolean
  /** the middle of its row: "ends Sun 29 Nov", "ended Sat 5 Dec" or the package's own words */
  text: string
  /** the end of its row: "6.5 d", "ended" or "login" */
  status: string
  tone: 'neutral' | 'warn' | 'bad'
}

const loginDate = (at: string): string => format.date(new Date(at), 'day', { weekday: 'short' })

/**
 * Each enabled account's login as one line: the one the package grades warn or fail with no date (logged out, expiry
 * unreadable) before any date, else the earliest end over the machines that hold it. Soonest first.
 */
export function loginEnds(view: Pick<AccountsView, 'accounts' | 'health'>, now: Date): LoginEnd[] {
  const enabled = new Set(view.accounts.filter((a) => a.enabled).map((a) => a.id))
  const chosen = new Map<string, AccountHealthRow>()
  const needsHim = (row: AccountHealthRow): boolean => row.ends_at === undefined && row.state !== 'ok'
  for (const row of view.health?.rows ?? []) {
    if (row.check !== 'login' || row.id === '-' || !enabled.has(row.id)) continue
    const known = chosen.get(row.id)
    if (known === undefined) chosen.set(row.id, row)
    else if (needsHim(known)) continue
    else if (
      needsHim(row) ||
      (row.ends_at !== undefined && (known.ends_at === undefined || row.ends_at < known.ends_at))
    )
      chosen.set(row.id, row)
  }
  return [...chosen.values()]
    .map((row): LoginEnd => {
      const tone = row.state === 'fail' ? 'bad' : 'warn'
      if (row.ends_at === undefined)
        return {
          id: row.id,
          days: null,
          ended: false,
          soon: row.state !== 'ok',
          text: capital(row.detail || 'no end date read'),
          status: 'login',
          tone: row.state === 'ok' ? 'neutral' : tone,
        }
      const left = (new Date(row.ends_at).getTime() - now.getTime()) / 86_400_000
      const ended = left <= 0
      const days = ended ? 0 : round1(left)
      const soon = ended || left < LOGIN_WARN_DAYS || row.state !== 'ok'
      return {
        id: row.id,
        days,
        ended,
        soon,
        text: `${ended ? 'ended' : 'ends'} ${loginDate(row.ends_at)}`,
        status: ended ? 'ended' : `${days} d`,
        tone: ended || row.state === 'fail' ? 'bad' : soon ? 'warn' : 'neutral',
      }
    })
    .sort((a, b) => (a.days ?? -1) - (b.days ?? -1) || a.id.localeCompare(b.id))
}
