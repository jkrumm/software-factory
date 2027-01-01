import type { ThreadListItemView } from '@software-factory/contract'
import { useQuery } from '@tanstack/react-query'
import { useNow } from 'basalt-ui'
import { type Act, changeActs, chatActs, documentActs, matterActs, planActs, productActs, talkActs } from '@/lib/acts'
import { isTalk } from '@/lib/chats-page'
import { JUST_TALK } from '@/lib/for-picker'
import { laterTimes } from '@/lib/yours'
import { useYours } from '@/queries/yours'
import { planPage } from '@/lib/plan-page'
import { chatTargetOf, productAt, stoppedOf, switchActs } from '@/lib/product'
import { usePlanAt } from '@/queries/plan-page'
import type { ThingRef } from '@/lib/thing'
import { useArtifact, useIssue } from '@/queries/detail'
import { queueQuery } from '@/queries/now'
import { useProductHeads } from '@/queries/products'
import { useProjectIndex } from '@/queries/projects'
import { agentOver } from '@/lib/agent'
import { askedOf } from '@/lib/issue-page'
import { productOfDocument } from '@/lib/artifacts'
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
  /** a change's card asks him something, with its own button */
  asked?: boolean
}

const READING: ThingActs = { name: null, acts: null, failed: false }
const FAILED: ThingActs = { name: null, acts: null, failed: true }

/** A grey reason stands alone on its line, so it opens with a capital. */
const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)

/** The talk a change no chat ordered stands beside: the once only one while it is open, else the newest open one. */
const besideTalk = (threads: readonly ThreadListItemView[]) => {
  const open = threads.filter((chat) => isTalk(chat) && chat.endedAt === null)
  return open.find((chat) => chat.standing) ?? open.toSorted((a, b) => b.since.localeCompare(a.since))[0]
}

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
    asked: askedOf(issue) !== null,
    acts: changeActs({
      issue: issue.ref,
      number: issue.id,
      title: issue.title,
      repo: issue.repoName,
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
        (threads ? (besideTalk(threads)?.thread ?? null) : chats.isError ? 'failed' : 'unread'),
      installed: installed(),
    }),
  }
}

/** `talk`: the page of "Just talk", which is no one chat. */
function useChatActs(thread: number | 'talk' | null): ThingActs {
  const open = useThreads()
  const found = open.data?.threads.find((one) => one.thread === thread)
  // an ended chat is in no list but the ended one
  const ended = useEndedThreads(typeof thread === 'number' && open.data !== undefined && found === undefined)
  if (thread === null) return READING
  if (thread === 'talk') return { name: JUST_TALK, failed: false, acts: talkActs(installed()) }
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
  const target = chatTargetOf(threads.data.on, product.key)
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
      product: productOfDocument(artifact),
      installed: installed(),
    }),
  }
}

function usePlanActs(ref: string | null): ThingActs {
  const [name = '', folder = ''] = ref?.split('/') ?? []
  const heads = useProductHeads(ref !== null)
  const product = heads.data
    ? productAt(
        heads.data.products.map((one) => ({ ...one, product: one.name })),
        name,
      )
    : undefined
  const { ids, reads, found, settled } = usePlanAt(name, folder, product, ref !== null && heads.data !== undefined)
  if (ref === null) return READING
  if (heads.isError && !heads.data) return FAILED
  if (ids.length === 0 || !settled) return reads.some((read) => read.isError && !read.data) ? FAILED : READING
  const id = found?.plan ?? ids[0] ?? ref
  const entry = found?.entry ?? undefined
  const { to, params } = planPage(id)
  return {
    name: found?.name ?? folder,
    failed: false,
    acts: planActs({
      plan: id,
      name: found?.name ?? folder,
      product: product?.key ?? name,
      path: to.replace('$name', params.name).replace('$plan', params.plan),
      // a plan with every step shipped has nothing to stop
      hold: entry === undefined ? null : entry.paused ? 'go-on' : entry.built < entry.buildTotal ? 'stop' : null,
      installed: installed(),
    }),
  }
}

function useMatterActs(id: string | null): ThingActs {
  const yours = useYours()
  const now = useNow(60_000)
  if (id === null) return READING
  const matter = yours.data?.matters.find((one) => one.ids.includes(id))
  if (!matter) return yours.isError || yours.data ? FAILED : READING
  const laterAble = matter.kind !== 'held_signal' && matter.kind !== 'chat'
  const times = laterAble ? laterTimes(new Date(now)) : []
  const byLabel = new Map(times.map((one) => [one.label, one.until] as const))
  const until = (label: 'Tomorrow' | 'Monday') => ({ until: (byLabel.get(label) as Date).toISOString() })
  return {
    name: matter.act,
    failed: false,
    acts: matterActs({
      id: matter.id,
      title: matter.act,
      product: matter.product,
      later: laterAble
        ? [
            { id: 'later-tomorrow', label: 'Not now: tomorrow', body: until('Tomorrow') },
            { id: 'later-monday', label: 'Not now: Monday', body: until('Monday') },
            { id: 'later-macbook', label: 'At the MacBook', body: { sign: 'macbook' } },
          ]
        : [],
      installed: installed(),
    }),
  }
}

/** The acts of one thing, from the reads its page uses; only its own kind is read. */
export function useThingActs(ref: ThingRef | null): ThingActs {
  const change = useChangeActs(ref?.kind === 'change' ? ref.number : null)
  const chat = useChatActs(ref?.kind === 'chat' ? ref.thread : ref?.kind === 'talk' ? 'talk' : null)
  const product = useProductActs(ref?.kind === 'product' ? ref.slug : null)
  const document = useDocumentActs(ref?.kind === 'document' ? ref.id : null)
  const plan = usePlanActs(ref?.kind === 'plan' ? ref.plan : null)
  const matter = useMatterActs(ref?.kind === 'matter' ? ref.id : null)
  if (ref === null) return READING
  return { change, chat, talk: chat, product, document, plan, matter }[ref.kind]
}
