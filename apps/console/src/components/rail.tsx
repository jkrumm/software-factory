import { CoffeeIcon, PackageIcon } from '@phosphor-icons/react'
import { NOW_WORDS, type ProductHead, type ThreadListItemView } from '@software-factory/contract'
import { useQuery } from '@tanstack/react-query'
import { linkOptions, useLocation, useRouter } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { navTarget } from 'basalt-ui/router'
import type { RailBlock } from 'basalt-ui/shell'
import { type ComponentProps, useEffect, useMemo, useState } from 'react'
import { usePutAway } from '@/components/acts/use-put-away'
import { railTime } from '@/lib/chat-rail'
import { rowPlan } from '@/lib/chats-page'
import { endedToday } from '@/lib/ended'
import { useKept } from '@/lib/held'
import { chatOfPath } from '@/lib/iris'
import { ALL_PRODUCTS } from '@/lib/path'
import { planCount } from '@/lib/plan-roadmap'
import { NOTHING_LISTED, type RailList, railList, SEVERAL } from '@/lib/rail-list'
import { useEnded } from '@/queries/ended'
import { atWorkQuery, useDownProducts } from '@/queries/now'
import { useProductHeads } from '@/queries/products'
import { useThreads } from '@/queries/threads'

const MINUTE_MS = 60_000
const RAIL_LIST = '[data-slot="shell-rail-list"]'
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1)
/** Names of agents a product's facts list before it says how many more. */
const FACT_AGENTS = 2

/** The list as it was while a mouse is over it (a finger is not: it lifts), so no row moves under the pointer. */
function useHeldInRail<T>(value: T): T {
  const [under, setUnder] = useState(false)
  // the list is the shell's element, so the pointer is followed on the page: onto another part, or out of the window
  useEffect(() => {
    const over = (event: PointerEvent) =>
      setUnder(event.pointerType === 'mouse' && event.target instanceof Element && !!event.target.closest(RAIL_LIST))
    const out = () => setUnder(false)
    const page = document.documentElement
    document.addEventListener('pointerover', over)
    page.addEventListener('pointerleave', out)
    return () => {
      document.removeEventListener('pointerover', over)
      page.removeEventListener('pointerleave', out)
    }
  }, [])
  return useKept(value, under)
}

const sameSet = <T,>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean =>
  a.size === b.size && [...a].every((x) => b.has(x))

/** An icon that says how many rows it opens to: what the folded rail shows for a list. */
function countIcon(Icon: typeof PackageIcon, count: number) {
  return ({ className }: ComponentProps<typeof PackageIcon>) => (
    <span className={cn('relative inline-flex', className)}>
      <Icon className="size-full" aria-hidden />
      {count > 0 ? (
        <span className="absolute -end-2 -bottom-2 text-micro font-medium tabular-nums">{count}</span>
      ) : null}
    </span>
  )
}

/** A chat's sign: what it does or waits for, else that it holds something new for him. */
const stateOf = (chat: ThreadListItemView) => {
  if (chat.state === 'asks' || chat.state === 'stuck') return chat.state
  if (chat.state === 'works') return 'work'
  if (chat.state === 'waits') return 'waits'
  if (chat.new) return 'new'
  return chat.state === 'ended' ? 'ended' : 'quiet'
}

const chatFacts = (chat: ThreadListItemView) => {
  const plan = rowPlan(chat.plans)?.shown
  return {
    title: chat.title,
    line: chat.sentence,
    pairs: [
      ...(plan ? [{ label: 'Plan', value: `${plan.name}, ${planCount(plan)}` }] : []),
      { label: 'Model', value: (chat.seat.now ?? chat.seat.next).name },
      ...(chat.pinned ? [{ label: 'Pinned', value: 'yes' }] : []),
    ],
  }
}

