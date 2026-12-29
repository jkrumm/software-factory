import type { ThreadListItemView, ThreadsView } from '@software-factory/contract'
import { CoffeeIcon, MagnifyingGlassIcon, PlusIcon, PushPinIcon } from '@phosphor-icons/react'
import { Link, useLocation } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from 'basalt-ui/ui/context-menu'
import { Kbd } from 'basalt-ui/ui/kbd'
import { useState } from 'react'
import { useChatMenu } from '@/components/talk/chat-menu'
import { chatTime, dotOf, type RailGroup, railGroups } from '@/lib/chat-rail'
import { chatOfPath } from '@/lib/iris'
import { planCount } from '@/lib/plan-roadmap'
import { useDownProducts } from '@/queries/now'
import { useThreads } from '@/queries/threads'

const MINUTE_MS = 60_000

/** Past so many open chats a row's sentence takes one line, so the list stays on one screen. */
const MANY_CHATS = 30

const DOT_WORDS = { new: 'new for you', work: 'an agent works' } as const

const RADIUS = 8
const AROUND = 2 * Math.PI * RADIUS

/** The steps built of all, as a ring, with the chat's dot in it. */
function Ring({ chat }: { chat: ThreadListItemView }) {
  const dot = dotOf(chat)
  const part = chat.total > 0 ? chat.built / chat.total : 0
  return (
    <svg className="size-5 shrink-0" viewBox="0 0 20 20" aria-hidden="true">
      {/* dotted: no plan yet, so no share to draw */}
      <circle
        cx="10"
        cy="10"
        r={RADIUS}
        fill="none"
        strokeWidth="2"
        strokeDasharray={chat.total > 0 ? undefined : `2 ${AROUND / 12 - 2}`}
        className="stroke-border"
      />
      {part > 0 ? (
        <circle
          cx="10"
          cy="10"
          r={RADIUS}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={`${AROUND * Math.max(part, 0.03)} ${AROUND}`}
          transform="rotate(-90 10 10)"
          // oxlint-disable-next-line basalt/tw-off-law -- the ring's arc takes the dot's hue, as drawn; no part draws a ring with a dot in it; no basalt-ui gap
          className={dot === 'new' ? 'stroke-brand' : 'stroke-muted-foreground'}
        />
      ) : null}
      {dot === null ? null : (
        // oxlint-disable-next-line basalt/tw-off-law -- the dot inside the ring, whose words the row says to a screen reader: a Status would add a second glyph; no basalt-ui gap
        <circle cx="10" cy="10" r="4" data-dot={dot} className={dot === 'new' ? 'fill-brand' : 'fill-lamp'} />
      )}
    </svg>
  )
}

