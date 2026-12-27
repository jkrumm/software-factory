import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchLookAt } from '@/lib/api'
import { queryClient, streamFed } from './client.ts'

/** "Look at": the first five (the Overview), `all=true` (its page) or `seen=true` (what he looked at). */
const lookAtQuery = (params: Record<string, string>) =>
  liveQuery(
    queryOptions({
      queryKey: ['look-at', params],
      queryFn: ({ signal }) => fetchLookAt(new URLSearchParams(params).toString(), signal),
      // the absence window moving is a new key: what is on screen, and what is open over it, stays until it is read
      placeholderData: keepPreviousData,
    }),
    streamFed,
  )

export const useLookAtQuery = (params: Record<string, string>) => useQuery(lookAtQuery(params))

/** He opened something: the stream says nothing of a look, so every list kept is read again, the ones off screen too. */
export const rereadLookAt = () => queryClient.invalidateQueries({ queryKey: ['look-at'], refetchType: 'all' })
