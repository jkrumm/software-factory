import { NOW_AWAY_MS } from '@software-factory/contract'
import { persisted, type StorageLike, useControl } from 'basalt-ui'
import { useEffect } from 'react'

/**
 * The absence the tab's last visit mark ended, kept while the away head is on screen: twenty minutes, or until he opens
 * a place other than the Overview or Look at (`/results/look`). Its `since` goes to `GET /v1/now`, so a later poll does not lose the head.
 */

const SHOWN_MS = 20 * 60_000

interface Away {
  since: string
  until: number
}

const tab: StorageLike | undefined = globalThis.sessionStorage

const away = persisted<Away | null>('console:away', { version: 1, initial: null, ...(tab ? { storage: tab } : {}) })

// how often he has left the first screen: a mark's answer may arrive after he did
let leaves = 0

/**
 * Called as a visit mark is posted; its answer goes to the returned function. An absence of two hours or more is kept,
 * unless he left the first screen while the mark was on its way; a shorter one changes nothing.
 */
export function markingVisit(): (answer: { awayFrom: string | null; awayMs: number }) => void {
  const posted = leaves
  return ({ awayFrom, awayMs }) => {
    if (leaves === posted && awayFrom !== null && awayMs >= NOW_AWAY_MS)
      away.set({ since: awayFrom, until: Date.now() + SHOWN_MS })
  }
}

/** The Overview and the whole of its "Look at": the absence stands on both. */
const HEAD: ReadonlySet<string> = new Set(['/', '/results/look'])

/** Whether going from one path to another ends the away head. */
export const endsTheHead = (from: string, to: string): boolean => HEAD.has(from) && !HEAD.has(to)

/** He opened another place. */
export function leftTheHead(): void {
  leaves += 1
  if (away.get()) away.set(null)
}

/** The kept absence, for a test; the screen reads it with `useAwaySince`. */
export const keptAway = (): string | undefined => away.get()?.since

export function useAwaySince(): string | undefined {
  const [kept] = useControl(away)
  const until = kept?.until
  useEffect(() => {
    if (until === undefined) return undefined
    const timer = setTimeout(() => away.set(null), Math.max(0, until - Date.now()))
    return () => clearTimeout(timer)
  }, [until])
  // an expired one is cleared by the timer above, at once after a reload
  return kept?.since
}
