import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { persisted, useControl } from 'basalt-ui'
import { PageBar, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { useEffect, useRef, useState } from 'react'
import * as z from 'zod'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState, Page } from '@/components/page'
import { ChatList } from '@/components/talk/chat-rail'
import { WritingBox } from '@/components/talk/box'
import { EndedChats } from '@/components/talk/ended-chats'
import { ForPicker } from '@/components/talk/for-picker'
import { useOutbox } from '@/components/talk/outbox'
import { startThread } from '@/lib/api'
import { forBody, lastFor } from '@/lib/for-choice'
import { newNameOf, productOfRepo, usedLast } from '@/lib/for-picker'
import { useRailOpen } from '@/lib/rail'
import { useCameFromRepo } from '@/queries/came-from'
import { nowQuery } from '@/queries/now'
import { CHATS_OFF, draftStore } from '@/lib/talk'
import { threadKey, useThreads } from '@/queries/threads'

/**
 * The box that begins a chat and, where the rail is not open beside it, the chats by product as the rail has them.
 * `?for=` is the product he came from; `?new=` came to write, so the box takes the focus.
 */
export const Route = createFileRoute('/chats/')({
  validateSearch: z.object({ for: z.string().optional(), new: z.boolean().optional() }),
  component: Chats,
})

/** What he chose for the chat he is writing: it stays with its draft. */
const chosenFor = persisted('talk:for:draft', {
  version: 1,
  initial: null as string[] | null,
  schema: z.array(z.string()).nullable(),
})

function ChatsOff() {
  return (
    <Page>
      <PageBar title="Chats" />
      <EmptyState title="Chats are off" cause={CHATS_OFF} />
    </Page>
  )
}

function Chats() {
  const { for: from, new: writing } = Route.useSearch()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (writing) box.current?.querySelector('textarea')?.focus()
  }, [writing])
  const navigate = useNavigate()
  const client = useQueryClient()
  const threads = useThreads()
  const [last] = useControl(lastFor)
  const on = threads.data?.on ?? []
  const fresh = threads.data?.newProducts ?? []
  // the open rail beside this page holds the chats: they are listed once
  const listed = !useRailOpen()
  const draft = draftStore('new')
  const [kept] = useState(() => draft.get())
  // a choice with nothing written is not kept: the page he comes from next says it better
  const [picked, setPicked] = useState(() => (draft.get() === '' ? null : chosenFor.get()))
  const came = productOfRepo(useCameFromRepo(), on)
  const guess = from ?? came
  // a new product stands while he writes about it, and as a guess only while a chat still has it open
  const stands = (slug: string): boolean => {
    const name = newNameOf(slug)
    return name === null ? on.some((one) => one.product === slug) : picked !== null || fresh.includes(name)
  }
  const chosen = (picked ?? (guess ? [guess] : last)).filter(stands)
  const now = useQuery(nowQuery('24h'))
  /** What is shown stays with the draft, a guess too; with nothing written there is nothing to stay with. */
  const keepFor = (text: string, slugs: string[]) => chosenFor.set(text === '' || on.length === 0 ? null : slugs)
  const { pending, refused, unreachable, put, drop } = useOutbox('new', async (one) => {
    const chat = await startThread({
      id: one.id,
      text: one.text,
      product: one.product ?? null,
      products: one.products ?? [],
      ...(one.newProduct === undefined ? {} : { newProduct: one.newProduct }),
      ...(one.files === undefined ? {} : { files: one.files }),
    })
    client.setQueryData(threadKey(chat.thread), chat)
    await navigate({ to: '/chats/$id', params: { id: String(chat.thread) } })
  })
  const waiting = pending[0]
  const refusal = waiting ? refused.get(waiting.id) : undefined

  // the answer lists no product when chats are off: a box that nothing can leave would only look broken
  if (threads.data && on.length === 0) return <ChatsOff />

  return (
    <Page>
      <PageBar title="Chats" />
      <div className="mx-auto flex w-full max-w-prose flex-col gap-8">
        <Section title="New chat">
          <div ref={box} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">For</span>
              <ForPicker
                on={on}
                used={usedLast(threads.data?.used ?? [], on)}
                fresh={fresh}
                now={now.data?.products}
                value={chosen}
                onValueChange={(next) => {
                  setPicked(next)
                  keepFor(draft.get(), next)
                }}
              />
            </div>
            <WritingBox
              box="new"
              aria-label="New chat"
              placeholder="One sentence is enough"
              defaultValue={kept}
              tall
              onDraftChange={(text) => {
                draft.set(text)
                keepFor(text, chosen)
              }}
              onSend={(text, files) => {
                lastFor.set(chosen)
                chosenFor.set(null)
                setPicked(null)
                put({
                  text,
                  ...(files.length > 0 ? { files } : {}),
                  ...forBody(chosen),
                })
                draft.set('')
              }}
            />
            {waiting ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="talk-new">
                <output>
                  {refusal ??
                    (unreachable ? 'The factory does not answer. What you write is kept and sent.' : 'Sending')}
                </output>
                {refusal ? (
                  <Button variant="ghost" size="sm" onClick={() => drop(waiting.id)}>
                    Drop it
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </Section>
        {!threads.data ? (
          <Skeleton height={160} width="100%" />
        ) : threads.data.threads.length === 0 ? (
          <EmptyState title="No chat yet" cause="What you write above starts one." />
        ) : listed ? (
          <ChatList large />
        ) : null}
        <EndedChats />
      </div>
    </Page>
  )
}
