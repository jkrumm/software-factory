import {
  NOW_WORDS,
  STATE_LABELS,
  type ThreadChatPlan,
  type ThreadListItemView,
  type ThreadsView,
} from '@software-factory/contract'

/** The page of all chats (`/chats`): where each stands, in which group, and what its head says. */

const CHAT_GROUPS = ['asks', 'works', 'waits', 'quiet', 'ended'] as const
type ChatGroupKey = (typeof CHAT_GROUPS)[number]

const GROUP_WORDS: Record<ChatGroupKey, string> = {
  asks: 'Asks you',
  works: STATE_LABELS.atWork,
  waits: 'Waits',
  quiet: 'Quiet',
  ended: 'Ended',
}

/** A held message is his to look at; one that came back with something is quiet, and its blue dot says so. */
const groupOfChat = ({ state }: Pick<ThreadListItemView, 'state'>): ChatGroupKey =>
  state === 'stuck' ? 'asks' : state === 'back' ? 'quiet' : state

export const CHATS_TABS = ['all', 'open', 'ended'] as const
export type ChatsTab = (typeof CHATS_TABS)[number]

/** Ended chats a group draws before the rest stands behind their number. */
export const ENDED_AT_REST = 6

const SEVERAL = 'Several products'

/** The name of the product a chat stands under; the chat over no product of its own (Just talk) has none. */
export function productOfChat(
  chat: Pick<ThreadListItemView, 'product' | 'newProduct' | 'standing'>,
  on: ThreadsView['on'],
): string {
  if (chat.product !== null) return on.find((one) => one.product === chat.product)?.name ?? chat.product
  return chat.newProduct ?? (chat.standing ? '' : SEVERAL)
}

export interface ChatsWanted {
  tab: ChatsTab
  /** a phone's groups are the rail's: "Just talk", then the products, the ended ones last */
  places?: boolean
  /** a product by the name its rows carry; empty: all */
  product: string
  words: string
  /** the chats the server found the words in: his messages, the agent's, the notes */
  found: ReadonlySet<number>
}

export interface ChatGroup {
  key: string
  label: string
  chats: readonly ThreadListItemView[]
}

const sinceOf = (chat: ThreadListItemView): number => Date.parse(chat.endedAt ?? chat.since)

/** The groups that hold a wanted chat, in their order; inside one the newest first, the standing chat ahead. */
export function chatGroups(
  { threads, on }: Pick<ThreadsView, 'threads' | 'on'>,
  { tab, places = false, product, words, found }: ChatsWanted,
): ChatGroup[] {
  const wanted = words.trim().toLowerCase()
  const shown = threads.filter((chat) => {
    const ended = chat.state === 'ended'
    if ((tab === 'open' && ended) || (tab === 'ended' && !ended)) return false
    const name = productOfChat(chat, on)
    if (product !== '' && name !== product) return false
    return (
      wanted === '' || found.has(chat.thread) || `${chat.title} ${chat.sentence} ${name}`.toLowerCase().includes(wanted)
    )
  })
  const newest = (chats: readonly ThreadListItemView[]) =>
    chats.toSorted((a, b) => Number(b.standing) - Number(a.standing) || sinceOf(b) - sinceOf(a))
  if (places) return placeGroups(shown, on).map((group) => ({ ...group, chats: newest(group.chats) }))
  const byGroup = Map.groupBy(shown, groupOfChat)
  return CHAT_GROUPS.flatMap((key) => {
    const chats = byGroup.get(key)
    return chats ? [{ key, label: GROUP_WORDS[key], chats: newest(chats) }] : []
  })
}

function placeGroups(chats: readonly ThreadListItemView[], on: ThreadsView['on']): ChatGroup[] {
  const ended = chats.filter((chat) => chat.state === 'ended' && !chat.standing)
  const open = chats.filter((chat) => !ended.includes(chat))
  const talk = (chat: ThreadListItemView) => chat.standing || (chat.product === null && chat.newProduct === null)
  const byProduct = Map.groupBy(
    open.filter((chat) => !talk(chat)),
    (chat) => productOfChat(chat, on),
  )
  return [
    { key: 'talk', label: 'Just talk', chats: open.filter(talk) },
    ...[...byProduct]
      .toSorted(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([name, held]) => ({ key: `product:${name}`, label: name, chats: held })),
    { key: 'ended', label: GROUP_WORDS.ended, chats: ended },
  ].filter((group) => group.chats.length > 0)
}

/** The products the filter offers: those a chat stands under. */
export const chatProducts = ({ threads, on }: Pick<ThreadsView, 'threads' | 'on'>): string[] =>
  [...new Set(threads.map((chat) => productOfChat(chat, on)).filter((name) => name !== ''))].toSorted((a, b) =>
    a.localeCompare(b, 'en'),
  )

const NUMBERS = [
  'no',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
]
const countWord = (n: number): string => NUMBERS[n] ?? String(n)
const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

/** The head of the page: who asks and who works, then the rest in one line. */
export function chatsHead(threads: readonly Pick<ThreadListItemView, 'state'>[]): { sentence: string; facts: string } {
  const count = (key: ChatGroupKey) => threads.filter((chat) => groupOfChat(chat) === key).length
  const [asks, works, waits, quiet, ended] = CHAT_GROUPS.map(count) as [number, number, number, number, number]
  const asking = asks === 0 ? null : `${countWord(asks)} ${asks === 1 ? 'chat asks' : 'chats ask'} you`
  const working =
    works === 0
      ? null
      : `${countWord(works)} ${asking === null ? (works === 1 ? 'chat is' : 'chats are') : works === 1 ? 'is' : 'are'} ${NOW_WORDS.atWork.word}`
  const first = [asking, working].filter((part) => part !== null).join(', ')
  const rest = [
    waits > 0 ? `${countWord(waits)} ${waits === 1 ? 'waits' : 'wait'}` : null,
    quiet > 0 ? `${countWord(quiet)} ${quiet === 1 ? 'is' : 'are'} quiet` : null,
    ended > 0 ? `${countWord(ended)} ended` : null,
  ].filter((part) => part !== null)
  return {
    sentence: capital(first === '' ? `no chat asks you or is ${NOW_WORDS.atWork.word}` : first),
    facts: rest.length === 0 ? '' : `${capital(rest.join(', '))}.`,
  }
}

/**
 * The one plan whose cells a chat's row draws: of those with a step to build the newest at work, else the newest, else
 * the newest finished one. `before` is what the finished ones beside it built, `more` the other open ones.
 */
export function rowPlan(
  plans: readonly ThreadChatPlan[],
): { shown: ThreadChatPlan; before: number; more: number } | null {
  const held = plans.filter((plan) => plan.total > 0)
  const open = held.filter((plan) => plan.built < plan.total)
  const shown =
    open.findLast((plan) => plan.steps.some((step) => step.kind === 'at_work')) ?? open.at(-1) ?? held.at(-1)
  if (!shown) return null
  const before = held
    .filter((plan) => plan !== shown && !open.includes(plan))
    .reduce((sum, plan) => sum + plan.built, 0)
  return { shown, before, more: open.filter((plan) => plan !== shown).length }
}
