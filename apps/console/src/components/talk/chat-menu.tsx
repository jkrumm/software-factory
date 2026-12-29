import { DotsThreeIcon, MagnifyingGlassIcon } from '@phosphor-icons/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { notify } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { Dialog, DialogContent } from 'basalt-ui/ui/dialog'
import { Input } from 'basalt-ui/ui/input'
import { Menu, MenuContent, MenuItem, MenuTrigger } from 'basalt-ui/ui/menu'
import { useState, type ReactNode } from 'react'
import { ForPicker } from '@/components/talk/for-picker'
import { ApiError, endThread, joinThread, moveThread, pinThread, splitThread, undoThread } from '@/lib/api'
import { usedLast } from '@/lib/for-picker'
import { nowQuery } from '@/queries/now'
import { threadKey, useThreads } from '@/queries/threads'

// What the owner does to a chat, from its header and from its row in the rail. Nothing asks first: a toast says what
// happened, with Undo where the server can take it back.

export interface MenuChat {
  thread: number
  title: string
  product: string | null
  newProduct: string | null
  pinned: boolean
  ended: boolean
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
          {shown.length === 0 ? <p className="px-2 py-2 text-sm text-muted-foreground">{empty}</p> : null}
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
      () =>
        // no Undo: moving back leaves the product in the chat's list and a new product's name gone
        notify('success', { message: `Moved to ${name}.` }),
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

/**
 * The items of a chat's menu and the list they open. The list stands outside the menu, which is gone once an item is
 * picked: draw `dialog` beside it.
 */
export function useChatMenu(chat: MenuChat): { items: ReactNode; dialog: ReactNode } {
  const run = useWrite(chat.thread)
  const [choosing, setChoosing] = useState<'join' | 'move' | null>(null)
  const close = () => setChoosing(null)
  const pin = (pinned: boolean) =>
    void run(
      () => pinThread(chat.thread, pinned),
      pinned ? 'Not pinned' : 'Not unpinned',
      () =>
        notify('success', {
          message: pinned ? 'Pinned to the list.' : 'Unpinned.',
          undo: { revert: () => run(() => pinThread(chat.thread, !pinned), 'Not taken back') },
        }),
    )
  const end = () =>
    void run(
      () => endThread(chat.thread),
      'Not ended',
      () => notify('success', { message: 'Ended. Write in it, and it opens again.' }),
    )
  const items = (
    <>
      {chat.ended ? null : <MenuItem onClick={() => setChoosing('join')}>Join with another chat</MenuItem>}
      <MenuItem onClick={() => setChoosing('move')}>Move to another product</MenuItem>
      {/* the list holds no ended chat, so a pin there would show nothing */}
      {chat.ended && !chat.pinned ? null : (
        <MenuItem onClick={() => pin(!chat.pinned)}>{chat.pinned ? 'Unpin' : 'Pin to the list'}</MenuItem>
      )}
      {chat.ended ? null : <MenuItem onClick={end}>End</MenuItem>}
    </>
  )
  const dialog = (
    <Dialog open={choosing !== null} onOpenChange={(open) => (open ? undefined : close())}>
      {choosing === 'join' ? <JoinChoices chat={chat} close={close} /> : null}
      {choosing === 'move' ? (
        <DialogContent title={`Move “${chat.title}” to`} form size="sm">
          <ChatFor chat={chat} startOpen onDone={close} />
        </DialogContent>
      ) : null}
    </Dialog>
  )
  return { items, dialog }
}

/** The "..." of the chat on screen. */
export function ChatMoreButton({ chat }: { chat: MenuChat }) {
  const { items, dialog } = useChatMenu(chat)
  return (
    <>
      <Menu>
        <MenuTrigger render={<Button variant="ghost" size="sm" aria-label="Chat actions" data-basalt-hit="" />}>
          <DotsThreeIcon />
        </MenuTrigger>
        <MenuContent align="end">{items}</MenuContent>
      </Menu>
      {dialog}
    </>
  )
}
