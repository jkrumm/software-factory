import { Loading } from '@/components/loading'
import { PlusIcon } from '@phosphor-icons/react'
import { createFileRoute, linkOptions } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { filter, filters } from 'basalt-ui/controls'
import { useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { useEffect, useRef } from 'react'
import { Answer, EmptyState, headActs, Page, PageHead, Missing } from '@/components/page'
import { PlaceGrid } from '@/components/place-grid'
import { ChatsList } from '@/components/talk/chats-list'
import { NewChat } from '@/components/talk/new-chat'
import { chatGroups, chatProducts, chatsHead } from '@/lib/chats-page'
import { chatsFilters, chatsSearch } from '@/lib/filters'
import { productOfRepo } from '@/lib/for-picker'
import { pick } from '@/lib/pick-control'
import { railChats } from '@/lib/rail-list'
import { CHATS_OFF } from '@/lib/talk'
import { useCameFromRepo } from '@/queries/came-from'
import { useAllThreads, useThreads, useThreadSearch } from '@/queries/threads'
import { SEARCH_MIN } from '@/queries/library'

/**
 * All chats by where they stand (`docs/design/chat-rail.md`). `?new=` came to write and `?for=` names the product he
 * came from: the box that begins a chat, with the chats that go on under it.
 */
export const Route = createFileRoute('/chats/')({
  validateSearch: chatsSearch,
  search: { middlewares: chatsFilters.middlewares },
  component: Chats,
})

/** How many chats stand under the box that begins one. */
const GOING_ON = 3

function ChatsOff() {
  return (
    <Page>
      <PageHead title="Chats" />
      <Missing says="Chats are off" why={CHATS_OFF} />
    </Page>
  )
}

function Start({ from, writing }: { from: string | undefined; writing: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (writing) box.current?.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden])')?.focus()
  }, [writing])
  const threads = useAllThreads()
  // "Goes on" reads what the rail reads: the year's list would rank talks the rail never sees
  const rail = useThreads()
  const on = threads.data?.on ?? []
  const came = productOfRepo(useCameFromRepo(), on)
  const now = useNow(60_000)
  const going = railChats({ threads: rail.data?.threads ?? [], on }, now)
    .filter((chat) => chat.state !== 'ended')
    .slice(0, GOING_ON)
  return (
    <Page>
      <PageHead title="Chats">
        <Answer sentence="What should happen?" />
      </PageHead>
      <div className="mx-auto flex w-full max-w-prose flex-col gap-8">
        <NewChat ref={box} open of={from ?? came} />
        {threads.data && threads.data.threads.length === 0 ? (
          <EmptyState tier="line" cause="What you write above starts one." />
        ) : going.length > 0 ? (
          <ChatsList groups={[{ key: 'works', label: 'Goes on', chats: going }]} on={on} />
        ) : null}
      </div>
    </Page>
  )
}

function Chats() {
  const { for: from, new: writing } = Route.useSearch()
  const threads = useAllThreads()
  // the answer lists no product when chats are off: a box that nothing can leave would only look broken
  if (threads.data?.on.length === 0) return <ChatsOff />
  // nothing to list is a page to write on
  if (writing || from !== undefined || threads.data?.threads.length === 0)
    return <Start from={from} writing={writing === true} />
  return <AllChats />
}

function AllChats() {
  const view = useAllThreads().data
  const [tab] = useControl(chatsFilters.field.show)
  const [product] = useControl(chatsFilters.field.product)
  const [words] = useControl(chatsFilters.field.q)
  const search = useThreadSearch(words)
  const phone = useSizeClass() === 'compact'
  const searching = words.trim() !== ''
  const found = new Set(words.trim().length >= SEARCH_MIN ? (search.data?.results.map((hit) => hit.thread) ?? []) : [])
  const groups = view ? chatGroups(view, { tab, places: phone, product, words, found }) : []
  const said = view ? chatsHead(view.threads) : null
  const narrowed = searching || product !== ''
  return (
    <Page>
      <PageHead
        title="Chats"
        tools={{
          tabs: { state: chatsFilters.field.show, label: 'Show' },
          search: { state: chatsFilters.field.q, label: 'Find a word' },
          ...(view
            ? {
                controls: filters([
                  filter(chatsFilters.field.product, 'Product', {
                    as: pick,
                    options: [
                      { value: '', label: 'All products' },
                      ...chatProducts(view).map((name) => ({ value: name, label: name })),
                    ],
                  }),
                ]),
              }
            : {}),
        }}
      >
        <Answer
          loading={said === null}
          sentence={said?.sentence ?? 'Chats'}
          kept={said !== null}
          facts={said ? [said.facts] : []}
          actions={
            phone
              ? headActs([
                  {
                    id: 'new',
                    label: 'New chat',
                    icon: PlusIcon,
                    primary: true,
                    href: navTarget(linkOptions({ to: '/chats', search: { new: true } })),
                  },
                ])
              : undefined
          }
        />
      </PageHead>
      <div className="flex min-w-0 flex-col gap-4">
        {phone ? (
          <div className="pt-2">
            <PlaceGrid here="All chats" />
          </div>
        ) : null}
        {search.isError && searching ? (
          <p className="text-sm text-muted-foreground">The search is away: only titles and lines are searched.</p>
        ) : null}
        {!view ? (
          <Loading height={400} />
        ) : groups.length > 0 ? (
          <ChatsList groups={groups} on={view.on} all={narrowed} />
        ) : search.isFetching ? null : (
          <EmptyState tier="line" cause="No chat has this." />
        )}
      </div>
    </Page>
  )
}
