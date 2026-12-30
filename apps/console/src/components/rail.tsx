import { PackageIcon } from '@phosphor-icons/react'
import { linkOptions, useLocation } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useNow } from 'basalt-ui'
import { navTarget } from 'basalt-ui/router'
import type { RailBlock } from 'basalt-ui/shell'
import { useEffect, useMemo, useState } from 'react'
import { chatTime } from '@/lib/chat-rail'
import { useKept } from '@/lib/held'
import { chatOfPath } from '@/lib/iris'
import { ALL_PRODUCTS } from '@/lib/path'
import { railList, type RailList } from '@/lib/rail-list'
import { endedToday } from '@/lib/ended'
import { useEnded } from '@/queries/ended'
import { atWorkQuery, useDownProducts } from '@/queries/now'
import { useProductHeads } from '@/queries/products'
import { useThreads } from '@/queries/threads'
import type { ThreadListItemView } from '@software-factory/contract'

const MINUTE_MS = 60_000
const RAIL_LIST = '[data-slot="shell-rail-list"]'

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

/** The rail's "Products" block and the dialog its rows open. */
export function useProductRail(path: string, blind: boolean): RailBlock {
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
  const standing = threads?.threads.find((chat) => chat.standing)?.thread ?? null
  const current = chatOfPath(path, standing)
  const here = useLocation({ select: (location) => location.pathname })
  const now = new Date(useNow(MINUTE_MS))
  // the same rows as the head of the Ended page, so both say one count; unread is no count of none
  const ended = useEnded()
  const endedRows = ended.data?.rows
  const endedEnd = endedRows ? `${endedToday(endedRows, now.getTime())} today` : ended.isError ? 'Not read' : null
  const list = useMemo(() => {
    const down = new Set(downNames === '' ? [] : downNames.split('\n'))
    // an agent names its product by name or by key
    const workOn = (key: string, name: string) =>
      work?.agents.filter((agent) => agent.product === name || agent.product === key).length ?? null
    return railList({
      threads: threads?.threads ?? [],
      on: threads?.on ?? [],
      products:
        products?.map(({ key, name, pinned, broken }) => ({
          key,
          name,
          pinned,
          // the head knows every product a fault hits, the stream's read the newest faults by one name each
          broken: broken || down.has(name) || down.has(key),
          atWork: workOn(key, name),
        })) ?? [],
      current,
    })
  }, [threads, products, work, downNames, current])
  const held: RailList = useHeldInRail(list)
  // the order is held, the words are the newest
  const live = new Map((threads?.threads ?? []).map((chat) => [chat.thread, chat]))

  const row = (old: ThreadListItemView) => {
    const chat = live.get(old.thread) ?? old
    const id = chat.standing ? 'talk' : String(chat.thread)
    const asks = chat.state === 'asks'
    return {
      id,
      title: chat.standing ? 'Just talk' : chat.title,
      say: chat.sentence,
      end: asks ? 'Asks you' : chatTime(chat, now),
      asks,
      fresh: chat.new,
      href: navTarget(linkOptions({ to: '/chats/$id', params: { id } })),
      current: chat.thread === current,
    }
  }
  const more = (id: string, count: number, key: string | null) =>
    count === 0
      ? []
      : [
          {
            id: `${id}-more`,
            title: `${count} more`,
            href:
              key === null
                ? navTarget(linkOptions({ to: '/chats' }))
                : navTarget(linkOptions({ to: '/products/$name', params: { name: key } })),
          },
        ]

  const block: RailBlock = {
    kind: 'list',
    id: 'products',
    label: unread ? 'Products, not read' : 'Products',
    icon: PackageIcon,
    more: { label: products ? `All ${products.length}` : 'All', href: ALL_PRODUCTS },
    groups: [
      { id: 'talk', rows: [...held.talk.map(row), ...more('talk', held.talkMore, null)] },
      ...held.products.map(({ id, head, chats, more: cut }) => ({
        id,
        head: {
          name: head.name,
          href:
            head.key === null
              ? navTarget(linkOptions({ to: '/chats' }))
              : navTarget(linkOptions({ to: '/products/$name', params: { name: head.key } })),
          current: head.key !== null && here === `/products/${head.key}`,
          ...(head.sign ? { sign: head.sign } : {}),
          work: head.work,
        },
        rows: [...chats.map(row), ...more(id, cut, head.key)],
      })),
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
  return block
}
