import { useQuery } from '@tanstack/react-query'
import { type Act, changeActs, chatActs, documentActs, productActs } from '@/lib/acts'
import { chatTargetOf, productAt, stoppedOf, switchActs } from '@/lib/product'
import type { ThingRef } from '@/lib/thing'
import { useArtifact, useIssue } from '@/queries/detail'
import { queueQuery } from '@/queries/now'
import { useProductHeads } from '@/queries/products'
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
  const chats = useThreads()
  const threads = chats.data?.threads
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
      beside:
        issue.orderedBy?.thread ??
        (threads ? (threads.find((chat) => chat.standing)?.thread ?? null) : chats.isError ? 'failed' : 'unread'),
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
  // nothing of a product is read where none is asked about: Find asks on every page, closed too. The heads hold every
  // product that has a page
  const heads = useProductHeads(slug !== null)
  const threads = useThreads()
  const index = useProjectIndex(slug !== null)
  if (slug === null) return READING
  if (!heads.data || !threads.data || !index.data)
    return heads.isError || threads.isError || index.isError ? FAILED : READING
  const product = productAt(
    heads.data.products.map((one) => ({ ...one, product: one.name })),
    slug,
  )
  if (!product) return FAILED
  const { repos } = product
  const stopped = stoppedOf(repos, new Map(index.data.projects.map((one) => [one.name, one.queue] as const)))
  const target = chatTargetOf(threads.data.on, product.product)
  const texts = switchActs(product.product, stopped)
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
      pinned: product.pinned,
      repos,
      installed: installed(),
    }),
  }
}

function useDocumentActs(id: string | null): ThingActs {
  const detail = useArtifact(id ?? '', undefined, id !== null)
  if (id === null) return READING
  if (!detail.data) return detail.isError ? FAILED : READING
  const { artifact, revision } = detail.data
  return {
    name: artifact.title,
    failed: false,
    acts: documentActs({
      id,
      title: artifact.title,
      revision,
      installed: installed(),
    }),
  }
}

/** The acts of one thing, from the reads its page uses; only its own kind is read. */
export function useThingActs(ref: ThingRef | null): ThingActs {
  const change = useChangeActs(ref?.kind === 'change' ? ref.number : null)
  const chat = useChatActs(ref?.kind === 'chat' ? ref.thread : null)
  const product = useProductActs(ref?.kind === 'product' ? ref.slug : null)
  const document = useDocumentActs(ref?.kind === 'document' ? ref.id : null)
  if (ref === null) return READING
  return { change, chat, product, document }[ref.kind]
}
