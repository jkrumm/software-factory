import { type NowModel, type NowPush, PUSHED_NOW_WINDOW } from '@software-factory/contract'
import type { QueryClient } from '@tanstack/react-query'
import type { Scheduler } from 'basalt-ui'
import { atMost, REAL_CLOCK, UNREADABLE_PART_MS } from './at-most.ts'

/** Whether a `now` query is one the stream writes: the last day without a stretch of hours, with or without an absence. */
export const carried = (key: readonly unknown[]): boolean => key[0] === 'now' && key[1] === PUSHED_NOW_WINDOW && !key[3]

/**
 * The carried counts as one absence's answer holds them: what the absence alone words (the sentence and what was done
 * since) stays as it was read, unless something broke, which is said over it.
 */
function withAbsence(held: NowModel, mine: NowModel): NowModel {
  const urgent = held.head?.kind === 'broken'
  return { ...held, head: urgent ? held.head : mine.head, undertakings: mine.undertakings }
}

/**
 * Puts what the stream says of the counts into the cache, so no page asks for them again. Undefined: a frame that did not
 * parse. While nothing is held the whole read is asked for, at most once a minute.
 */
export function nowTaker(
  client: QueryClient,
  clock: Scheduler = REAL_CLOCK,
): (push: NowPush | undefined) => Promise<void> {
  let held: NowModel | null = null
  const readWhole = atMost(() => void client.invalidateQueries({ queryKey: ['now'] }), UNREADABLE_PART_MS, clock)
  return async (push) => {
    if (push && 'now' in push) held = push.now
    else if (push && 'changed' in push && held) held = { ...held, ...push.changed }
    else held = null
    const current = held
    if (!current) return readWhole.call()
    const mine = { predicate: (query: { queryKey: readonly unknown[] }) => carried(query.queryKey) }
    // a read on its way began before this: it would put an older answer back
    await client.cancelQueries(mine)
    for (const query of client.getQueryCache().findAll(mine)) {
      const before = query.state.data as NowModel | undefined
      if (!query.queryKey[2]) client.setQueryData(query.queryKey, current)
      else if (before) client.setQueryData(query.queryKey, withAbsence(current, before))
    }
  }
}
