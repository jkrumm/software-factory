import { createFileRoute, linkOptions } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Composer } from 'basalt-ui/ai'
import { navTarget } from 'basalt-ui/router'
import { Page as BasaltPage, PageBar } from 'basalt-ui/page'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState, Page } from '@/components/page'
import { AgentLine } from '@/components/talk/agent-line'
import { Talk } from '@/components/talk/conversation'
import { useOutbox } from '@/components/talk/outbox'
import { ApiError, markThreadRead, retryThread, sendThreadMessage } from '@/lib/api'
import { CHATS_OFF, draftStore, openMessage, placeStore, refusalOf, talkItems } from '@/lib/talk'
import { threadKey, useOlder, useThread, useThreads } from '@/queries/threads'
import { useEffect, useMemo, useState } from 'react'

/** One chat: the talk in one column, the box at its foot. */
export const Route = createFileRoute('/chats/$id')({ component: ChatPage })

function ChatPage() {
  const { id } = Route.useParams()
  const thread = /^[1-9]\d{0,9}$/.test(id) ? Number(id) : null
  if (thread === null) return <NoChat />
  // another chat is another conversation: its draft, its place and what it still sends are its own
  return <Chat key={thread} thread={thread} />
}

function NoChat() {
  const off = useThreads().data?.on.length === 0
  return (
    <Page>
      <PageBar title="Chat" />
      {off ? (
        <EmptyState title="Chats are off" cause={CHATS_OFF} />
      ) : (
        <EmptyState
          title="No chat here"
          cause="Its number is not one of the chats that are on."
          action={{ label: 'All chats', href: navTarget(linkOptions({ to: '/chats' })) }}
        />
      )}
    </Page>
  )
}

const CHATS = { label: 'Chats', href: navTarget(linkOptions({ to: '/chats' })) }

/** How close to the oldest message held the reader has to be for the page before it to be read. */
const NEAR_TOP = 5

function Chat({ thread }: { thread: number }) {
  const client = useQueryClient()
  const query = useThread(thread)
  const older = useOlder(thread)
  const names = useThreads().data?.on
  const data = query.data
  const { pending, refused, unreachable, put, drop } = useOutbox(thread, async (one) => {
    await sendThreadMessage(thread, { id: one.id, text: one.text })
    await client.invalidateQueries({ queryKey: threadKey(thread) })
  })
  const draft = draftStore(thread)
  const place = placeStore(thread)
  const [kept] = useState(() => draft.get())
  const [at] = useState(() => place.get())
  const [notRetried, setNotRetried] = useState<string | null>(null)
  const items = useMemo(() => talkItems(data?.messages ?? [], data?.own ?? [], pending), [data, pending])
  const newest = data?.messages.at(-1)?.n
  useEffect(() => {
    // his read mark; on the mini itself it is refused, which changes nothing here
    if (newest !== undefined) markThreadRead(thread, newest).catch(() => undefined)
  }, [thread, newest])

  // the last read stays held when the chats go off: the list's empty answer is what says so
  if (names?.length === 0) return <NoChat />
  if (!data) {
    if (query.error instanceof ApiError && query.error.status === 404) return <NoChat />
    return (
      <Page>
        <PageBar title="Chat" />
        <Skeleton height={160} width="100%" />
      </Page>
    )
  }
  const products = data.products.map((slug) => names?.find((one) => one.product === slug)?.name ?? slug)
  // a refused message is picked up by nothing
  const waiting = pending.find((one) => !refused.has(one.id))
  const open = waiting
    ? { storedAt: new Date(waiting.at).toISOString(), takenAt: null, heldWhy: null }
    : openMessage(data.messages)
  return (
    <BasaltPage fill>
      <PageBar title={data.title} parent={CHATS} />
      <div className="mx-auto flex h-full min-h-0 w-full max-w-prose flex-col gap-2 px-3 pb-2">
        <p className="border-b py-2 text-sm text-muted-foreground">{products.join(', ') || 'Several products'}</p>
        <Talk
          items={items}
          refused={refused}
          onDrop={drop}
          place={at}
          more={data.more}
          onPlace={(where) => {
            place.set(where)
            const index = where === null ? -1 : items.findIndex((item) => item.id === where.id)
            if (index >= 0 && index < NEAR_TOP) older()
          }}
          onRetry={() => {
            setNotRetried(null)
            retryThread(thread).then(
              () => client.invalidateQueries({ queryKey: threadKey(thread) }),
              (error: unknown) =>
                setNotRetried(
                  refusalOf(error)?.replace(/^Not sent:/, 'Not tried again:') ?? 'Not tried again. Once more?',
                ),
            )
          }}
        />
        {data.endedAt ? <p className="text-sm text-muted-foreground">This chat ended. Write, and it goes on.</p> : null}
        {notRetried ? <output className="block text-sm text-muted-foreground">{notRetried}</output> : null}
        <AgentLine agent={data.agent} open={open} unreachable={unreachable} />
        <Composer
          aria-label="Message"
          placeholder={`Write to ${data.title}`}
          defaultValue={kept}
          onDraftChange={(text) => draft.set(text)}
          onSend={(message) => {
            put({ text: message.text })
            draft.set('')
          }}
        />
      </div>
    </BasaltPage>
  )
}
