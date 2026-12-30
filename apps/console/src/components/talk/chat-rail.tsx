import type { ThreadListItemView } from '@software-factory/contract'
import { CoffeeIcon, MagnifyingGlassIcon, PlusIcon, PushPinIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { Kbd } from 'basalt-ui/ui/kbd'
import { chatTime, DOT_WORDS, dotOf } from '@/lib/chat-rail'
import { planCount } from '@/lib/plan-roadmap'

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
  large,
  now,
}: {
  chat: ThreadListItemView
  current: boolean
  large: boolean
  now: Date
}) {
  const dot = dotOf(chat)
  return (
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
    >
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
          data-shot-cut="two lines at most"
          className={cn(
            'line-clamp-2 text-xs wrap-anywhere',
            dot === 'new' ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          {chat.sentence}
        </span>
        <span className="sr-only">
          {[dot === null ? null : DOT_WORDS[dot], chat.total > 0 ? planCount(chat) : null].filter(Boolean).join(', ')}
        </span>
      </span>
    </Link>
  )
}

/** The rail's first line under its mark: New chat and Find. */
export function RailStart({ onFind }: { onFind: () => void }) {
  return (
    <div className="flex gap-1 pt-1">
      <Link
        to="/chats"
        // oxlint-disable-next-line basalt/router-search -- `new` is that route's own validated param, no store field holds it; no basalt-ui gap
        search={{ new: true }}
        aria-label="New chat"
        className={cn(buttonVariants({ variant: 'secondary' }), 'flex-1')}
      >
        <PlusIcon aria-hidden />
        New chat
        <Kbd aria-hidden="true">N</Kbd>
      </Link>
      <Button variant="secondary" className="flex-1" aria-label="Find" onClick={onFind}>
        <MagnifyingGlassIcon aria-hidden />
        Find
        <Kbd aria-hidden="true">⌘K</Kbd>
      </Button>
    </div>
  )
}
