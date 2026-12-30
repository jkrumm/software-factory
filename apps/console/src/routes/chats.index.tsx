import { createFileRoute } from '@tanstack/react-router'
import { useSizeClass } from 'basalt-ui/page'
import { useEffect, useRef } from 'react'
import * as z from 'zod'
import { Skeleton } from '@/components/kit/skeleton'
import { Answer, EmptyState, Page, PageHead } from '@/components/page'
import { PlaceGrid } from '@/components/place-grid'
import { ChatList } from '@/components/talk/chat-rail'
import { EndedChats } from '@/components/talk/ended-chats'
import { NewChat } from '@/components/talk/new-chat'
import { productOfRepo } from '@/lib/for-picker'
import { useCameFromRepo } from '@/queries/came-from'
import { CHATS_OFF } from '@/lib/talk'
import { useThreads } from '@/queries/threads'

/**
 * The box that begins a chat, and all chats by product (the rail lists only those new, at work or pinned). `?for=` is the product he came from; `?new=` came to write, so the box takes the focus.
 */
export const Route = createFileRoute('/chats/')({
  validateSearch: z.object({ for: z.string().optional(), new: z.boolean().optional() }),
  component: Chats,
})

function ChatsOff() {
  return (
    <Page>
      <PageHead title="Chats" />
      <EmptyState title="Chats are off" cause={CHATS_OFF} />
    </Page>
  )
}

function Chats() {
  const { for: from, new: writing } = Route.useSearch()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (writing) box.current?.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden])')?.focus()
  }, [writing])
  const threads = useThreads()
  const on = threads.data?.on ?? []
  const phone = useSizeClass() === 'compact'
  const came = productOfRepo(useCameFromRepo(), on)

  // the answer lists no product when chats are off: a box that nothing can leave would only look broken
  if (threads.data && on.length === 0) return <ChatsOff />

  return (
    <Page>
      <PageHead title="Chats">
        <Answer sentence="What should happen?" />
      </PageHead>
      <div className="mx-auto flex w-full max-w-prose flex-col gap-8">
        {phone ? <PlaceGrid /> : null}
        <NewChat ref={box} open of={from ?? came} />
        {!threads.data ? (
          <Skeleton height={160} width="100%" />
        ) : threads.data.threads.length === 0 ? (
          <EmptyState tier="section" bare cause="What you write above starts one." />
        ) : (
          <div id="all">
            <ChatList />
          </div>
        )}
        <EndedChats />
      </div>
    </Page>
  )
}
