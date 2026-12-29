import { createFileRoute } from '@tanstack/react-router'
import { Section } from 'basalt-ui/page'
import { useEffect, useRef } from 'react'
import * as z from 'zod'
import { Skeleton } from '@/components/kit/skeleton'
import { Answer, EmptyState, Page, PageHead } from '@/components/page'
import { ChatList } from '@/components/talk/chat-rail'
import { EndedChats } from '@/components/talk/ended-chats'
import { NewChat } from '@/components/talk/new-chat'
import { chatsAnswer } from '@/lib/answers'
import { productOfRepo } from '@/lib/for-picker'
import { useRailOpen } from '@/lib/rail'
import { useCameFromRepo } from '@/queries/came-from'
import { CHATS_OFF } from '@/lib/talk'
import { useThreads } from '@/queries/threads'

/**
 * The box that begins a chat and, where the rail is not open beside it, the chats by product as the rail has them.
 * `?for=` is the product he came from; `?new=` came to write, so the box takes the focus.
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
  // the open rail beside this page holds the chats: they are listed once
  const listed = !useRailOpen()
  const came = productOfRepo(useCameFromRepo(), on)

  // the answer lists no product when chats are off: a box that nothing can leave would only look broken
  if (threads.data && on.length === 0) return <ChatsOff />

  return (
    <Page>
      <PageHead title="Chats">
        <Answer
          loading={!threads.data && !threads.isError}
          sentence={threads.data ? chatsAnswer(threads.data) : 'Chats'}
        />
      </PageHead>
      <div className="mx-auto flex w-full max-w-prose flex-col gap-8">
        <Section title="New chat">
          <NewChat ref={box} guess={from ?? came} />
        </Section>
        {!threads.data ? (
          <Skeleton height={160} width="100%" />
        ) : threads.data.threads.length === 0 ? (
          <EmptyState tier="section" bare cause="What you write above starts one." />
        ) : listed ? (
          <ChatList large />
        ) : null}
        <EndedChats />
      </div>
    </Page>
  )
}
