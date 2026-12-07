import type { QueryStateLike } from 'basalt-ui/cards'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import type { ReactNode } from 'react'

export const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** A link whose hit area is its whole row (the row is `relative`). */
export const ROW_LINK =
  'block min-h-6 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring after:ring-inset'

/** The frame of one short list beside the board: its title, its phase and the line that says why it is empty. */
export function ListCard({
  name,
  title,
  info,
  query,
  empty,
  cause,
  height,
  children,
}: {
  name: string
  title: string
  info: string
  query: QueryStateLike
  empty: boolean
  cause: string
  /** the skeleton's height, near the loaded one */
  height: number
  children: ReactNode
}) {
  return (
    <Card flush data-testid={name} data-shot={name} className="min-w-0">
      <CardBand title={title} headingLevel={2} wrap info={info} />
      <CardPhase phase={query} empty={{ when: () => empty, cause }} className="flex flex-col" skeleton={{ height }}>
        <Inset className="grow">
          <div className="flex flex-col gap-1 py-2 pr-1">{children}</div>
        </Inset>
      </CardPhase>
    </Card>
  )
}
