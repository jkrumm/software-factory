/**
 * The Work list's filters keep short names in the address (`?state=ready&reason=tests`, what the Pulse links) where
 * basalt's table codec writes `f.state` and `f.reason`: this renames those params and leaves the codec's rules alone.
 */
const FILTER_PARAMS = ['state', 'reason', 'project', 'origin', 'station', 'product'] as const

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

/** Work filtered to one project, what a project's page links for its Issues; `done` is the Done tab, what closed. */
export const projectWorkSearch = (project: string, tab?: 'done') => (tab ? { as: tab, project } : { project })
