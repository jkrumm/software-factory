import type { ThreadListItemView, ThreadsView } from '@software-factory/contract'
import { CircleIcon } from '@phosphor-icons/react'
import { Link, linkOptions } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { RowList, type RowListGroup, type RowListItem } from 'basalt-ui/cards'
import { useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Button } from 'basalt-ui/ui/button'
import { useState, type ReactNode } from 'react'
import { useActs } from '@/components/acts/context'
import { Dot } from '@/components/dot'
import { MarksOrBar } from '@/components/mark'
import { chatTime, DOT_WORDS, dotOf } from '@/lib/chat-rail'
import { type ChatGroup, ENDED_AT_REST, productOfChat, rowPlan } from '@/lib/chats-page'
import { chatActs } from '@/lib/acts'
import { useKept } from '@/lib/held'
import { planMarks } from '@/lib/mark'
import { planCount } from '@/lib/plan-roadmap'

const MINUTE_MS = 60_000

/** A waiting chat's sign, as small as a dot. */
const Ring = (props: { className?: string }) => <CircleIcon {...props} size={8} />

const DOTS = {
  new: { icon: Dot, label: DOT_WORDS.new, tone: 'info' },
  work: { icon: Dot, label: DOT_WORDS.work, tone: 'good' },
} as const

function signOf(chat: ThreadListItemView): RowListItem['sign'] {
  const dot = dotOf(chat)
  if (dot !== null) return DOTS[dot]
  return chat.state === 'waits' ? { icon: Ring, label: 'waits' } : undefined
}

/** The plan's cells and count, the same as on its page. */
function Cells({ held }: { held: NonNullable<ReturnType<typeof rowPlan>> }): ReactNode {
  const { shown: plan, before, more } = held
  const beside = [
    before > 0 ? `and ${before} before` : null,
    more > 0 ? `and ${more} more ${more === 1 ? 'plan' : 'plans'}` : null,
  ].filter((part) => part !== null)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-testid="chat-plan" data-plan={plan.plan}>
      <MarksOrBar plan={plan.plan} name={plan.name} marks={planMarks(plan.plan, { ...plan, now: null })} />
      <p className="shrink-0 text-xs text-muted-foreground tabular-nums">{[planCount(plan), ...beside].join(', ')}</p>
    </div>
  )
}

/** A phone's question, under its row's one line: what he should answer, whole in two lines at most. */
function Question({ chat }: { chat: ThreadListItemView }): ReactNode {
  return (
    <Link
      to="/chats/$id"
      params={{ id: String(chat.thread) }}
      className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground pointer-coarse:min-h-11"
      data-testid="chat-question"
    >
      {chat.sentence}
    </Link>
  )
}

/**
 * `narrow`: a phone's row is one line, its title, its time and its "...": no plan squares, as the rail draws none; a chat that asks him adds its question.
 * `talks`: a talk has no product, seat or plan to say: title, one line, time.
 */
function rowOf(
  chat: ThreadListItemView,
  on: ThreadsView['on'],
  now: Date,
  { narrow, talks, putAway }: { narrow: boolean; talks: boolean; putAway: (chat: ThreadListItemView) => void },
): RowListItem {
  const ended = chat.state === 'ended'
  const sign = signOf(chat)
  const dot = dotOf(chat)
  const short = narrow || talks
  const plan = ended || short ? null : rowPlan(chat.plans)
  return {
    key: String(chat.thread),
    label: chat.title,
    ...(narrow ? {} : { detail: chat.sentence }),
    ...(sign ? { sign } : {}),
    ...(short ? {} : { place: productOfChat(chat, on) }),
    ...(ended || short ? {} : { seat: (chat.seat.now ?? chat.seat.next).name }),
    value: chatTime(chat, now),
    // the phone has no rail: a finished chat is checked off here, without opening it
    ...(chat.held ? { act: { label: 'Put away', onClick: () => putAway(chat) } } : {}),
    href: navTarget(linkOptions({ to: '/chats/$id', params: { id: String(chat.thread) } })),
    ...(plan ? { below: <Cells held={plan} /> } : {}),
    ...(narrow && !talks && chat.state === 'asks' ? { below: <Question chat={chat} /> } : {}),
    data: { 'data-chat': String(chat.thread), ...(dot ? { 'data-dot': dot } : {}) },
  }
}

/**
 * The chats by where they stand. Rows do not move under a mouse: a new order waits until it left. `all` draws every
 * ended one, as a search or a filter asks.
 */
export function ChatsList({
  groups,
  on,
  all = false,
  talks = false,
}: {
  groups: readonly ChatGroup[]
  on: ThreadsView['on']
  all?: boolean
  /** the page of "Just talk": one-line rows, and every talk stands */
  talks?: boolean
}) {
  const [under, setUnder] = useState(false)
  const [opened, setOpened] = useState(false)
  const held = useKept(groups, under)
  const acts = useActs()
  const now = new Date(useNow(MINUTE_MS))
  const narrow = useSizeClass() === 'compact'
  const putAway = (chat: ThreadListItemView) => {
    const act = chatActs({ ...chat, installed: false }).find((one) => one.id === 'put-away')
    if (act) acts.run(act, { kind: 'chat', thread: chat.thread })
  }
  // the order is held, the words and the acts are the newest
  const live = new Map(groups.flatMap((group) => group.chats).map((chat) => [chat.thread, chat]))
  const ended = held.find((group) => group.key === 'ended')?.chats.length ?? 0
  const rest = all || opened ? 0 : Math.max(ended - ENDED_AT_REST, 0)
  const rows = held.map((group): RowListGroup => {
    const chats = group.key === 'ended' && rest > 0 ? group.chats.slice(0, ENDED_AT_REST) : group.chats
    return {
      key: group.key,
      label: group.label,
      count: group.chats.length,
      fold: 'none',
      items: chats.map((chat) => rowOf(live.get(chat.thread) ?? chat, on, now, { narrow, talks, putAway })),
    }
  })
  // every row has its "...": the press is taken by the one menu of all chats (`components/acts/host.tsx`), which finds
  // the chat by the row's link
  const moreOf = (item: RowListItem) => [
    {
      id: 'acts',
      label: 'What you can do',
      run: () => acts.open({ kind: 'chat', thread: Number(item.key) }, { x: 0, y: 0 }),
    },
  ]
  return (
    <div
      id="all"
      data-testid="chat-list"
      data-shot="chat-list"
      className="flex min-w-0 flex-col items-start gap-2"
      onPointerEnter={(event) => setUnder(event.pointerType === 'mouse')}
      onPointerLeave={() => setUnder(false)}
    >
      <div className="w-full min-w-0">
        <RowList size={talks ? 32 : 48} label="Chats" groups={rows} menu={moreOf} />
      </div>
      {rest > 0 ? (
        <Button variant="ghost" size="sm" data-basalt-hit="" onClick={() => setOpened(true)}>
          {rest} more
        </Button>
      ) : null}
    </div>
  )
}
