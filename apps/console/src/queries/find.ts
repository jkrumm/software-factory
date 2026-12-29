import { keepPreviousData, queryOptions, useQueries, useQuery } from '@tanstack/react-query'
import { fetchFind } from '@/lib/api'
import { useRested } from './library.ts'

/** The shortest words Find is asked for; a change's number is asked from its first digit. */
export const FIND_MIN = 2

const findQuery = (q: string) => queryOptions({ queryKey: ['find', q], queryFn: ({ signal }) => fetchFind(q, signal) })

/** Whether these words are asked of the server. */
export const askable = (words: string): boolean => words.length >= FIND_MIN || /^#?\d/.test(words)

/** What the server finds for the typed words; the last answer stays while the next one runs. */
export function useFind(words: string) {
  const q = useRested(words)
  return useQuery({ ...findQuery(q), enabled: askable(q), placeholderData: keepPreviousData })
}

/** The one thing each ref names (a change's number, an artifact id): the title of something he visited. */
export function useFindRefs(refs: readonly string[]) {
  return useQueries({
    queries: refs.map((ref) => ({ ...findQuery(ref), staleTime: 60_000 })),
    combine: (reads) =>
      reads.flatMap((read, i) => read.data?.results.filter((hit) => hit.ref === refs[i]).slice(0, 1) ?? []),
  })
}
