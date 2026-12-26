import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { persisted, useControl } from 'basalt-ui'
import { Composer } from 'basalt-ui/ai'
import { ControlHome } from 'basalt-ui/controls'
import { DividedItem, DividedList, PageBar, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Combobox } from 'basalt-ui/ui/combobox'
import { useState } from 'react'
import * as z from 'zod'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState, Page } from '@/components/page'
import { useOutbox } from '@/components/talk/outbox'
import { startThread } from '@/lib/api'
import { format } from '@/lib/format'
import { CHATS_OFF, draftStore } from '@/lib/talk'
import { threadKey, useThreads } from '@/queries/threads'

/** The chats by product and the box that begins one; `?for=` is the product he came from. */
export const Route = createFileRoute('/chats/')({
  validateSearch: z.object({ for: z.string().optional() }),
  component: Chats,
})

/** What the last new chat was for: the guess when the address names none. */
const lastFor = persisted('talk:for', { version: 1, initial: [] as string[], schema: z.array(z.string()) })

function ChatsOff() {
  return (
    <Page>
      <PageBar title="Chats" />
      <EmptyState title="Chats are off" cause={CHATS_OFF} />
    </Page>
  )
}

function Chats() {
  const { for: from } = Route.useSearch()
  const navigate = useNavigate()
  const client = useQueryClient()
  const threads = useThreads()
  const [last] = useControl(lastFor)
  const [picked, setPicked] = useState<string[] | null>(null)
  const on = threads.data?.on ?? []
  const chosen = (picked ?? (from ? [from] : last)).filter((slug) => on.some((one) => one.product === slug))
  const nameOf = (slug: string) => on.find((one) => one.product === slug)?.name ?? slug
  const draft = draftStore('new')
  const [kept] = useState(() => draft.get())
  const { pending, refused, unreachable, put, drop } = useOutbox('new', async (one) => {
    const chat = await startThread({
      id: one.id,
      text: one.text,
      product: one.product ?? null,
      products: one.products ?? [],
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
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">For</span>
              <ControlHome home="picker">
                <Combobox
                  multiple
                  aria-label="For"
                  placeholder={chosen.length === 0 ? 'Several products' : ''}
                  options={on.map((one) => ({ value: one.product, label: one.name }))}
                  value={chosen}
                  onValueChange={setPicked}
                />
              </ControlHome>
            </div>
            <Composer
              aria-label="New chat"
              placeholder="One sentence is enough"
              defaultValue={kept}
              tall
              onDraftChange={(text) => draft.set(text)}
              onSend={(message) => {
                lastFor.set(chosen)
                put({
                  text: message.text,
                  product: chosen.length === 1 ? (chosen[0] ?? null) : null,
                  products: chosen.length === 1 ? [] : chosen,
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
        ) : (
          <div data-testid="chat-list">
            <DividedList label="Chats">
              {threads.data.threads.map((chat) => (
                <DividedItem key={chat.thread}>
                  <Link
                    to="/chats/$id"
                    params={{ id: String(chat.thread) }}
                    className="flex min-w-0 items-baseline justify-between gap-3"
                  >
                    <span className="min-w-0 wrap-anywhere">{chat.title}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {[
                        chat.product ? nameOf(chat.product) : 'Several products',
                        format.date(Date.parse(chat.madeAt), 'day'),
                      ].join(' · ')}
                    </span>
                  </Link>
                </DividedItem>
              ))}
            </DividedList>
          </div>
        )}
      </div>
    </Page>
  )
}
