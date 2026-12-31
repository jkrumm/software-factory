import { ENDED_CHAT_DAYS, type ThreadNotesView, type ThreadView } from '@software-factory/contract'
import { keepPreviousData, queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { useControl } from 'basalt-ui'
import { useCallback, useEffect, useState } from 'react'
import {
  fetchEndedThreads,
  fetchMarks,
  fetchNoteVersions,
  fetchShipPicture,
  fetchShipped,
  fetchThreadDocuments,
  fetchThreadNotes,
  fetchThreadPage,
  fetchThreads,
  fetchThreadSearch,
  fetchThreadTiers,
  fetchTold,
} from '@/lib/api'
import { fed, streamFed } from '@/lib/live'
import { RESULT_DAYS, stillArriving } from '@/lib/result'
import { mergeThread, placeStore, visitStore } from '@/lib/talk'
import { retryUnlessMissing } from './client.ts'
import { SEARCH_MIN, useRested } from './library.ts'

/** How often a chat is read while the stream is not on time. */
const THREAD_POLL_MS = 5_000

export const threadKey = (thread: number) => ['thread', thread] as const

/** What a chat may be set to: the factory's own choice moves with its role table, the accounts with the hour. */
export const threadTiersQuery = liveQuery(
  queryOptions({ queryKey: ['thread-tiers'], queryFn: ({ signal }) => fetchThreadTiers(signal) }),
  fed(60_000),
)

/** How many holds were written per chat: a page asked for before the last one may carry the old cards. */
const holds = new Map<number, number>()

/** A page of a chat, or null where a hold was written while it was on its way. */
async function pageSinceHold(thread: number, before?: number): Promise<ThreadView | null> {
  const asked = holds.get(thread)
  const page = await fetchThreadPage(thread, before)
  return holds.get(thread) === asked ? page : null
}

/**
 * The newest messages, put into what is held: the older ones he scrolled up to stay. Where the message he was reading is
 * older than that (a chat dropped from memory, a reload, a page of new ones since), the pages back to it are read too.
 */
async function readThread(client: QueryClient, thread: number, signal: AbortSignal): Promise<ThreadView> {
  const page = await fetchThreadPage(thread, undefined, signal)
  const held = client.getQueryData<ThreadView>(threadKey(thread))
  let view = held ? mergeThread(held, page) : page
  const reading = placeStore(thread).get()?.n ?? Number.POSITIVE_INFINITY
  while (view.more && (view.messages[0]?.n ?? 0) > reading) {
    view = mergeThread(view, await fetchThreadPage(thread, view.messages[0]?.n, signal), true)
  }
  return view
}

/** Reads the pages before what is held until message `n` is in it, and gives what is held then. */
export async function holdFrom(client: QueryClient, thread: number, n: number): Promise<ThreadView | undefined> {
  let held = client.getQueryData<ThreadView>(threadKey(thread))
  while (held?.more && (held.messages[0]?.n ?? 0) > n) {
    const page = await pageSinceHold(thread, held.messages[0]?.n)
    // dropped for a hold: the same page is asked again
    if (page === null) continue
    held = client.setQueryData<ThreadView>(threadKey(thread), (now) => (now ? mergeThread(now, page, true) : page))
  }
  return held
}

export function useThread(thread: number) {
  const client = useQueryClient()
  return useQuery(
    liveQuery(
      queryOptions({
        queryKey: ['thread', thread],
        queryFn: ({ signal }) => readThread(client, thread, signal),
        retry: retryUnlessMissing,
        // a visit takes what is new from an answer of its own, never from the cache
        refetchOnMount: 'always',
      }),
      fed(THREAD_POLL_MS),
    ),
  )
}

/**
 * This visit's mark of what is new, taken once from its first fetched answer and dropped when he leaves the chat. It
 * reads older pages until the message he had read is held, else the line would stand too low.
 */
export function useVisit(thread: number, query: ReturnType<typeof useThread>) {
  const client = useQueryClient()
  const store = visitStore(thread)
  const [visit] = useControl(store)
  const { data } = query
  // a page put in by hand also counts as an answer, so wait for the fetch to be done
  const fetched = query.isFetchedAfterMount && !query.isFetching && !query.isError
  useEffect(() => {
    const newest = data?.messages.at(-1)?.n
    if (!fetched || newest === undefined || store.get() !== null) return
    store.set({ readN: data?.readN ?? newest, upto: newest, stood: false })
  }, [store, data, fetched])
  useEffect(() => () => store.reset(), [store])
  const held =
    visit !== null &&
    data !== undefined &&
    (visit.readN === 0 || !data.more || (data.messages[0]?.n ?? 0) <= visit.readN)
  useEffect(() => {
    if (visit === null || held || data === undefined) return
    // a failed read is asked again by the next answer
    holdFrom(client, thread, visit.readN).catch(() => undefined)
  }, [client, thread, visit, held, data])
  return { visit, held, fetched }
}

/**
 * Reads every page held again, newest first: after a hold, a card he scrolled up to says what the record says. The poll
 * reads the newest page alone.
 */
export async function readHeld(client: QueryClient, thread: number): Promise<void> {
  const oldest = client.getQueryData<ThreadView>(threadKey(thread))?.messages[0]?.n ?? Number.POSITIVE_INFINITY
  // a read that left before the hold was written may still answer after these ones, and would put the old card back
  holds.set(thread, (holds.get(thread) ?? 0) + 1)
  await client.cancelQueries({ queryKey: threadKey(thread), exact: true })
  // null: he wrote the next hold meanwhile, and its own read goes on
  const readPage = async (before?: number): Promise<ThreadView | null> => {
    const page = await pageSinceHold(thread, before)
    if (page === null) return null
    client.setQueryData<ThreadView>(threadKey(thread), (held) =>
      held ? mergeThread(held, page, before !== undefined) : page,
    )
    return page
  }
  let page = await readPage()
  while (page?.more && (page.messages[0]?.n ?? 0) > oldest) page = await readPage(page.messages[0]?.n)
}

/** Reads the page before the oldest message held, one at a time. */
export function useOlder(thread: number) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  return useCallback(() => {
    const held = client.getQueryData<ThreadView>(threadKey(thread))
    const first = held?.messages[0]?.n
    if (busy || !held?.more || first === undefined) return
    setBusy(true)
    pageSinceHold(thread, first).then(
      (page) => {
        if (page)
          client.setQueryData<ThreadView>(threadKey(thread), (now) => (now ? mergeThread(now, page, true) : page))
        setBusy(false)
      },
      // the next scroll asks again
      () => setBusy(false),
    )
  }, [client, thread, busy])
}

