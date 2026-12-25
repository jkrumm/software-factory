import { THREAD_PAGE, THREAD_TAKE_MAX, type ThreadAuthor } from '@software-factory/contract'
import type { PlanningStore } from '../domains/planning/ports.ts'
import {
  answerId,
  OWN_IDS,
  productSlug,
  sayId,
  takeCount,
  textRefusal,
  type Thread,
  touched,
  type ThreadMessage,
  type ThreadStore,
} from '../domains/threads/thread.ts'
import type { Clock } from '../kernel/clock.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { productsOf } from '../read/products.ts'
import { isWorkRepo, openProjectsOf } from '../read/work.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface ThreadsDeps {
  uow: UnitOfWork<{ threads: ThreadStore; planning: Pick<PlanningStore, 'projects'> }>
  clock: Clock
  /** the slugs of the products whose chats are on (`FACTORY_THREADS`) */
  listed: readonly string[]
  /** the products file as parsed JSON (`config/products.json` with the host's overlay) */
  productsFile: () => Promise<unknown>
  /** one error line for a listed product that is off */
  log: (message: string) => void
}

export type ThreadError =
  /** no such chat, or one that is off. One answer for both, so it tells nothing of a work repo */
  | { kind: 'no_thread'; thread: number }
  /** not listed, or off: a work repo or no project at all. One answer for all, for the same reason; null: none is listed */
  | { kind: 'no_product'; product: string | null }
  | { kind: 'text'; detail: string }
  /** the sender's id is another chat's message */
  | { kind: 'taken'; id: string }
  | { kind: 'unknown_message'; n: number }

type Stores = Parameters<Parameters<ThreadsDeps['uow']['run']>[0]>[0]

/** The product that keeps a chat off, null when the chat is on: its home is listed and every product it touches is open. */
type OffOf = (chat: Pick<Thread, 'product' | 'products'>) => { product: string } | null

/** A chat with a page of its messages, oldest first. */
export interface ThreadPage {
  thread: Thread
  messages: ThreadMessage[]
  more: boolean
}

/** Stores the agent's answer to a message and closes it. A message has one: false when it has one already. */
export async function storeAnswer(
  store: ThreadStore,
  asked: Pick<ThreadMessage, 'n' | 'thread' | 'plan'>,
  said: { text: string; at: Date; sourceSha?: string },
): Promise<boolean> {
  const added = await store.add({
    ...said,
    id: answerId(asked.n),
    thread: asked.thread,
    plan: asked.plan,
    author: 'thread',
    kind: 'answer',
    to: asked.n,
  })
  if (added) await store.answered(asked.n, said.at)
  return added !== null
}

const idRefusal = (id: string): string | null =>
  id.startsWith(OWN_IDS) ? `an id that starts with ${OWN_IDS} is the server's own` : null

async function pageOf(
  store: ThreadStore,
  thread: Thread,
  { before, limit = THREAD_PAGE }: { before?: number; limit?: number } = {},
): Promise<ThreadPage> {
  const rows = await store.page(thread.thread, { ...(before === undefined ? {} : { before }), limit: limit + 1 })
  return { thread, messages: rows.slice(-limit), more: rows.length > limit }
}