export function ChatRow({
  chat,
  current,
  oneLine,
  large,
  now,
}: {
  chat: ThreadListItemView
  current: boolean
  oneLine: boolean
  large: boolean
  now: Date
}) {
  const dot = dotOf(chat)
  const { items, dialog } = useChatMenu({
    thread: chat.thread,
    title: chat.title,
    product: chat.product,
    newProduct: chat.newProduct,
    pinned: chat.pinned,
    ended: chat.state === 'ended',
  })
  const link = (
    <Link
      to="/chats/$id"
      params={{ id: chat.standing ? 'talk' : String(chat.thread) }}
      data-chat={chat.thread}
      data-rail-row
      aria-current={current ? 'page' : undefined}
      className={cn(
        'flex min-w-0 gap-2 rounded-ctrl px-2 py-1 outline-none hover:bg-accent focus-ring aria-[current=page]:bg-selected data-open:bg-accent',
        large && 'min-h-11 py-2',
      )}
    />
  )
  return (
    <>
      {/* the standing chat cannot be ended, joined or moved */}
      <ContextMenu disabled={chat.standing}>
        <ContextMenuTrigger render={link}>
          {chat.standing ? (
            <CoffeeIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
          ) : (
            <Ring chat={chat} />
          )}
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span
                data-slot="chat-title"
                data-shot-cut="a title holds one line"
                className={cn(
                  'min-w-0 flex-1 truncate text-sm',
                  dot === 'new' ? 'font-bold' : 'font-medium',
                  chat.state === 'ended' && 'text-muted-foreground',
                )}
              >
                {chat.title}
              </span>
              {/* a pin stands where the time would: what he keeps at hand needs no age */}
              {chat.pinned && chat.state !== 'works' ? (
                <span className="self-center text-muted-foreground">
                  <PushPinIcon aria-hidden className="size-3" />
                  <span className="sr-only">Pinned</span>
                </span>
              ) : (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{chatTime(chat, now)}</span>
              )}
            </span>
            <span
              data-slot="chat-sentence"
              data-shot-cut={oneLine ? 'one line past 30 open chats, so 80 fit a screen' : 'two lines at most'}
              className={cn(
                'text-xs wrap-anywhere',
                oneLine ? 'block truncate' : 'line-clamp-2',
                dot === 'new' ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {chat.sentence}
            </span>
            <span className="sr-only">
              {[dot === null ? null : DOT_WORDS[dot], chat.total > 0 ? planCount(chat) : null]
                .filter(Boolean)
                .join(', ')}
            </span>
          </span>
        </ContextMenuTrigger>
        <ContextMenuContent>{items}</ContextMenuContent>
      </ContextMenu>
      {dialog}
    </>
  )
}

/** One product's rows: its name, its chats and the quiet ones behind their number. A product's page can show it too. */
function ProductChats({
  group,
  chats,
  current = null,
  oneLine = false,
  large = false,
  broken = false,
  now,
}: {
  group: RailGroup
  chats: ReadonlyMap<number, ThreadListItemView>
  current?: number | null
  oneLine?: boolean
  large?: boolean
  broken?: boolean
  now: Date
}) {
  const [open, setOpen] = useState(false)
  // the chat on screen is in the list even while its product keeps it behind the number
  const here = !open && current !== null && group.quiet.includes(current) ? [current] : []
  const rows = [...group.shown, ...(open ? group.quiet : here)].flatMap((n) => chats.get(n) ?? [])
  const heading = 'min-w-0 truncate text-xs font-medium text-muted-foreground'
  return (
    <div data-rail-group={group.key} className="flex flex-col">
      <div className={cn('flex min-h-6 items-center gap-1.5 px-2', large && 'min-h-11')}>
        {group.product === null ? (
          <>
            <span className={heading}>{group.name}</span>
            {group.fresh ? <span className="shrink-0 text-xs text-muted-foreground">no repo yet</span> : null}
          </>
        ) : (
          <Link
            to="/products/$name"
            params={{ name: group.product }}
            data-rail-row
            className={cn(
              heading,
              'rounded-ctrl py-1 outline-none hover:text-foreground focus-ring pointer-coarse:min-w-11 pointer-coarse:py-3.5',
              large && 'py-3',
            )}
          >
            {group.name}
          </Link>
        )}
        {broken ? (
          <span className="flex items-center">
            {/* oxlint-disable-next-line basalt/tw-off-law -- one mark on a product's name, whose words follow for a screen reader: a Status would add a verdict word to every outage; no basalt-ui gap */}
            <span aria-hidden="true" className="size-2 rounded-full bg-bad" />
            <span className="pl-1 text-xs text-muted-foreground">broken</span>
          </span>
        ) : null}
        {group.quiet.length > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            data-rail-row
            data-rail-quiet
            aria-expanded={open}
            aria-label={`${group.name}, ${group.quiet.length} quiet`}
            onClick={() => setOpen(!open)}
          >
            {group.quiet.length} quiet
          </Button>
        ) : null}
      </div>
      {rows.map((chat) => (
        <ChatRow
          key={chat.thread}
          chat={chat}
          current={chat.thread === current}
          oneLine={oneLine}
          large={large}
          now={now}
        />
      ))}
    </div>
  )
}

/** Arrows move from row to row; Esc goes one step out: the open quiet rows first, then the list. */
function onListKeys(list: HTMLElement, event: KeyboardEvent): void {
  const target = event.target as HTMLElement
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const rows = [...list.querySelectorAll<HTMLElement>('[data-rail-row]')]
    const at = rows.indexOf(target)
    if (at < 0) return
    event.preventDefault()
    rows[Math.min(Math.max(at + (event.key === 'ArrowDown' ? 1 : -1), 0), rows.length - 1)]?.focus()
  }
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  const quiet = target
    .closest('[data-rail-group]')
    ?.querySelector<HTMLElement>('[data-rail-quiet][aria-expanded="true"]')
  if (quiet) {
    quiet.focus()
    quiet.click()
  } else target.blur()
}

