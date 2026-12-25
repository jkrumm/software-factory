// The dated factors of what usage counts (packages/accounts/docs/accounts.md §Pool): a line in factors.json, written by an
// agent from the provider's page. Read as text, so a file that does not parse is a warning and factor 1, never a CLI that
// does not start. Pure.
import file from './factors.json' with { type: 'text' }

/** While `from <= t < to` usage counts `factor` times as much toward a weekly limit. */
export interface Factor {
  from: number
  to: number
  factor: number
  note: string
}

export interface Factors {
  list: Factor[]
  /** why the file was not used (every factor is then 1), null when it was */
  warning: string | null
}

const none = (why: string): Factors => ({
  list: [],
  warning: `factors.json is not used, usage counts at factor 1: ${why}`,
})

const entry = (v: unknown): Factor | null => {
  const r = v as Record<string, unknown> | null
  if (!r || typeof r !== 'object') return null
  const from = typeof r.from === 'string' ? Date.parse(r.from) : Number.NaN
  const to = typeof r.to === 'string' ? Date.parse(r.to) : Number.NaN
  const { factor, note } = r
  if (!(from < to) || typeof factor !== 'number' || !(factor > 0 && factor <= 10) || typeof note !== 'string')
    return null
  return { from, to, factor, note }
}

/** The text of a factors file: a JSON list of `{from, to, factor, note}` with ISO times that do not overlap. All or nothing. */
export function parseFactors(text: string): Factors {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    return none(e instanceof Error ? e.message : String(e))
  }
  if (!Array.isArray(raw)) return none('it is not a list')
  const list: Factor[] = []
  for (const [i, v] of raw.entries()) {
    const f = entry(v)
    if (!f) return none(`entry ${i + 1} needs from < to (ISO times), a factor above 0 and at most 10, and a note`)
    if (list.some((o) => f.from < o.to && o.from < f.to)) return none(`entry ${i + 1} overlaps an earlier one`)
    list.push(f)
  }
  return { list, warning: null }
}

/** The factors this build ships with. */
export const shippedFactors = (): Factors => parseFactors(file)

export const factorAt = (list: readonly Factor[], ms: number): number =>
  list.find((f) => ms >= f.from && ms < f.to)?.factor ?? 1
