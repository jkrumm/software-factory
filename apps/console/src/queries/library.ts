import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { useEffect, useState } from 'react'
import { fetchArtifactSearch, fetchLibrary } from '@/lib/api'
import { newDocuments } from '@/lib/library'
import { streamFed } from './client.ts'

const libraryQuery = (product: string, past: boolean, agents = false) =>
  liveQuery(
    queryOptions({
      queryKey: ['library', product, past ? 'past' : 'current', agents],
      queryFn: ({ signal }) => fetchLibrary({ product, past, agents }, signal),
    }),
    streamFed,
  )

/** The documents in one order; a change of product keeps the last list on screen until the next is there. */
export function useLibrary(product: string, { agents = false, enabled = true } = {}) {
  return useQuery({ ...libraryQuery(product, false, agents), placeholderData: keepPreviousData, enabled })
}

/** How many documents are new, for the rail; `unread` when nobody could read them, null before the first answer. */
export function useNewDocuments(enabled: boolean): number | 'unread' | null {
  const { data, isError } = useQuery({ ...libraryQuery('', false), select: newDocuments, enabled })
  if (data !== undefined) return data
  return isError ? 'unread' : null
}

/** The past documents by month, read only once he unfolds them. */
export function usePastDocuments(product: string, enabled: boolean) {
  return useQuery({ ...libraryQuery(product, true), enabled })
}

/** The shortest words the text is searched for, and how long typing must rest. */
export const SEARCH_MIN = 3
const PATIENCE_MS = 150

/** The words once typing has rested, trimmed. */
export function useRested(words: string, patienceMs = PATIENCE_MS): string {
  const [rested, setRested] = useState(words)
  useEffect(() => {
    const timer = setTimeout(() => setRested(words), patienceMs)
    return () => clearTimeout(timer)
  }, [words, patienceMs])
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
