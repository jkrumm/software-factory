import { useQuery } from '@tanstack/react-query'
import { type Act, changeActs, chatActs, productActs } from '@/lib/acts'
import { chatTargetOf, keyOfProduct, productAt, stoppedOf, switchActs } from '@/lib/product'
import type { ThingRef } from '@/lib/thing'
import { useIssue } from '@/queries/detail'
import { queueQuery } from '@/queries/now'
import { useProduct, useProductsLive } from '@/queries/products'
import { useProjectIndex } from '@/queries/projects'
import { agentOver } from '@/lib/agent'
import { useEndedThreads, useThreads } from '@/queries/threads'

/** An installed app has no tabs to open one in. */
const installed = () => window.matchMedia('(display-mode: standalone)').matches

export interface ThingActs {
  /** what the menu is of, in words; null while it is read */
  name: string | null
  /** null while its facts are read */
  acts: Act[] | null
  /** its facts could not be read */
  failed: boolean
}

const READING: ThingActs = { name: null, acts: null, failed: false }
const FAILED: ThingActs = { name: null, acts: null, failed: true }

/** A grey reason stands alone on its line, so it opens with a capital. */
const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)

function useChangeActs(number: number | null): ThingActs {
  const detail = useIssue(String(number), number !== null)
  const queued = detail.data?.state === 'queued' || detail.data?.state === 'settling'
  const queue = useQuery({ ...queueQuery, enabled: number !== null && queued })
  if (number === null) return READING
  const issue = detail.data
  if (!issue) return detail.isError ? FAILED : READING
  if (queued && !queue.data) return queue.isError ? FAILED : READING
  const entry = queue.data?.entries?.find((one) => one.issue === issue.ref)
  // a waiting lead's process is ended and started again: it is over only as the agent's page says (agentOver)
  const last = issue.sessions.at(-1)
  return {
    name: issue.title,
    failed: false,
    acts: changeActs({
      issue: issue.ref,
      number: issue.id,
      title: issue.title,
      state: issue.state,
      waitReason: issue.reason,
      outcome: issue.outcome,
      next: entry?.next != null,
      // `entries: null` is a look nobody has taken: whether it is put next is not known, so it is not offered
      hold:
        queued && queue.data?.entries === null
          ? 'The queue is not read yet'
          : entry === undefined || entry.canStart
            ? null
            : capital(entry.ends?.words ?? entry.reasons[0]?.words ?? 'It cannot start yet'),
      session: last && !agentOver(issue, last.id) ? last.id : null,
      orderedBy: issue.orderedBy?.thread ?? null,
      look: issue.shown?.look ?? null,
      installed: installed(),
    }),
  }
}

function useChatActs(thread: number | null): ThingActs {
  const open = useThreads()
  const found = open.data?.threads.find((one) => one.thread === thread)
  // an ended chat is in no list but the ended one
  const ended = useEndedThreads(thread !== null && open.data !== undefined && found === undefined)
  if (thread === null) return READING
  const chat = found ?? ended.data?.threads.find((one) => one.thread === thread)
  if (!chat) return open.isError || ended.isError || ended.data ? FAILED : READING
  return { name: chat.title, failed: false, acts: chatActs({ ...chat, installed: installed() }) }
}

function useProductActs(slug: string | null): ThingActs {
  // nothing of a product is read where none is asked about: Find asks on every page, closed too
  const live = useProductsLive(slug !== null)
  const threads = useThreads()
  const index = useProjectIndex(slug !== null)
  const listed = live.data && slug !== null ? productAt(live.data.products, slug) : undefined
  // only for his pin; its page reads the same
  const page = useProduct(listed ? keyOfProduct(listed) : '', listed !== undefined)
  if (slug === null) return READING
  if (!live.data || !threads.data || !index.data)
    return live.isError || threads.isError || index.isError ? FAILED : READING
  const product = productAt(live.data.products, slug)
  if (!product) return FAILED
  const repos = product.repos.map((one) => one.repo)
  const stopped = stoppedOf(repos, new Map(index.data.projects.map((one) => [one.name, one.queue] as const)))
  const target = chatTargetOf(threads.data.on, product.product)
  const texts = switchActs(product.product, stopped)
  if (page.data === undefined && !page.isError) return READING
  return {
    name: product.product,
    failed: false,
    acts: productActs({
      slug: target.slug,
      name: product.product,
      hasChat: target.on,
      stop: texts.find((act) => act.label === 'Stop all work here')?.text ?? null,
      goOn: texts.find((act) => act.label === 'Go on')?.text ?? null,
      stopCommand: texts.find((act) => act.label === 'Stop all work here')?.command ?? null,
      goOnCommand: texts.find((act) => act.label === 'Go on')?.command ?? null,
      pinned: page.data?.pinned ?? null,
      repos,
      installed: installed(),
    }),
  }
}

/** The acts of one thing, from the reads its page uses; only its own kind is read. */
export function useThingActs(ref: ThingRef | null): ThingActs {
  const change = useChangeActs(ref?.kind === 'change' ? ref.number : null)
  const chat = useChatActs(ref?.kind === 'chat' ? ref.thread : null)
  const product = useProductActs(ref?.kind === 'product' ? ref.slug : null)
  return ref?.kind === 'change' ? change : ref?.kind === 'chat' ? chat : ref ? product : READING
}
