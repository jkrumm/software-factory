import type { Phase, QueryStateLike } from 'basalt-ui/cards'
import { QueryState } from 'basalt-ui/page'
import { Inset } from 'basalt-ui/ui/card'

/** A link whose hit area is its whole row (the row is `relative`). */
export const ROW_LINK =
  'block min-h-6 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring after:ring-inset'

/** The first read failed: nothing to draw under it. */
export const isFailed = (query: QueryStateLike | Phase | 'loading'): boolean => {
  if (typeof query === 'string') return false
  if ('tag' in query) return query.tag === 'error'
  return query.isError && !('data' in query && query.data !== undefined)
}

/**
 * A failed first read in a hand-built frame, which basalt cannot name by its title: `QueryState` names what did not load,
 * says why and offers the retry, inside the card's inset.
 */
export function LoadFailed({ query, label }: { query: QueryStateLike | Phase; label: string }) {
  return (
    <Inset className="grow">
      <QueryState phase={query} tier="section" label={label} />
    </Inset>
  )
}
