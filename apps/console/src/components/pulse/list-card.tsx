import { Link } from '@tanstack/react-router'
import type { Phase, QueryStateLike } from 'basalt-ui/cards'
import { QueryState, type SizeClass } from 'basalt-ui/page'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import type { ReactNode } from 'react'

export const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** A link whose hit area is its whole row (the row is `relative`). */
export const ROW_LINK =
  'block min-h-6 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring after:ring-inset'

/** One line of a list; the tablet's and the desk's have no padding, so each screen holds every answer. */
export const LINE = 'relative flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm'
export const LINE_DENSE = 'relative flex min-w-0 items-center gap-2 rounded-md px-2 text-sm'

/** The lines a list shows before it says how many more there are. */
export const roomFor = (size: SizeClass): number => ({ compact: 5, medium: 3, expanded: 4 })[size]

/** The line under a list that holds more than it shows. */
export function MoreLink({ to, children }: { to: '/needs-you' | '/reading'; children: ReactNode }) {
  return (
    <Link to={to} className={`${LINK} inline-flex min-h-6 items-center self-start px-2 text-sm underline`}>
      {children}
    </Link>
  )
}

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

/** The frame of one short list: its title, its phase and the line that says why it is empty. */
export function ListCard({
  name,
  title,
  label,
  info,
  query,
  empty,
  cause,
  height,
  children,
}: {
  name: string
  title: string
  /** the noun a failed read names: "Could not load <label>." */
  label: string
  info: string
  query: QueryStateLike | Phase | 'loading'
  empty: boolean
  cause: string
  /** the skeleton's height, near the loaded one */
  height: number
  children: ReactNode
}) {
  // a query's empty arm is decided by `when`; a `Phase` applies `empty` whenever it is set, so it is set only when empty
  const arm =
    typeof query !== 'string' && 'isPending' in query ? { when: () => empty, cause } : empty ? { cause } : null
  return (
    <Card flush data-testid={name} data-shot={name} className="min-w-0">
      <CardBand title={title} headingLevel={2} wrap info={info} />
      {typeof query !== 'string' && isFailed(query) ? (
        <LoadFailed query={query} label={label} />
      ) : (
        <CardPhase phase={query} empty={arm} className="flex flex-col" skeleton={{ height }}>
          <Inset className="grow">
            <div className="flex flex-col gap-1 py-2 pr-1">{children}</div>
          </Inset>
        </CardPhase>
      )}
    </Card>
  )
}

/** The dot that begins a list line: lit for what is his to act on or read, quiet for the rest. */
export function Dot({ lit }: { lit: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={
        // oxlint-disable-next-line basalt/tw-off-law -- the dot beside a line's title, whose own words carry the state: a Status would add a second word; no basalt-ui gap
        lit ? 'size-2 shrink-0 rounded-full bg-brand' : 'size-2 shrink-0 rounded-full bg-border'
      }
    />
  )
}
