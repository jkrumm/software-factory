import { EmptyState } from 'basalt-ui/page'
import { CheckIcon, MagnifyingGlassIcon } from '@phosphor-icons/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { notify } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { Dialog, DialogContent } from 'basalt-ui/ui/dialog'
import { Input } from 'basalt-ui/ui/input'
import { useState } from 'react'
import { ForPicker } from '@/components/talk/for-picker'
import { ApiError, joinThread, moveThread, nameThread, splitThread, undoThread } from '@/lib/api'
import { usedLast } from '@/lib/for-picker'
import { nowQuery } from '@/queries/now'
import { threadKey, useEndedThreads, useThreads } from '@/queries/threads'

// The dialogs of a chat's acts (rename, join, move) and the split of a message into its own chat. The acts themselves
// stand in `lib/acts.ts`. Nothing asks first: a toast says what happened, with Undo where the server can take it back.

interface MenuChat {
  thread: number
  title: string
  product: string | null
  newProduct: string | null
}

const SEVERAL = 'Several products'

/** Runs a write and reads the chats again; a refusal is said in the server's words. */
function useWrite(thread: number) {
  const client = useQueryClient()
  const read = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: threadKey(thread) }),
      client.invalidateQueries({ queryKey: ['threads'] }),
    ])
  return async <T,>(write: () => Promise<T>, failed: string, done?: (made: T) => void): Promise<void> => {
    try {
      // the write first: `done?.(await write())` would skip the write itself where there is no `done`
      const made = await write()
      done?.(made)
      await read()
    } catch (error) {
      notify('error', {
        title: failed,
        message: (error instanceof ApiError ? error.detail : null) ?? 'The factory did not answer. Try it again.',
      })
    }
  }
}

/** A message begins a chat of its own, and he is taken to it. */
export function useSplit(thread: number) {
  const run = useWrite(thread)
  const navigate = useNavigate()
  return (n: number) =>
    void run(
      () => splitThread(thread, { n, id: crypto.randomUUID() }),
      'Not moved out',
      (made) => {
        notify('success', { message: 'It goes on in its own chat.' })
        void navigate({ to: '/chats/$id', params: { id: String(made.thread) } })
      },
    )
}

interface Choice {
  key: string
  name: string
  more?: string
  pick: () => void
}

/** A searchable list of what the chat can be joined with. */
function Choices({ title, empty, choices }: { title: string; empty: string; choices: readonly Choice[] }) {
  const [query, setQuery] = useState('')
  const wanted = query.trim().toLowerCase()
  const shown = choices.filter((one) => `${one.name} ${one.more ?? ''}`.toLowerCase().includes(wanted))
  return (
    <DialogContent title={title} form size="sm">
      <div className="flex min-w-0 flex-col gap-2">
        <ControlHome home="picker">
          <Input
            aria-label="Search"
            placeholder="Search"
            autoComplete="off"
            value={query}
            onValueChange={setQuery}
            start={MagnifyingGlassIcon}
          />
        </ControlHome>
        <div className="flex min-w-0 flex-col" data-testid="chat-choices">
          {shown.map((one) => (
            <Pressable key={one.key} size="row" className="w-full rounded-ctrl " onClick={one.pick}>
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-sm">{one.name}</span>
                {one.more ? <span className="shrink-0 text-xs text-muted-foreground">{one.more}</span> : null}
              </span>
            </Pressable>
          ))}
          {shown.length === 0 ? <EmptyState tier="line" cause={empty} /> : null}
        </div>
      </div>
    </DialogContent>
  )
}

function JoinChoices({ chat, close }: { chat: MenuChat; close: () => void }) {
  const view = useThreads().data
  const run = useWrite(chat.thread)
  const nameOf = (slug: string | null) =>
    slug === null ? SEVERAL : (view?.on.find((one) => one.product === slug)?.name ?? slug)
  const open =
    view?.threads.filter((other) => other.thread !== chat.thread && other.state !== 'ended' && !other.standing) ?? []
  return (
    <Choices
      title={`Join “${chat.title}” with`}
      empty="No other open chat by that name."
      choices={open.map((other) => ({
        key: String(other.thread),
        name: other.title,
        more: other.newProduct ?? nameOf(other.product),
        pick: () => {
          close()
          void run(
            () => joinThread(chat.thread, other.thread),
            'Not joined',
            () =>
              notify('success', {
                message: `Joined with “${other.title}”.`,
                undo: { revert: () => run(() => undoThread(chat.thread), 'Not taken back') },
              }),
          )
        },
      }))}
    />
  )
}

