import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchLeft } from '@/lib/api'
import type { LeftOf } from '@/lib/left'
import { streamFed } from './client.ts'

const leftQuery = (of: LeftOf) =>
  liveQuery(queryOptions({ queryKey: ['left', of], queryFn: ({ signal }) => fetchLeft(of, signal) }), streamFed)

/** What a plan, an Issue or a chat left: read again when an Issue or a document changes. */
export function useLeft(of: LeftOf) {
  return useQuery(leftQuery(of))
}
