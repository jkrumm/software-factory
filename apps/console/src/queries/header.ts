import { useQuery } from '@tanstack/react-query'
import { useNow } from 'basalt-ui'
import { shotState } from 'basalt-ui/data'
import { isOld } from '@/lib/sealed'
import { accountsQuery } from './figures.ts'
import { atWorkQuery, nowQuery, placesQuery } from './now.ts'

/** Marks an observer as the frame's own: a late read it alone watches does not count toward the dot (`lib/connection.ts`). */
const FRAME = { frame: true }

const lateness = (data: { at: string } | undefined, updatedAt: number, failed: boolean, now: number): boolean =>
  data !== undefined && (failed || isOld(data.at, now, undefined, new Date(updatedAt).toISOString()))

/**
 * What the status at the top right and its panel draw, kept mounted on every page, so opening the panel starts no read.
 * `old` is each read's own: it greys its signs alone.
 */
export function useStatusReads() {
  const now = useNow(30_000)
  const places = shotState(useQuery({ ...placesQuery, meta: { ...placesQuery.meta, ...FRAME } }))
  const accounts = shotState(useQuery({ ...accountsQuery, meta: { ...accountsQuery.meta, ...FRAME } }))
  const day = nowQuery('24h')
  const factory = shotState(useQuery({ ...day, meta: { ...day.meta, ...FRAME } }))
  const work = shotState(useQuery(atWorkQuery))
  return {
    now,
    places: places.data,
    placesOld: lateness(places.data, places.dataUpdatedAt, places.isError, now),
    accounts: accounts.data,
    accountsOld: lateness(accounts.data, accounts.dataUpdatedAt, accounts.isError, now),
    agents: work.data?.agents,
    usual: factory.data?.usualAtWork ?? null,
  }
}