/** The "For" of a chat that is there: a pick moves it to that product, or to none. */
export function ChatFor({ chat, startOpen, onDone }: { chat: MenuChat; startOpen?: boolean; onDone?: () => void }) {
  const view = useThreads().data
  const now = useQuery(nowQuery('24h')).data
  const run = useWrite(chat.thread)
  const on = view?.on ?? []
  const move = (chosen: string[]) => {
    const product = chosen[0] ?? null
    if (product === chat.product && chat.newProduct === null) return
    const name = product === null ? SEVERAL : (on.find((one) => one.product === product)?.name ?? product)
    void run(
      () => moveThread(chat.thread, product),
      'Not moved',
      (moved) =>
        notify('success', {
          message: `Moved to ${name}.`,
          undo: {
            revert: () =>
              run(
                () =>
                  Promise.all(
                    moved.was.map((home) =>
                      moveThread(home.thread, home.product, {
                        products: home.products,
                        newProduct: home.newProduct,
                      }),
                    ),
                  ),
                'Not taken back',
              ),
          },
        }),
    )
  }
  return (
    <ForPicker
      single
      {...(startOpen === undefined ? {} : { startOpen })}
      on={on}
      used={usedLast(view?.used ?? [], on)}
      fresh={[]}
      now={now?.products}
      value={chat.product === null ? [] : [chat.product]}
      {...(chat.newProduct === null ? {} : { none: chat.newProduct })}
      onValueChange={(chosen) => {
        move(chosen)
        onDone?.()
      }}
    />
  )
}

function MoveChoices({ chat, close }: { chat: MenuChat; close: () => void }) {
  return (
    <DialogContent title={`Move “${chat.title}” to`} form size="sm">
      <ChatFor chat={chat} startOpen onDone={close} />
    </DialogContent>
  )
}

/** A chat's own name; empty takes it away, and the first message's words stand again. */
function RenameForm({ chat, close }: { chat: MenuChat; close: () => void }) {
  const [title, setTitle] = useState(chat.title)
  const run = useWrite(chat.thread)
  const save = () => {
    close()
    void run(
      () => nameThread(chat.thread, title.trim() || null),
      'Not renamed',
      (named) =>
        notify('success', {
          message: `Renamed to “${named.title}”.`,
          undo: { revert: () => run(() => nameThread(chat.thread, named.was), 'Not taken back') },
        }),
    )
  }
  return (
    <DialogContent title="Rename the chat" form size="sm">
      <form
        className="flex min-w-0 flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <ControlHome home="command">
          <Input aria-label="Name" autoComplete="off" value={title} onValueChange={setTitle} />
        </ControlHome>
        <Button type="submit" variant="primary" className="self-end">
          <CheckIcon />
          Rename
        </Button>
      </form>
    </DialogContent>
  )
}

/** The dialog an act of a chat opened; `null` draws nothing. */
export function ChatDialog({
  open,
  close,
}: {
  open: { go: 'rename' | 'join' | 'move'; thread: number } | null
  close: () => void
}) {
  const listed = useThreads().data?.threads.find((one) => one.thread === open?.thread)
  // an ended chat is in no list but the ended one
  const ended = useEndedThreads(open !== null && listed === undefined)
  const chat = listed ?? ended.data?.threads.find((one) => one.thread === open?.thread)
  if (open === null || chat === undefined) return null
  const facts = { thread: chat.thread, title: chat.title, product: chat.product, newProduct: chat.newProduct }
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : close())}>
      {open.go === 'join' ? <JoinChoices chat={facts} close={close} /> : null}
      {open.go === 'move' ? <MoveChoices chat={facts} close={close} /> : null}
      {open.go === 'rename' ? <RenameForm chat={facts} close={close} /> : null}
    </Dialog>
  )
}
