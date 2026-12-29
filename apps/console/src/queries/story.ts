import type { SessionStory } from '@software-factory/contract'
import { queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { POLL_MS } from '@/lib/policy'
import { fetchLeadChanges, fetchChat, fetchScreen, fetchSpans, fetchStory } from '@/lib/api'
import { fed, retryUnlessMissing } from './client.ts'

/** How often an agent at work is read; the hooks write as it works. Hidden tabs ask nothing (a ticker skips them). */
const AT_WORK_MS = 1_000
const OVER_MS = 30_000

/** The story as the page holds it: every entry read so far, and whether older ones were never read. */
export type Story = SessionStory & { earlier: boolean }

/** Reads what is new behind the entries already held and appends it. */
async function readStory(client: QueryClient, session: string, signal: AbortSignal): Promise<Story> {
  const held = client.getQueryData<Story>(['story', session])
  const last = held?.entries.at(-1)?.n ?? null
  let read = await fetchStory(session, last, signal)
  const entries = [...(held?.entries ?? []), ...read.entries]
  const earlier = held ? held.earlier : read.more
  // behind a known entry `more` means later ones are waiting
  if (last !== null) {
    while (read.more) {
      read = await fetchStory(session, entries.at(-1)?.n ?? last, signal)
      entries.push(...read.entries)
    }
  }
  return { ...read, entries, earlier }
}

export function useStory(session: string, atWork: boolean) {
  const client = useQueryClient()
  return useQuery(
    liveQuery(
      queryOptions({
        queryKey: ['story', session],
        queryFn: ({ signal }) => readStory(client, session, signal),
        retry: retryUnlessMissing,
      }),
      { class: 'ticker', every: atWork ? AT_WORK_MS : OVER_MS },
    ),
  )
}

/** The raw terminal: one look when it is opened, another on "Again". */
export function useScreenText(session: string, open: boolean) {
  return useQuery({
    queryKey: ['screen', session],
    queryFn: ({ signal }) => fetchScreen(session, signal),
    enabled: open,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
}

/** The tree of a lead: one read when it is opened, another on "Again". Never by a timer: a large tree costs more than it shows. */
export function useLeadChanges(session: string, open: boolean) {
  return useQuery({
    queryKey: ['tree', session],
    queryFn: ({ signal }) => fetchLeadChanges(session, signal),
    enabled: open,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
}

export function useSpans(issue: number | null) {
  return useQuery(
    liveQuery(
      queryOptions({
        queryKey: ['spans', issue],
        queryFn: ({ signal }) => fetchSpans(String(issue), signal),
        enabled: issue !== null,
      }),
      fed(POLL_MS),
    ),
  )
}

export function useAgentChat(thread: number | null) {
  return useQuery(
    liveQuery(
      queryOptions({
        queryKey: ['chat', thread],
        queryFn: ({ signal }) => fetchChat(thread ?? 0, signal),
        enabled: thread !== null,
        retry: retryUnlessMissing,
      }),
      fed(POLL_MS),
    ),
  )
}