/**
 * Listens on the list itself, so its Esc ends here and not at the page's "go back", and says whether a mouse is over it
 * (a finger is not: it lifts).
 */
function listening(setUnder: (under: boolean) => void) {
  return (list: HTMLElement | null) => {
    if (!list) return
    const listeners = {
      keydown: (event: Event) => onListKeys(list, event as KeyboardEvent),
      pointerenter: (event: Event) => setUnder((event as PointerEvent).pointerType === 'mouse'),
      pointerleave: () => setUnder(false),
    }
    for (const [type, listener] of Object.entries(listeners)) list.addEventListener(type, listener)
    return () => {
      for (const [type, listener] of Object.entries(listeners)) list.removeEventListener(type, listener)
    }
  }
}

/** The order and the rows of `view`, held while a mouse is over the list, each row still saying what is new. */
function useHeld(view: ThreadsView | undefined) {
  const [under, setUnder] = useState(false)
  const [kept, setKept] = useState(view)
  const [ref] = useState(() => listening(setUnder))
  if (!under && kept !== view) setKept(view)
  const placed = under ? (kept ?? view) : view
  return {
    ref,
    groups: placed ? railGroups(placed) : [],
    chats: new Map([...(placed?.threads ?? []), ...(view?.threads ?? [])].map((chat) => [chat.thread, chat])),
  }
}

/** The chats by product, in the rail and on `/chats`. Rows do not move under a mouse: a new order waits until it left. */
export function ChatList({ large = false }: { large?: boolean }) {
  const view = useThreads().data
  const down = useDownProducts()
  const standing = view?.threads.find((chat) => chat.standing)?.thread ?? null
  const current = useLocation({ select: (location) => chatOfPath(location.pathname, standing) })
  const { ref, groups, chats } = useHeld(view)
  const now = new Date(useNow(MINUTE_MS))
  if (!view) return null
  const oneLine = !large && view.threads.filter((chat) => chat.state !== 'ended').length > MANY_CHATS
  return (
    <fieldset
      ref={ref}
      data-testid="chat-list"
      data-shot={large ? 'chat-list' : undefined}
      aria-label="Chats"
      className="flex min-w-0 flex-col gap-2"
    >
      {view.threads
        .filter((chat) => chat.standing)
        .map((chat) => (
          <ChatRow
            key={chat.thread}
            chat={chat}
            current={chat.thread === current}
            oneLine={oneLine}
            large={large}
            now={now}
          />
        ))}
      {groups.map((group) => (
        <ProductChats
          key={group.key}
          group={group}
          chats={chats}
          current={current}
          oneLine={oneLine}
          large={large}
          broken={group.product !== null && down.has(group.product)}
          now={now}
        />
      ))}
    </fieldset>
  )
}

/** The rail's part under the places: New chat, Find, then the chats. */
export function ChatRail({ onFind }: { onFind: () => void }) {
  return (
    <div className="flex flex-col gap-3 pt-2">
      <div className="flex gap-1">
        <Link
          to="/chats"
          // oxlint-disable-next-line basalt/router-search -- `new` is that route's own validated param, no store field holds it; no basalt-ui gap
          search={{ new: true }}
          aria-label="New chat"
          className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'flex-1')}
        >
          <PlusIcon aria-hidden />
          New chat
          <Kbd aria-hidden="true">N</Kbd>
        </Link>
        <Button variant="secondary" size="sm" className="flex-1" aria-label="Find" onClick={onFind}>
          <MagnifyingGlassIcon aria-hidden />
          Find
          <Kbd aria-hidden="true">⌘K</Kbd>
        </Button>
      </div>
      <ChatList />
    </div>
  )
}