/** The chats: what is stored and read, and which of them are on. */
export function threads({ uow, clock, listed, productsFile, log }: ThreadsDeps) {
  /** the listed products already told off, so a reason is logged once and not once a poll */
  const told = new Set<string>()

  /** says for a product's slug why no chat may touch it now; null when one may */
  const offWhyOf = async (planning: Stores['planning'], file: unknown): Promise<(slug: string) => string | null> => {
    const stored = await planning.projects()
    const open = openProjectsOf(stored)
    const projects = stored.map((p) => ({ name: p.name, repo: p.repo, work: isWorkRepo(p.name, open) }))
    const products = productsOf(file, { order: [], of: () => 'Other' }, projects)
    const reposBySlug = new Map<string, Set<string>>()
    for (const { name } of projects) {
      const product = products.productOf(name)
      const slug = productSlug(product)
      reposBySlug.set(slug, new Set([...(reposBySlug.get(slug) ?? []), ...products.reposOf(product)]))
    }
    return (slug) => {
      const repos = reposBySlug.get(slug)
      if (!repos) return 'no project has it'
      return [...repos].some((repo) => products.isWork(repo)) ? 'it has a work repo' : null
    }
  }

  /** Runs with the products as they are now: `offOf` names the first thing that keeps a chat off, null when it is on. */
  const run = async <T>(
    work: (store: ThreadStore, offOf: OffOf) => Promise<Result<T, ThreadError>>,
  ): Promise<Result<T, ThreadError | PortError>> => {
    const file = await productsFile()
    return uow.run<T, ThreadError>(async ({ planning, threads: store }) => {
      const offWhy = await offWhyOf(planning, file)
      for (const product of listed) {
        const why = offWhy(product)
        if (why === null) told.delete(product)
        else if (!told.has(product)) {
          log(`the chats of ${product} (FACTORY_THREADS) are off: ${why}`)
          told.add(product)
        }
      }
      return work(store, ({ product, products }) => {
        if (product !== null && !listed.includes(product)) return { product }
        const off = products.find((slug) => offWhy(slug) !== null)
        return off === undefined ? null : { product: off }
      })
    })
  }

  /** Runs on one chat that is on. */
  const inThread = async <T>(
    number: number,
    work: (store: ThreadStore, thread: Thread) => Promise<Result<T, ThreadError>>,
  ): Promise<Result<T, ThreadError | PortError>> => {
    if (listed.length === 0) return err({ kind: 'no_thread', thread: number })
    return run<T>(async (store, offOf) => {
      const thread = await store.thread(number)
      return thread === null || offOf(thread) ? err({ kind: 'no_thread', thread: number }) : work(store, thread)
    })
  }

  /** Runs on one chat that is on and has not ended: what its agent may write. */
  const inOpenThread = <T>(number: number, work: (store: ThreadStore) => Promise<Result<T, ThreadError>>) =>
    inThread<T>(number, async (store, thread) =>
      thread.endedAt === null ? work(store) : err({ kind: 'no_thread', thread: number }),
    )

  return {
    /** logs what is off now, so a wrong setting shows at the start and not at the first message */
    async check(): Promise<void> {
      if (listed.length > 0) await run(async () => ok(null))
    },

    /** begins a chat with its first message; the same id again answers the same chat */
    create: async (input: {
      id: string
      text: string
      product: string | null
      products: readonly string[]
      author: ThreadAuthor
    }): Promise<Result<ThreadPage, ThreadError | PortError>> => {
      if (listed.length === 0) return err({ kind: 'no_product', product: input.product })
      return run<ThreadPage>(async (store, offOf) => {
        const refusal = idRefusal(input.id) ?? textRefusal(input.text)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        const products = touched(input.product, input.products)
        const off = offOf({ product: input.product, products })
        if (off) return err({ kind: 'no_product', product: off.product })
        const at = clock.now()
        const number = await store.open({ madeId: input.id, product: input.product, products, at })
        if (number === null) {
          const made = await store.madeBy(input.id)
          return made === null || offOf(made) ? err({ kind: 'taken', id: input.id }) : ok(await pageOf(store, made))
        }
        const first = await store.add({
          id: input.id,
          thread: number,
          plan: null,
          author: input.author,
          kind: 'message',
          to: null,
          text: input.text,
          at,
        })
        // read after the message: the title is its start
        const thread = first && (await store.thread(number))
        return thread ? ok(await pageOf(store, thread)) : err({ kind: 'taken', id: input.id })
      })
    },

    /** every chat that is on, the open ones first */
    list: async (): Promise<Result<Thread[], ThreadError | PortError>> => {
      if (listed.length === 0) return ok([])
      return run<Thread[]>(async (store, offOf) => ok((await store.threads()).filter((thread) => !offOf(thread))))
    },

    /** stores a message; the same id again answers the stored one */
    send: (number: number, input: { id: string; text: string; plan?: string; author: ThreadAuthor }) =>
      inThread<ThreadMessage>(number, async (store) => {
        const refusal = idRefusal(input.id) ?? textRefusal(input.text)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        await store.lock(number)
        const added = await store.add({
          id: input.id,
          thread: number,
          plan: input.plan ?? null,
          author: input.author,
          kind: 'message',
          to: null,
          text: input.text,
          at: clock.now(),
        })
        const message = added ?? (await store.byId(input.id))
        return message?.thread === number ? ok(message) : err({ kind: 'taken', id: input.id })
      }),

    /** the agent's answer to a message. A message has one: a second stores nothing and says so (`stored`) */
    answer: (number: number, input: { to: number; text: string }) =>
      inThread<{ stored: boolean }>(number, async (store) => {
        const refusal = textRefusal(input.text)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        await store.lock(number)
        const asked = await store.get(input.to)
        if (asked?.thread !== number) return err({ kind: 'unknown_message', n: input.to })
        return ok({ stored: await storeAnswer(store, asked, { text: input.text, at: clock.now() }) })
      }),

    /** the agent's receipt: the unanswered messages that fit one take, each marked as taken; `again` was before */
    take: (number: number) =>
      inOpenThread<{ messages: (ThreadMessage & { again: boolean })[]; left: number[] }>(number, async (store) => {
        await store.lock(number)
        const open = await store.unanswered(number)
        const handed = open.slice(0, takeCount(open, THREAD_TAKE_MAX))
        const at = clock.now()
        await store.taken(
          handed.map((m) => m.n),
          at,
        )
        return ok({
          messages: handed.map((m) => ({ ...m, takenAt: m.takenAt ?? at, again: m.takenAt !== null })),
          left: open.slice(handed.length).map((m) => m.n),
        })
      }),

    /**
     * What the agent says on its own. A question about a message closes it; news does not. The same say again answers
     * the stored one (`stored` false).
     */
    say: (number: number, input: { kind: 'question' | 'news'; text: string; to?: number }) =>
      inOpenThread<{ message: ThreadMessage; stored: boolean }>(number, async (store) => {
        const refusal = textRefusal(input.text)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        await store.lock(number)
        const to = input.to ?? null
        const asked = to === null ? null : await store.get(to)
        if (to !== null && asked?.thread !== number) return err({ kind: 'unknown_message', n: to })
        if (input.kind === 'question' && asked && asked.kind !== 'message' && asked.kind !== 'marks')
          return err({
            kind: 'text',
            detail: `message ${asked.n} is not one to you: a question closes a message to you`,
          })
        const id = sayId({ thread: number, kind: input.kind, to, text: input.text })
        const at = clock.now()
        const added = await store.add({
          id,
          thread: number,
          plan: asked?.plan ?? null,
          author: 'thread',
          kind: input.kind,
          to,
          text: input.text,
          at,
        })
        if (added && input.kind === 'question' && to !== null) await store.answered(to, at)
        const message = added ?? (await store.byId(id))
        return message ? ok({ message, stored: added !== null }) : err({ kind: 'taken', id })
      }),

    read: (number: number, input: { before?: number; limit?: number }) =>
      inThread<ThreadPage>(number, async (store, thread) => ok(await pageOf(store, thread, input))),
  }
}

export type Threads = ReturnType<typeof threads>
