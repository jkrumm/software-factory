import type { ChainModel } from '@software-factory/contract'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchChain } from '@/lib/api'
import { streamFed } from './client.ts'

/** The answer's own timestamp changes on every request; the graph is rebuilt only when what it draws changes. */
const withoutStamp = ({ at: _at, ...model }: ChainModel) => model

/** The chain's options, shared by the hook and by the routes' preload. */
export const chainQuery = liveQuery(
  queryOptions({ queryKey: ['chain'], queryFn: ({ signal }) => fetchChain(signal) }),
  streamFed,
)

/** The dependency chain across projects. */
export function useChain() {
  return useQuery({ ...chainQuery, select: withoutStamp })
}
