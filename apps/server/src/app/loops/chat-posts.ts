import { isQuiet } from '../../domains/checkpoints/page.ts'
import {
  beforeSending,
  isRead,
  leadsTo,
  OUTBOX_SETTLE_MS,
  OUTBOX_SINCE,
  outboxKey,
  type OutboxMessage,
  type OutboxOutcome,
  type OutboxRow,
  type OutboxStore,
  type PostPort,
  postOf,
  relayOf,
} from '../../domains/threads/outbox.ts'
import type { Clock } from '../../kernel/clock.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, type LoopSpec, type LoopWiring, passLoop } from './runner.ts'

/**
 * A chat's answers go back to the conversation in Iris he spoke in (`domains/threads/outbox.ts` holds what does). A post is
 * stored before it is sent and sent under its key until Iris has it, so a restart or an outage neither loses nor doubles
 * one. It writes nothing to the chat. No model. Nothing runs while Iris is not set.
 */
export const CHAT_POSTS_LOOP = declareLoop({ name: 'chat-posts', fixedMs: 10_000 })

export interface ChatPostsDeps {
  uow: UnitOfWork<{ outbox: OutboxStore }>
  clock: Clock
  /** null while Iris is not set */
  iris: PostPort | null
  consoleUrl: string
}

interface ChatPostsPass {
  stored: number
  sent: number
  problems: string[]
}

/** Iris did not answer: what is left waits for the next pass. */
const isAway = (error: PortError): boolean => error.kind === 'gone' || error.kind === 'timeout'
const problemOf = (what: string, error: PortError): string => `${what}: ${error.kind}: ${error.detail}`

/** The messages given and all they lead to, by number. */
async function withAllTheyLeadTo(outbox: OutboxStore, messages: readonly OutboxMessage[], more: readonly number[]) {
  const found = new Map(messages.map((message) => [message.n, message]))
  let missing = [...more, ...messages.flatMap(leadsTo)].filter((n) => !found.has(n))
  while (missing.length > 0) {
    const read = await outbox.messages([...new Set(missing)])
    for (const message of read) found.set(message.n, message)
    missing = read.flatMap(leadsTo).filter((n) => !found.has(n))
  }
  return found
}

/** Decides on each message nothing is stored about, asking Iris once about a memo it was not asked about yet. */
async function store(deps: ChatPostsDeps, iris: PostPort, pass: ChatPostsPass): Promise<Result<void>> {
  const { uow, clock, consoleUrl } = deps
  const now = clock.now()
  const read = await uow.run(async ({ outbox }) => {
    const items = await outbox.undecided({
      since: OUTBOX_SINCE,
      until: new Date(now.getTime() - OUTBOX_SETTLE_MS),
    })
    const found = await withAllTheyLeadTo(
      outbox,
      items.map((item) => item.message),
      items.flatMap((item) => item.lastHis ?? []),
    )
    const looks = items.map((item) => ({ item, relay: relayOf(item, found) }))
    const memos = await outbox.memos([...new Set(looks.flatMap(({ relay }) => relay?.memo ?? []))])
    return ok({ looks, memos })
  })
  if (!read.ok) return read
  const { looks, memos } = read.value
  const asked: { id: string; known: boolean }[] = []
  const rows: OutboxRow[] = []
  const quiet = isQuiet(now)
  let away = false
  for (const { item, relay } of looks) {
    const { message, stuck, readN } = item
    const nothing = (outcome: OutboxOutcome) =>
      rows.push({
        key: outboxKey(message.n, stuck),
        n: message.n,
        stuck,
        byDay: false,
        body: null,
        dueAt: now,
        outcome,
      })
    if (relay === null) {
      nothing('none')
      continue
    }
    if (isRead({ stuck, n: message.n, readN })) {
      nothing('read')
      continue
    }
    if (!memos.has(relay.memo) && !away) {
      const memo = await iris.memo(relay.memo)
      if (memo.ok || memo.error.kind === 'refused') {
        const known = memo.ok && memo.value !== null
        memos.set(relay.memo, known)
        asked.push({ id: relay.memo, known })
      } else {
        away = isAway(memo.error)
        pass.problems.push(problemOf(`message ${message.n} waits, its memo could not be read`, memo.error))
      }
    }
    const known = memos.get(relay.memo)
    if (known === false) nothing('none')
    if (known) rows.push(postOf(item, relay, { consoleUrl, now, quiet }))
  }
  if (asked.length === 0 && rows.length === 0) return ok(undefined)
  pass.stored = rows.filter((row) => row.outcome === null).length
  return uow.run(async ({ outbox }) => {
    for (const memo of asked) await outbox.keepMemo({ ...memo, at: now })
    await outbox.put(rows, now)
    return ok(undefined)
  })
}

/** Sends each post that is due, the oldest message first. */
async function send({ uow, clock }: ChatPostsDeps, iris: PostPort, pass: ChatPostsPass): Promise<Result<void>> {
  const due = await uow.run(async ({ outbox }) => ok(await outbox.due(clock.now())))
  if (!due.ok) return due
  for (const post of due.value) {
    const settle = (outcome: OutboxOutcome, conversationId: string | null = null) =>
      uow.run(async ({ outbox }) => ok(await outbox.settle(post.key, { outcome, conversationId, at: clock.now() })))
    const next = beforeSending(post, isQuiet(clock.now()))
    if (next === 'wait') continue
    if (next !== 'send') {
      const ended = await settle(next)
      if (!ended.ok) return ended
      continue
    }
    const sent = await iris.post(post.body)
    if (!sent.ok) {
      pass.problems.push(problemOf(`the post ${post.key} was not taken`, sent.error))
      if (isAway(sent.error)) break
      if (sent.error.kind !== 'refused') continue
    }
    const ended = sent.ok ? await settle('sent', sent.value.conversationId) : await settle('refused')
    if (!ended.ok) return ended
    if (sent.ok) pass.sent += 1
  }
  return ok(undefined)
}

export async function chatPostsPass(deps: ChatPostsDeps): Promise<Result<ChatPostsPass>> {
  const pass: ChatPostsPass = { stored: 0, sent: 0, problems: [] }
  if (!deps.iris) return ok(pass)
  const stored = await store(deps, deps.iris, pass)
  if (!stored.ok) return stored
  const sent = await send(deps, deps.iris, pass)
  return sent.ok ? ok(pass) : sent
}

export const chatPostsLoop = (wiring: LoopWiring, deps: ChatPostsDeps): LoopSpec =>
  passLoop(wiring, {
    loop: CHAT_POSTS_LOOP,
    pass: () => chatPostsPass(deps),
    active: (pass) => pass.stored > 0 || pass.sent > 0,
    problems: (pass) => pass.problems,
    summary: (pass) => (deps.iris ? `${pass.stored} stored, ${pass.sent} sent` : 'iris is off'),
  })
