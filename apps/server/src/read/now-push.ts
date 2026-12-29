import type { NowModel, NowPush, ReadChange } from '@software-factory/contract'
import { type PushFeed, pushFeed } from './push-feed.ts'

/** The kinds of change that can alter a count of `GET /v1/now`; of `place` only the host's load. */
const MOVES: ReadonlySet<string> = new Set(['issue', 'decision', 'artifact', 'errand', 'signal', 'queue'])
/** Two changes in a row are both on screen within 5 seconds, the read included. */
const GAP_MS = 3_000

/** The times a read is stamped with move on every read: they are no news by themselves. */
const markOf = (key: string, value: unknown): string =>
  key === 'parts' && typeof value === 'object' && value !== null
    ? JSON.stringify(Object.values(value).map((part: { state?: string }) => part.state))
    : JSON.stringify(value ?? null)

type Sent = ReadonlyMap<string, string>

function frameOf(model: NowModel, before: Sent | null): { push: NowPush | null; sent: Sent } {
  const keys = Object.keys(model).filter((key) => key !== 'at') as (keyof NowModel)[]
  const sent = new Map(keys.map((key) => [key, markOf(key, model[key])] as const))
  if (!before) return { push: { now: model }, sent }
  const moved = keys.filter((key) => before.get(key) !== sent.get(key))
  if (moved.length === 0) return { push: null, sent }
  const changed = Object.fromEntries(moved.map((key) => [key, model[key]])) as Partial<NowModel>
  return { push: { changed: { ...changed, at: model.at } }, sent }
}

export type NowFeed = PushFeed<NowPush>

/** The counts of the last day, carried by one connection of the change stream: the whole answer, then the parts that moved. */
export function nowFeed(options: {
  read: () => Promise<NowModel | null>
  heard: (at: number) => void
  now?: () => number
}): NowFeed {
  return pushFeed<NowModel, Sent, NowPush>({
    ...options,
    moves: (change: ReadChange) => MOVES.has(change.kind) || (change.kind === 'place' && change.subject === 'load'),
    gapMs: GAP_MS,
    frame: frameOf,
    failed: { failed: true },
    what: 'counts',
  })
}
