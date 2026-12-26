import { NOW_AWAY_MS } from '@software-factory/contract'
import { persisted, type StorageLike, useControl } from 'basalt-ui'
import { useEffect } from 'react'

/**
 * The absence the tab's last visit mark ended, kept while the away head is on screen: twenty minutes, or until he opens
 * another place. Its `since` goes to `GET /v1/now`, so a later poll does not lose the head.
 */

const SHOWN_MS = 20 * 60_000

interface Away {
  since: string
  until: number
}

const tab: StorageLike | undefined = globalThis.sessionStorage

const away = persisted<Away | null>('console:away', { version: 1, initial: null, ...(tab ? { storage: tab } : {}) })

/** A visit mark answered: an absence of two hours or more is kept, a shorter one changes nothing. */
export function markedVisit({ awayFrom, awayMs }: { awayFrom: string | null; awayMs: number }): void {
  if (awayFrom !== null && awayMs >= NOW_AWAY_MS) away.set({ since: awayFrom, until: Date.now() + SHOWN_MS })
}

/** He opened another place. */
export function leftTheHead(): void {
  if (away.get()) away.set(null)
}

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