const notesKey = (thread: number) => ['thread-notes', thread] as const

const notesQuery = (thread: number) =>
  liveQuery(
    queryOptions({
      queryKey: ['thread-notes', thread],
      queryFn: ({ signal }) => fetchThreadNotes(thread, signal),
      retry: retryUnlessMissing,
    }),
    fed(THREAD_POLL_MS),
  )

export function useThreadNotes(thread: number) {
  return useQuery(notesQuery(thread))
}

/** Read when its list is opened, and again with every newer version. */
export function useNoteVersions(thread: number, version: number, open: boolean) {
  return useQuery({
    queryKey: ['thread-note-versions', thread, version],
    queryFn: ({ signal }) => fetchNoteVersions(thread, signal),
    enabled: open,
    retry: retryUnlessMissing,
  })
}

/** What a fresh agent was told: a text that does not change. */
export function useTold(thread: number, change: number, open: boolean) {
  return useQuery({
    queryKey: ['thread-told', thread, change],
    queryFn: ({ signal }) => fetchTold(thread, change, signal),
    enabled: open,
    // none yet is no answer to keep: the fresh agent may not have taken its page
    staleTime: (query) => (query.state.data?.told ? Infinity : 0),
    retry: retryUnlessMissing,
  })
}

/** Reads the notes again after a write of his, or a refused one. */
export function useNotesRead(thread: number) {
  const client = useQueryClient()
  return useCallback(async () => {
    await client.invalidateQueries({ queryKey: notesKey(thread) })
    return client.getQueryData<ThreadNotesView>(notesKey(thread))
  }, [client, thread])
}

