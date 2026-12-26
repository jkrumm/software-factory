// The provider's offers that have an end (packages/accounts/docs/accounts.md §Offers): a line in offers.json, written by an
// agent from the provider's help pages, since no answer of the provider names a free reset. Read as text, so a file that does
// not parse is a warning and no offers, never a CLI that does not start. Pure.
import file from './offers.json' with { type: 'text' }
import type { ResetEntry } from './history.ts'

export type OfferKind = 'reset' | 'price'

export interface Offer {
  id: string
  kind: OfferKind
  from: number
  to: number
  /** how many accounts hold it, or all of them */
  accounts: number | 'all'
  /** a reset of one model's usage only: which; absent for a full reset */
  model?: string
  note: string
  /** the offer in one short line for a person, his time zone; without it no page names the offer */
  words?: string
  /** the help page and the day it was read */
  source: string
}

export interface Offers {
  list: Offer[]
  /** the day the help pages were last read; null when the file was not used */
  checkedAt: string | null
  /** why the file was not used (there are then no offers), null when it was */
  warning: string | null
}

const none = (why: string): Offers => ({
  list: [],
  checkedAt: null,
  warning: `offers.json is not used, no offers are known: ${why}`,
})

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

const entry = (v: unknown): Offer | null => {
  const r = v as Record<string, unknown> | null
  if (!r || typeof r !== 'object') return null
  const from = typeof r.from === 'string' ? Date.parse(r.from) : Number.NaN
  const to = typeof r.to === 'string' ? Date.parse(r.to) : Number.NaN
  const { id, kind, accounts, model, note, words, source } = r
  if (!text(id) || !ID.test(id) || (kind !== 'reset' && kind !== 'price') || !(from < to)) return null
  if (accounts !== 'all' && !(Number.isInteger(accounts) && (accounts as number) > 0)) return null
  if (!text(note) || !text(source) || (model !== undefined && !text(model)) || (words !== undefined && !text(words)))
    return null
  return {
    id,
    kind,
    from,
    to,
    accounts: accounts as Offer['accounts'],
    note,
    source,
    ...(words ? { words } : {}),
    ...(model ? { model } : {}),
  }
}

/** The text of an offers file: `{checkedAt, offers: [{id, kind, from, to, accounts, model?, note, words?, source}]}`. All or nothing. */
export function parseOffers(source: string): Offers {
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch (e) {
    return none(e instanceof Error ? e.message : String(e))
  }
  const file = raw as { checkedAt?: unknown; offers?: unknown } | null
  const checkedAt = file?.checkedAt
  if (typeof checkedAt !== 'string' || !DAY.test(checkedAt) || Number.isNaN(Date.parse(checkedAt)))
    return none('it needs checkedAt, a day as 2026-12-25')
  if (!Array.isArray(file?.offers)) return none('offers is not a list')
  const list: Offer[] = []
  for (const [i, v] of file.offers.entries()) {
    const o = entry(v)
    if (!o)
      return none(
        `entry ${i + 1} needs an id, kind reset or price, from < to (ISO times), accounts, a note and a source`,
      )
    if (list.some((other) => other.id === o.id)) return none(`entry ${i + 1} repeats the id ${o.id}`)
    list.push(o)
  }
  return { list, checkedAt, warning: null }
}

/** The offers this build ships with. */
export const shippedOffers = (): Offers => parseOffers(file)

export const offerRuns = (o: Pick<Offer, 'from' | 'to'>, ms: number): boolean => ms >= o.from && ms < o.to

export interface OfferStatus {
  id: string
  kind: OfferKind
  from: string
  to: string
  accounts: number | 'all'
  model: string | null
  note: string
  words: string | null
  source: string
  /** a reset only: the accounts whose ledger shows an early reset inside the offer's time */
  used: string[]
  /** of them none is certain: the early reset may be another offer's */
  maybe_used: string[]
}

/**
 * The offers that run now. The ledger names no offer. It reads a reset as one when the weekly figure fell, so an early reset
 * (`manual`) inside a full reset's time is its use, unless it falls inside another reset offer's time too, then "maybe". A
 * reset of one model's usage (`model`) gives back only that usage and cannot be told apart in the ledger: always "maybe".
 */
export function offerStatus(
  list: readonly Offer[],
  resets: Record<string, readonly Pick<ResetEntry, 'at' | 'manual'>[]>,
  nowMs: number,
): OfferStatus[] {
  const resetOffers = list.filter((o) => o.kind === 'reset')
  return list
    .filter((o) => offerRuns(o, nowMs))
    .map((o) => {
      const used: string[] = []
      const maybe: string[] = []
      for (const [id, entries] of Object.entries(o.kind === 'reset' ? resets : {})) {
        const inside = entries.filter((r) => r.manual && offerRuns(o, r.at))
        if (!o.model && inside.some((r) => !resetOffers.some((x) => x !== o && offerRuns(x, r.at)))) used.push(id)
        else if (inside.length) maybe.push(id)
      }
      return {
        id: o.id,
        kind: o.kind,
        from: new Date(o.from).toISOString(),
        to: new Date(o.to).toISOString(),
        accounts: o.accounts,
        model: o.model ?? null,
        note: o.note,
        words: o.words ?? null,
        source: o.source,
        used,
        maybe_used: maybe,
      }
    })
}
