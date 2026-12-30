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

/** Where he stopped in a document, whatever its revision: the heading he was under and how far down, 0 to 1. */
const stops = persisted<[id: string, stop: { at: string | null; part: number }][]>('console-reading-stops', {
  version: 1,
  initial: [],
  schema: z.array(z.tuple([z.string(), z.object({ at: z.string().nullable(), part: z.number() })])),
})

export const stopOf = (id: string): { at: string | null; part: number } | null =>
  stops.get().find(([kept]) => kept === id)?.[1] ?? null

/** Notes what is known now, under a key of `placeKey` or a document's id; at the top no heading holds. */
export function keepStop(key: string, change: { at?: string | null; part?: number }): void {
  const id = key.split('@')[0] ?? key
  const rest = stops.get().filter(([kept]) => kept !== id)
  const next = { at: null, part: 0, ...stopOf(id), ...change }
  if (next.part < 0.02) next.at = null
  stops.set([...rest, [id, next] as [string, { at: string | null; part: number }]].slice(-PLACE_LIMIT))
}

/** How far down a scroll box is: what is above the view, over all that can be scrolled. */
export const partOf = (top: number, most: number): number => (most > 0 ? Math.min(1, top / most) : 0)
