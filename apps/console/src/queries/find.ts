import { keepPreviousData, queryOptions, useQueries, useQuery } from '@tanstack/react-query'
import { fetchFind } from '@/lib/api'
import { useRested } from './library.ts'

/** The pause in typing before Find asks: the server answers in about 100 ms and the first letters must show at once. */
const FIND_PATIENCE_MS = 40

/** The shortest words Find is asked for; a change's number is asked from its first digit. */
const FIND_MIN = 2

const findQuery = (q: string) => queryOptions({ queryKey: ['find', q], queryFn: ({ signal }) => fetchFind(q, signal) })

/** Whether these words are asked of the server. */
export const askable = (words: string): boolean => words.length >= FIND_MIN || /^#?\d/.test(words)

/** What the server finds for the typed words; the last answer stays while the next one runs. */
export function useFind(words: string) {
  const q = useRested(words, FIND_PATIENCE_MS)
  return useQuery({ ...findQuery(q), enabled: askable(q), placeholderData: keepPreviousData })
}

/** What the server finds for each ref (a change's number, an artifact id): the title of something he visited. */
export function useFindRefs(refs: readonly string[]) {
  return useQueries({
    queries: refs.map((ref) => ({ ...findQuery(ref), staleTime: 60_000 })),
    combine: (reads) => reads.flatMap((read, i) => read.data?.results.filter((hit) => hit.ref === refs[i]) ?? []),
  })
}