const threadsQuery = (ended?: number) =>
  liveQuery(
    queryOptions({
      queryKey: ['threads', ...(ended === undefined ? [] : [ended])],
      queryFn: ({ signal }) => fetchThreads(signal, ended),
    }),
    fed(THREAD_POLL_MS),
  )

export function useThreads() {
  return useQuery(threadsQuery())
}

/** The chats with those that ended in the last year: a product's page counts them. */
export function useAllThreads() {
  return useQuery(threadsQuery(ENDED_CHAT_DAYS))
}

const RESULTS_POLL_MS = 30_000

/** The query of `GET /v1/shipped` for one chat, as far back as its tab reaches. */
const resultsSearch = (thread: number): string =>
  new URLSearchParams({
    thread: String(thread),
    from: new Date(Date.now() - RESULT_DAYS * 86_400_000).toISOString(),
  }).toString()

/** What a chat's plans and Issues shipped that can be looked at, newest first. */
export function useResults(thread: number) {
  return useQuery(
    liveQuery(
      queryOptions({
        queryKey: ['thread-results', thread],
        queryFn: ({ signal }) => fetchShipped(resultsSearch(thread), signal),
      }),
      fed(RESULTS_POLL_MS),
    ),
  )
}

/** The marks one message of the talk carries, or those of one project; without the stream every 5 seconds while one is unanswered. */
export function useTalkMarks(of: { message: number } | { repo: string } | null) {
  return useQuery(
    liveQuery(
      queryOptions({
        queryKey: ['talk-marks', of],
        queryFn: ({ signal }) => fetchMarks({ ...of, state: 'all' }, signal),
        enabled: of !== null,
      }),
      {
        class: 'pushed',
        fallback: (query) => (stillArriving(query.state.data?.marks ?? []) ? THREAD_POLL_MS : RESULTS_POLL_MS),
        safety: false,
      },
    ),
  )
}

/** The documents of a chat. Its root is the artifact lists', so a change of the stream and his read mark read it again. */
export function useThreadDocuments(thread: number) {
  return useQuery(
    liveQuery(
      queryOptions({
        queryKey: ['artifact-list', 'thread', thread],
        queryFn: ({ signal }) => fetchThreadDocuments(thread, signal),
      }),
      streamFed,
    ),
  )
}

/** The chats that hold these words, his or the agent's; the last answer stays while the next one runs. */
export function useThreadSearch(words: string) {
  const q = useRested(words)
  return useQuery({
    queryKey: ['thread-search', q],
    queryFn: ({ signal }) => fetchThreadSearch(q, signal),
    enabled: q.length >= SEARCH_MIN,
    placeholderData: keepPreviousData,
  })
}

/** For the list of ended chats: the same read, further back. A `thread` change reads it too. */
export function useEndedThreads(enabled = true) {
  return useQuery({
    ...liveQuery(
      queryOptions({ queryKey: ['threads', 'ended'], queryFn: ({ signal }) => fetchEndedThreads(signal) }),
      fed(THREAD_POLL_MS),
    ),
    enabled,
  })
}

/** The picture of an Issue's newest ship, with the sha256 his points on it are kept and sent under. */
// keyed by the ship's time: a later ship of the Issue is another picture
export const shipPictureQuery = (issue: number, shippedAt: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['ship-picture', issue, shippedAt],
      queryFn: ({ signal }) => fetchShipPicture(issue, signal),
      retry: retryUnlessMissing,
    }),
    'static',
  )
