import { THREAD_PAGE, type ThreadAuthor } from '@software-factory/contract'
import type { PlanningStore } from '../domains/planning/ports.ts'
import {
  answerId,
  OWN_IDS,
  productSlug,
  textRefusal,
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
  /** the slugs of the products that have a conversation (`FACTORY_THREADS`) */
  listed: readonly string[]
  /** the products file as parsed JSON (`config/products.json` with the host's overlay) */
  productsFile: () => Promise<unknown>
  /** one error line for a listed product that is off */
  log: (message: string) => void
}

export type ThreadError =
  /** not listed, or off: a work repo or no project at all. One answer for all, so it tells nothing of a work repo */
  | { kind: 'no_thread'; product: string }
  | { kind: 'text'; detail: string }
  /** the sender's id is another product's message */
  | { kind: 'taken'; id: string }
  | { kind: 'unknown_message'; n: number }

type Stores = Parameters<Parameters<ThreadsDeps['uow']['run']>[0]>[0]

/** The conversations of the products: what is stored and read, and which products have one. */
export function threads({ uow, clock, listed, productsFile, log }: ThreadsDeps) {
  /** the products already told off, so a reason is logged once and not once a poll */
  const told = new Set<string>()

  /** why a listed product has no conversation now; null when it has one */
  const offWhy = async (planning: Stores['planning'], file: unknown, slug: string): Promise<string | null> => {
    const stored = await planning.projects()
    const open = openProjectsOf(stored)
    const projects = stored.map((p) => ({ name: p.name, repo: p.repo, work: isWorkRepo(p.name, open) }))
    const products = productsOf(file, { order: [], of: () => 'Other' }, projects)
    const repos = new Set(
      projects
        .map((p) => products.productOf(p.name))
        .filter((product) => productSlug(product) === slug)
        .flatMap((product) => products.reposOf(product)),
    )
    if (repos.size === 0) return 'no project has it'
    return [...repos].some((repo) => products.isWork(repo)) ? 'it has a work repo' : null
  }

  const run = async <T>(
    product: string,
    work: (stores: Stores) => Promise<Result<T, ThreadError>>,
  ): Promise<Result<T, ThreadError | PortError>> => {
    if (!listed.includes(product)) return err({ kind: 'no_thread', product })
    const file = await productsFile()
    return uow.run<T, ThreadError>(async (stores) => {
      const why = await offWhy(stores.planning, file, product)
      if (why === null) {
        told.delete(product)
        return work(stores)
      }
      if (!told.has(product)) log(`the conversation of ${product} (FACTORY_THREADS) is off: ${why}`)
      told.add(product)
      return err({ kind: 'no_thread', product })
    })
  }

  return {
    /** logs what is off now, so a wrong setting shows at the start and not at the first message */
    async check(): Promise<void> {
      for (const product of listed) await run(product, async () => ok(null))
    },

    /** stores a message; the same id again answers the stored one */
    send: (product: string, input: { id: string; text: string; plan?: string; author: ThreadAuthor }) =>
      run<ThreadMessage>(product, async ({ threads: store }) => {
        const refusal = input.id.startsWith(OWN_IDS)
          ? `an id that starts with ${OWN_IDS} is the server's own`
          : textRefusal(input.text)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        await store.lock(product)
        const added = await store.add({
          id: input.id,
          product,
          plan: input.plan ?? null,
          author: input.author,
          kind: 'message',
          to: null,
          text: input.text,
          at: clock.now(),
        })
        const message = added ?? (await store.byId(input.id))
        return message?.product === product ? ok(message) : err({ kind: 'taken', id: input.id })
      }),

    /** the agent's answer to a message. A message has one: a second stores nothing and says so (`stored`) */
    answer: (product: string, input: { to: number; text: string }) =>
      run<{ stored: boolean }>(product, async ({ threads: store }) => {
        const refusal = textRefusal(input.text)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        await store.lock(product)
        const asked = await store.get(input.to)
        if (asked?.product !== product) return err({ kind: 'unknown_message', n: input.to })
        const at = clock.now()
        const added = await store.add({
          id: answerId(asked.n),
          product,
          plan: asked.plan,
          author: 'thread',
          kind: 'answer',
          to: asked.n,
          text: input.text,
          at,
        })
        if (added) await store.answered(asked.n, at)
        return ok({ stored: added !== null })
      }),

    read: (product: string, input: { before?: number; limit?: number }) =>
      run<{ messages: ThreadMessage[]; more: boolean }>(product, async ({ threads: store }) => {
        const limit = input.limit ?? THREAD_PAGE
        const rows = await store.page(product, {
          ...(input.before === undefined ? {} : { before: input.before }),
          limit: limit + 1,
        })
        return ok({ messages: rows.slice(-limit), more: rows.length > limit })
      }),
  }
}

export type Threads = ReturnType<typeof threads>
