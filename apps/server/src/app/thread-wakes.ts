import { hostTimeZone } from '../domains/capacity/away.ts'
import { type Order, ORDERS_SINCE, orderNews } from '../domains/threads/orders.ts'
import {
  type PlanLook,
  type PlanStill,
  planNewsId,
  planNewsText,
  planStillId,
  planStillText,
} from '../domains/threads/news.ts'
import {
  ANSWER_NEWS_MS,
  answeredId,
  answeredText,
  askedId,
  askedText,
  byHim,
  type ChatQuestion,
  QUESTIONS_SINCE,
} from '../domains/threads/questions.ts'
import { endId, endText, lookId, lookText, rhythmStep } from '../domains/threads/rhythm.ts'
import {
  isTalk,
  type PlanHolding,
  type StoredRhythm,
  type Thread,
  type ThreadStore,
} from '../domains/threads/thread.ts'
import type { Clock } from '../kernel/clock.ts'
import { endingStep } from './thread-ending.ts'
import { addCard } from './thread-cards.ts'
import type { Key } from '../kernel/keys.ts'
import { ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { ThreadUow } from './thread-hooks.ts'

/**
 * What wakes the agent of a chat on its own (`docs/architecture.md` "Chats"): a plan it holds ends or stops or a step of it stands still, what it
 * filed on a message of his ends or waits for him, the clock it set, and nothing being open any more, which asks it to close the chat (`thread-ending.ts`). Each is a message of the author `factory` in the chat, so the runner serves it as any other. What was seen or
 * looked at is stored with the message, so a pass that runs twice, or again after a restart, stores one.
 */

/** How often the plans are read: the read is the roadmap's, too dear for every beat. */
const PLANS_EVERY_MS = 60_000
/** How often what the chats ordered is read: its news is due within two minutes of the last close. */
const ORDERS_EVERY_MS = 10_000
/** How long a chat hears of no further step that stands still. */
const STILL_QUIET_MS = 3 * 3_600_000

export interface ThreadWakesDeps {
  clock: Clock
  uow: ThreadUow
  /** every chat that is on (`Threads['list']`) */
  chats(): Promise<Result<Thread[], { kind: string; detail?: string }>>
  /** where the plans stand (`read/plan-news.ts`) */
  news(refs: readonly string[]): Promise<PlanLook[]>
  /** what the agents under these chats asked since then (`read/questions.ts`) */
  questions(threads: readonly number[], since: Date): Promise<ChatQuestion[]>
}

/** What a tick stored: the chats that got a message. */
export type Woken = number[]

export function threadWakes(deps: ThreadWakesDeps) {
  let plansAt = 0
  let ordersAt = 0
  let running = false

  /** A message of the factory in a chat, once by its id. */
  const say = (store: ThreadStore, message: { id: Key; thread: number; plan: string | null; text: string; at: Date }) =>
    store.add({ ...message, author: 'factory', kind: 'message', to: null })

  async function clockOf(chat: Thread, known: StoredRhythm): Promise<Result<boolean>> {
    return deps.uow.run(async ({ threads }) => {
      await threads.lock(chat.thread)
      const rhythm = await threads.rhythm(chat.thread)
      if (!rhythm || rhythm.madeAt.getTime() !== known.madeAt.getTime()) return ok(false)
      const now = deps.clock.now()
      const step = rhythmStep(rhythm, { now, zone: hostTimeZone(), waiting: rhythm.waiting })
      if (step.kind === 'none') return ok(false)
      if (step.kind === 'skip') {
        await threads.looked(chat.thread, { slot: step.slot, n: null })
        return ok(false)
      }
      if (step.kind === 'end') {
        await say(threads, { id: endId(rhythm), thread: chat.thread, plan: null, text: endText(rhythm), at: now })
        await threads.dropRhythm(chat.thread)
        return ok(true)
      }
      const id = lookId(chat.thread, step.slot)
      const added = await say(threads, { id, thread: chat.thread, plan: null, text: lookText(rhythm), at: now })
      await threads.looked(chat.thread, { slot: step.slot, n: added?.n ?? null })
      return ok(added !== null)
    })
  }

  /** What the news of one plan a chat holds comes to; true when a message was stored. */
  async function planOf(chat: Thread, holding: PlanHolding, look: PlanLook): Promise<Result<boolean>> {
    if (holding.seen === look.state) return ok(false)
    return deps.uow.run(async ({ threads }) => {
      await threads.lock(chat.thread)
      const held = (await threads.holdings(chat.thread)).find((one) => one.id === holding.id)
      if (!held || held.seen === look.state) return ok(false)
      await threads.sawPlan(held.id, look.state)
      // what was already so when the news began is seen, not told
      if (held.seen === 'adopt' || look.state === 'other') return ok(false)
      // nor is a chat nobody has written in: its first message starts its agent, never a plan
      if (!(await threads.spoken(chat.thread))) return ok(false)
      // an ended chat is opened again by a plan that stops, never by one that is over
      if (chat.endedAt !== null && look.state === 'over') return ok(false)
      const at = deps.clock.now()
      const added = await say(threads, {
        id: planNewsId(look, at),
        thread: chat.thread,
        plan: look.ref,
        text: planNewsText(look),
        at,
      })
      if (added && chat.endedAt !== null) await threads.reopen(chat.thread, at)
      return ok(added !== null)
    })
  }

  /**
   * A step of a held plan that stands still is told once, by night too: it wakes the agent, not him. A chat hears of one
   * at a time: none while an earlier one is unanswered or three hours old at most.
   */
  async function stillOf(chat: Thread, look: PlanLook, still: PlanStill): Promise<Result<boolean>> {
    if (chat.endedAt !== null || chat.standing) return ok(false)
    return deps.uow.run(async ({ threads }) => {
      await threads.lock(chat.thread)
      if ((await threads.thread(chat.thread))?.endedAt !== null) return ok(false)
      if (!(await threads.spoken(chat.thread))) return ok(false)
      const at = deps.clock.now()
      if (await threads.heardStill(chat.thread, new Date(at.getTime() - STILL_QUIET_MS))) return ok(false)
      const added = await say(threads, {
        id: planStillId(look, still),
        thread: chat.thread,
        plan: look.ref,
        text: planStillText(look, still),
        at,
      })
      return ok(added !== null)
    })
  }

  /**
   * What the news of one set comes to; true when a message was stored. An ended chat is not opened again, and one
   * opened again is not told what ended before that. A talk gets no news.
   */
  async function orderOf(chat: Thread, order: Order): Promise<Result<boolean>> {
    if (chat.endedAt !== null || isTalk(chat)) return ok(false)
    return deps.uow.run(async ({ threads }) => {
      await threads.lock(chat.thread)
      if ((await threads.thread(chat.thread))?.endedAt !== null) return ok(false)
      const { reopenedAt } = await threads.ending(chat.thread)
      const since = reopenedAt && reopenedAt > ORDERS_SINCE ? reopenedAt : ORDERS_SINCE
      let stored = false
      for (const first of orderNews(order, since)) {
        // a set that is over is stored once, with what its ships say at that pass; a stored one reads no ship again
        const ships =
          first.id.includes(':over:') && (await threads.byId(first.id)) === null
            ? await threads.shipsOfIssues(order.issues.map((one) => one.issue))
            : null
        const news =
          ships === null ? first : (orderNews(order, since, ships).find((one) => one.id === first.id) ?? first)
        const added = await say(threads, {
          ...news,
          thread: chat.thread,
          plan: null,
          at: deps.clock.now(),
        })
        stored ||= added !== null
      }
      return ok(stored)
    })
  }

  /** What the news of one question comes to; true when a message was stored. An ended chat hears none. */
  async function questionOf(chat: Thread, one: ChatQuestion): Promise<Result<boolean>> {
    return deps.uow.run(async ({ threads }) => {
      await threads.lock(chat.thread)
      if ((await threads.thread(chat.thread))?.endedAt !== null) return ok(false)
      // nor is a chat nobody has written in: its first message starts its agent
      if (!(await threads.spoken(chat.thread))) return ok(false)
      const { reopenedAt } = await threads.ending(chat.thread)
      // one still open is told however old; a reopened chat hears nothing that was settled before that
      if (reopenedAt && one.answeredAt && one.answeredAt < reopenedAt) return ok(false)
      const { id } = one.question
      const at = deps.clock.now()
      const message = { thread: chat.thread, plan: one.question.plan, at }
      if (one.answer === null) {
        const added = await say(threads, { ...message, id: askedId(chat.thread, id), text: askedText(one.question) })
        return ok(added !== null)
      }
      // a chat that came to hold the work later is told none of the old answers
      const fresh = byHim(one.settledBy) && at.getTime() - (one.answeredAt?.getTime() ?? 0) < ANSWER_NEWS_MS
      if (!fresh && !(await threads.byId(askedId(chat.thread, id)))) return ok(false)
      const added = await say(threads, { ...message, id: answeredId(chat.thread, id), text: answeredText(one) })
      return ok(added !== null)
    })
  }

  /**
   * A ship of the chat's own plan that has a picture makes its card, once. The chat's agent is told nothing: the card is
   * for him, so it wakes nobody.
   */
  async function shipsOf(chat: Thread, holding: PlanHolding): Promise<Result<null>> {
    return deps.uow.run(async ({ threads }) => {
      const shipped = await threads.shippedWithPicture(holding.ref, holding.since)
      if (shipped.length === 0 || !(await threads.spoken(chat.thread))) return ok(null)
      await threads.lock(chat.thread)
      for (const issue of shipped) await addCard(threads, chat.thread, issue, deps.clock.now())
      return ok(null)
    })
  }

  async function wake(): Promise<Result<Woken, PortError>> {
    const chats = await deps.chats()
    if (!chats.ok)
      return { ok: false, error: portError('unreadable', chats.error.detail ?? `no chats: ${chats.error.kind}`) }
    const byNumber = new Map(chats.value.map((chat) => [chat.thread, chat]))
    if (byNumber.size === 0) return ok([])
    const read = await deps.uow.run(async ({ threads }) =>
      ok({ rhythms: await threads.rhythms(), holdings: await threads.holdings() }),
    )
    if (!read.ok) return read
    const woken: Woken = []
    for (const rhythm of read.value.rhythms) {
      const chat = byNumber.get(rhythm.thread)
      // an ended chat is opened by its owner or a stopped plan, never by its clock
      if (chat?.endedAt !== null) continue
      const stored = await clockOf(chat, rhythm)
      if (!stored.ok) return stored
      if (stored.value) woken.push(chat.thread)
    }
    const at = deps.clock.now().getTime()
    // before the ending below: a set that just ended is told before its chat may be asked to close
    if (at - ordersAt >= ORDERS_EVERY_MS || at - plansAt >= PLANS_EVERY_MS) {
      ordersAt = at
      const orders = await deps.uow.run(async ({ threads }) => ok(await threads.orders()))
      if (!orders.ok) return orders
      for (const order of orders.value) {
        const chat = byNumber.get(order.thread)
        if (!chat) continue
        const stored = await orderOf(chat, order)
        if (!stored.ok) return stored
        if (stored.value) woken.push(chat.thread)
      }
      const open = [...byNumber.values()].filter((chat) => chat.endedAt === null && !isTalk(chat))
      const asked = await deps.questions(
        open.map((chat) => chat.thread),
        QUESTIONS_SINCE,
      )
      for (const one of asked) {
        const chat = byNumber.get(one.thread)
        if (!chat) continue
        const stored = await questionOf(chat, one)
        if (!stored.ok) return stored
        if (stored.value) woken.push(chat.thread)
      }
    }
    const holdings = read.value.holdings.filter((holding) => byNumber.has(holding.thread))
    if (at - plansAt < PLANS_EVERY_MS) return ok(woken)
    plansAt = at
    const found = holdings.length > 0 ? await deps.news(holdings.map((holding) => holding.ref)) : []
    const looks = new Map(found.map((look) => [look.ref, look]))
    for (const holding of holdings) {
      const chat = byNumber.get(holding.thread)
      const look = looks.get(holding.ref)
      if (!chat || !look) continue
      const stored = await planOf(chat, holding, look)
      if (!stored.ok) return stored
      if (stored.value) woken.push(chat.thread)
      if (!look.still) continue
      const still = await stillOf(chat, look, look.still)
      if (!still.ok) return still
      if (still.value) woken.push(chat.thread)
    }
    for (const holding of holdings) {
      const chat = byNumber.get(holding.thread)
      if (chat?.endedAt !== null) continue
      const stored = await shipsOf(chat, holding)
      if (!stored.ok) return stored
    }
    for (const chat of byNumber.values()) {
      if (chat.endedAt !== null) continue
      const stored = await deps.uow.run(async ({ threads }) =>
        ok(await endingStep(threads, chat.thread, looks, deps.clock.now())),
      )
      if (!stored.ok) return stored
      if (stored.value) woken.push(chat.thread)
    }
    return ok(woken)
  }

  return {
    /** One at a time: a pass that comes while one runs does nothing. */
    async tick(): Promise<Result<Woken, PortError>> {
      if (running) return ok([])
      running = true
      try {
        return await wake()
      } catch (error) {
        return { ok: false, error: portError('unreadable', error instanceof Error ? error.message : String(error)) }
      } finally {
        running = false
      }
    },
  }
}
