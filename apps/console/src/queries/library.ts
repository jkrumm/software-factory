import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { useEffect, useState } from 'react'
import { fetchArtifactSearch, fetchLibrary } from '@/lib/api'
import { streamFed, warm } from './client.ts'

const libraryQuery = (product: string, past: boolean) =>
  liveQuery(
    queryOptions({
      queryKey: ['library', product, past ? 'past' : 'current'],
      queryFn: ({ signal }) => fetchLibrary({ product, past }, signal),
    }),
    streamFed,
  )

/** The documents in one order; a change of product keeps the last list on screen until the next is there. */
export function useLibrary(product: string, enabled = true) {
  return useQuery({ ...libraryQuery(product, false), placeholderData: keepPreviousData, enabled })
}

/** Fills the cache of the unnarrowed library, which the command palette opens with. */
export function prefetchLibrary(): void {
  warm(libraryQuery('', false))
}

/** The past documents by month, read only once he unfolds them. */
export function usePastDocuments(product: string, enabled: boolean) {
  return useQuery({ ...libraryQuery(product, true), enabled })
}

/** The shortest words the text is searched for, and how long typing must rest. */
export const SEARCH_MIN = 3
const PATIENCE_MS = 150

/** The words once typing has rested, trimmed. */
export function useRested(words: string): string {
  const [rested, setRested] = useState(words)
  useEffect(() => {
    const timer = setTimeout(() => setRested(words), PATIENCE_MS)
    return () => clearTimeout(timer)
  }, [words])
  return rested.trim()
}

/** Documents and comments by their text; the last answer stays while the next one runs. */
export function useDocumentSearch(words: string, product = '') {
  const q = useRested(words)
  return useQuery({
    queryKey: ['artifact-search', q, product],
    queryFn: ({ signal }) => fetchArtifactSearch(q, product, signal),
    enabled: q.length >= SEARCH_MIN,
    placeholderData: keepPreviousData,
  })
}
