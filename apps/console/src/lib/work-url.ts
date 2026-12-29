import { OTHER_WORK } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'

/**
 * The Work list's filters keep short names in the address (`?station=landing&cause=date`) where
 * basalt's table codec writes `f.state` and `f.reason`: this renames those params and leaves the codec's rules alone.
 */
const FILTER_PARAMS = ['state', 'reason', 'project', 'origin', 'station', 'product', 'cause', 'seat'] as const

type Raw = Record<string, unknown>

interface Codec<S> {
  readonly kind: 'composite'
  readonly fallback: S
  params(key: string): readonly string[]
  decode(key: string, search: Raw): S | undefined
  encode(key: string, value: S): Raw
  equals(a: S, b: S): boolean
}

const OWNED = new Map<string, string>(FILTER_PARAMS.map((name) => [`f.${name}`, name]))
const short = (param: string): string => OWNED.get(param) ?? param

export function shortFilterParams<S>(codec: Codec<S>): Codec<S> {
  return {
    kind: codec.kind,
    fallback: codec.fallback,
    params: (key) => codec.params(key).map(short),
    decode: (key, search) => {
      const mapped: Raw = {}
      for (const param of codec.params(key)) mapped[param] = search[short(param)]
      return codec.decode(key, mapped)
    },
    encode: (key, value) =>
      Object.fromEntries(Object.entries(codec.encode(key, value)).map(([param, raw]) => [short(param), raw])),
    equals: (a, b) => codec.equals(a, b),
  }
}

/** Work filtered to one project, what a project's page links for its Issues; `done` lists what closed. */
export const projectWorkSearch = (project: string, tab?: 'done') => (tab ? { station: 'closed', project } : { project })

// an agent whose station is not known is at work too
export const AT_STATIONS = 'building,checking,reviewing,landing,going_live,unknown'
/** The states of the Work list that was, and the Pulse's words, as the stations that hold them now. */
const STATE_STATIONS: Readonly<Record<string, string>> = {
  running: AT_STATIONS,
  proving: 'proving',
  waiting: 'aside',
  ready: 'can_start',
  held: 'cannot',
  closed: 'closed',
}
const TAB_STATIONS: Readonly<Record<string, string>> = { held: 'cannot', done: 'closed' }

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/**
 * The address of Work for a search of the lists that are gone (the old Work, Queued, At work): their filters stay, as
 * the filters of the one list. Null where the search is already in its words. `project` is left for the route, which
 * knows each repo's product.
 */
export function oldWorkSearch(search: Raw, causes: readonly string[]): Raw | null {
  const { as, state, reason, origin, show, all, series, ...rest } = search
  const stations = text(state)
    .split(',')
    .flatMap((one) => STATE_STATIONS[one] ?? [])
  const station = stations.length > 0 ? stations.join(',') : TAB_STATIONS[text(as)]
  const cause = causes.includes(text(reason)) ? text(reason) : undefined
  if ([as, state, reason, origin, show, all, series].every((one) => one === undefined)) return null
  return { ...rest, ...(station ? { station } : {}), ...(cause ? { cause } : {}) }
}

/** A link into Work narrowed to some stations (comma-joined) and, where given, one product and some causes. */
export const workAt = (station: string, product?: string, cause?: string) =>
  linkOptions({
    to: '/work',
    search: { station, ...(product === undefined ? {} : { product }), ...(cause ? { cause } : {}) } as never,
  })

/**
 * An old `project=a,b` as the product filter: each repo by its product, once. The chain filters by repo, so there a
 * repo of no product keeps its own name.
 */
export function productFilterOfRepos(project: string, productOf: (repo: string) => string, chain: boolean): string {
  const named = project
    .split(',')
    .filter(Boolean)
    .map((repo) => (chain && productOf(repo) === OTHER_WORK ? repo : productOf(repo)))
  return [...new Set(named)].join(',')
}