/** The rail's blocks "Chats" (Just talk) and "Products" (`docs/design/chat-rail.md`). */
export function useProductRail(path: string, blind: boolean): readonly RailBlock[] {
  const router = useRouter()
  const chats = useThreads()
  const threads = chats.data
  const read = useProductHeads()
  const products = read.data?.products
  // who works and what is broken come from the reads the Overview's row has, which the stream keeps: the heads are a
  // board the server renews behind, and hold the names and the pins
  const work = useQuery(atWorkQuery).data
  // a new set on every render: the list is built from its words, so it stays the same one while they do
  const downNames = [...useDownProducts()].toSorted().join('\n')
  // a list nobody could read says so: without it an agent at work or a pin would look like none
  // `blind`: the frame could not read the faults or who works, as its Overview row says
  const unread = blind || (read.isError && !products) || (chats.isError && !threads)
  const current = chatOfPath(path)
  const putAway = usePutAway()
  const here = useLocation({ select: (location) => location.pathname })
  const now = useNow(MINUTE_MS)
  // the same rows as the head of the Ended page, so both say one count; unread is no count of none
  const ended = useEnded()
  const endedRows = ended.data?.rows
  const endedEnd = endedRows ? `${endedToday(endedRows, now)} today` : ended.isError ? 'Not read' : null
  // what was listed stays until he changes the page
  const [kept, setKept] = useState({ path: here, listed: NOTHING_LISTED })
  const since = kept.path === here ? kept.listed : NOTHING_LISTED
  const list = useMemo(() => {
    const down = new Set(downNames === '' ? [] : downNames.split('\n'))
    // an agent names its product by name or by key
    const workOn = (key: string, name: string) =>
      work?.agents.filter((agent) => agent.product === name || agent.product === key).length ?? null
    return railList({
      threads: threads?.threads ?? [],
      talks: threads?.talks ?? 0,
      on: threads?.on ?? [],
      products:
        products?.map(({ key, name, pinned, broken, lastAgentEndedAt }) => ({
          key,
          name,
          pinned,
          lastAgentEndedAt,
          // the head knows every product a fault hits, the stream's read the newest faults by one name each
          broken: broken || down.has(name) || down.has(key),
          atWork: workOn(key, name),
        })) ?? [],
      current,
      now,
      kept: since,
    })
  }, [threads, products, work, downNames, current, now, since])
  if (
    kept.path !== here ||
    !sameSet(kept.listed.chats, list.listed.chats) ||
    !sameSet(kept.listed.products, list.listed.products)
  )
    setKept({ path: here, listed: list.listed })
  const held: RailList = useHeldInRail(list)
  // the order is held, the words are the newest
  const live = new Map((threads?.threads ?? []).map((chat) => [chat.thread, chat]))
  const heads = new Map((products ?? []).map((head) => [head.key, head]))

  // one the list reads no more, or he put away, goes at once: a row held under the mouse would be the one he clicked
  const stands = (old: ThreadListItemView) => {
    const chat = live.get(old.thread)
    return chat !== undefined && !(chat.state === 'ended' && chat.putAway)
  }
  const chatHref = (id: string) => navTarget(linkOptions({ to: '/chats/$id', params: { id } }))
  const row = (old: ThreadListItemView) => {
    const chat = live.get(old.thread) ?? old
    const signAct = putAway(chat)
    return {
      id: String(chat.thread),
      title: chat.title,
      state: stateOf(chat),
      ...(signAct ? { signAct } : {}),
      facts: chatFacts(chat),
      end: railTime(chat, now),
      asks: chat.state === 'asks',
      fresh: chat.new,
      href: chatHref(String(chat.thread)),
      current: chat.thread === current,
    } as const
  }
  const newChat = (search: { new: true; for?: string } | { for: string }) => () => {
    void router.navigate({ to: '/chats', search })
  }
  const factsOf = (head: ProductHead) => {
    const names = (work?.agents ?? [])
      .filter((agent) => agent.product === head.name || agent.product === head.key)
      .map((agent) => agent.short)
    const rest = names.length - FACT_AGENTS
    const agents = [...names.slice(0, FACT_AGENTS), ...(rest > 0 ? [`${rest} more`] : [])].join(', ')
    return {
      title: head.name,
      line: head.sentence,
      pairs: [
        { label: capital(NOW_WORDS.atWork.word), value: head.counts.atWork ?? 'not read' },
        { label: capital(NOW_WORDS.queued.word), value: head.counts.queued ?? 'not read' },
        { label: 'Shipped, 24 h', value: head.counts.shipped ?? 'not read' },
        ...(agents === '' ? [] : [{ label: 'Agents', value: agents }]),
      ],
    }
  }

  const talkBlock: RailBlock = {
    kind: 'list',
    id: 'chats',
    label: unread ? 'Chats, not read' : 'Chats',
    icon: countIcon(CoffeeIcon, held.talk.length),
    groups: [
      {
        id: 'talk',
        head: {
          name: 'Just talk',
          href: chatHref('talk'),
          current: here === '/chats/talk',
          // it names no product: the box of the new chat then says "Just talk"
          add: { label: 'New chat', onPress: newChat({ new: true, for: '' }) },
        },
        rows: [
          ...held.talk.filter(stands).map(row),
          ...(held.earlier > 0 ? [{ id: 'earlier', title: `${held.earlier} earlier`, href: chatHref('talk') }] : []),
        ],
      },
    ],
  }

  const productBlock: RailBlock = {
    kind: 'list',
    id: 'products',
    label: unread ? 'Products, not read' : 'Products',
    icon: countIcon(
      PackageIcon,
      held.products.reduce((sum, product) => sum + product.chats.length, 0),
    ),
    more: { label: products ? `All ${products.length}` : 'All', href: ALL_PRODUCTS },
    groups: [
      ...held.products.map(({ id, head, chats }) => {
        const key = head.key
        const full = key === null ? undefined : heads.get(key)
        return {
          id,
          head: {
            name: head.name,
            href:
              key === null
                ? navTarget(linkOptions({ to: '/chats' }))
                : navTarget(linkOptions({ to: '/products/$name', params: { name: key } })),
            current: key !== null && here === `/products/${key}`,
            ...(head.sign ? { sign: head.sign } : {}),
            // several products is no one thing a new chat could be for
            ...(id === SEVERAL
              ? {}
              : {
                  add: {
                    label: `New chat for ${head.name}`,
                    onPress: newChat(key === null ? { new: true } : { for: key }),
                  },
                }),
            ...(key === null
              ? {}
              : {
                  count: {
                    value: head.work,
                    label: NOW_WORDS.atWork.word,
                    onPress: () => void router.navigate({ to: '/products/$name/work', params: { name: key } }),
                  },
                }),
            ...(full ? { facts: factsOf(full) } : {}),
          },
          rows: chats.filter(stands).map(row),
        }
      }),
      {
        id: 'all',
        rows: [
          {
            id: 'all',
            title: 'All chats',
            href: navTarget(linkOptions({ to: '/chats' })),
            current: here === '/chats',
          },
          {
            id: 'ended',
            title: 'Ended agents',
            ...(endedEnd === null ? {} : { end: endedEnd }),
            href: navTarget(linkOptions({ to: '/work/ended' })),
            current: here === '/work/ended',
          },
        ],
      },
    ],
  }
  return [talkBlock, productBlock]
}
