/** Where the owner was in each document he read, kept per browser, the last ones. */
import { persisted } from 'basalt-ui'
import { z } from 'zod'

/** Past this many documents the one read longest ago is read from its top again. */
export const PLACE_LIMIT = 300

/** Oldest written first, so the one to drop is in front. */
const places = persisted<[key: string, top: number][]>('console-reading-places', {
  version: 1,
  initial: [],
  schema: z.array(z.tuple([z.string(), z.number()])),
})

/** The key of a place: one per document and revision, as another revision is another text. */
export const placeKey = (id: string, revision: number): string => `${id}@${revision}`

export const placeOf = (key: string): number => places.get().find(([kept]) => kept === key)?.[1] ?? 0

export function keepPlace(key: string, top: number): void {
  const rest = places.get().filter(([kept]) => kept !== key)
  places.set([...rest, [key, top] as [string, number]].slice(-PLACE_LIMIT))
}
