import type { ThreadView } from '@software-factory/contract'
import { queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { useCallback, useState } from 'react'
import { fetchThreadPage, fetchThreads } from '@/lib/api'
import { mergeThread } from '@/lib/talk'
import { retryUnlessMissing } from './client.ts'

/** Read every 5 seconds as well as on a `thread` change: the stream can stand still behind another program's transaction. */
const THREAD_POLL_MS = 5_000

export const threadKey = (thread: number) => ['thread', thread] as const

/** The newest messages, put into what is held: the older ones he scrolled up to stay. */
async function readThread(client: QueryClient, thread: number, signal: AbortSignal): Promise<ThreadView> {
  const page = await fetchThreadPage(thread, undefined, signal)
  const held = client.getQueryData<ThreadView>(threadKey(thread))
  return held ? mergeThread(held, page) : page
}

export function useThread(thread: number) {
  const client = useQueryClient()
  return useQuery(
    liveQuery(
      queryOptions({
        queryKey: ['thread', thread],
        queryFn: ({ signal }) => readThread(client, thread, signal),
        retry: retryUnlessMissing,
      }),
      { class: 'pushed', fallback: THREAD_POLL_MS, safety: THREAD_POLL_MS },
    ),
  )
}

/**
 * Reads every page held again, newest first: after a hold, a card he scrolled up to says what the record says. The poll
 * reads the newest page alone.
 */
export async function readHeld(client: QueryClient, thread: number): Promise<void> {
  const oldest = client.getQueryData<ThreadView>(threadKey(thread))?.messages[0]?.n ?? Number.POSITIVE_INFINITY
  const readPage = async (before?: number): Promise<ThreadView> => {
    const page = await fetchThreadPage(thread, before)
    client.setQueryData<ThreadView>(threadKey(thread), (held) =>
      held ? mergeThread(held, page, before !== undefined) : page,
    )
    return page
  }
  let page = await readPage()
  while (page.more && (page.messages[0]?.n ?? 0) > oldest) page = await readPage(page.messages[0]?.n)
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
    fetchThreadPage(thread, first).then(
      (page) => {
        client.setQueryData<ThreadView>(threadKey(thread), (now) => (now ? mergeThread(now, page, true) : page))
        setBusy(false)
      },
      // the next scroll asks again
      () => setBusy(false),
    )
  }, [client, thread, busy])
}

export function useThreads() {
  return useQuery(
    liveQuery(queryOptions({ queryKey: ['threads'], queryFn: ({ signal }) => fetchThreads(signal) }), {
      class: 'pushed',
      fallback: THREAD_POLL_MS,
      safety: THREAD_POLL_MS,
    }),
  )
}
