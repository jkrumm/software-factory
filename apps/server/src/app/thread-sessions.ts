import type { Effort, Tier } from '@software-factory/contract'
import type { TerminalInfo, Terminals } from '../domains/leads/ports.ts'
import { seatRepos, threadSeat } from '../domains/threads/seat.ts'
import {
  type DueThread,
  pointerLine,
  pointingOf,
  POINTERS_ONLY,
  type ThreadSession,
} from '../domains/threads/thread.ts'
import type { Clock } from '../kernel/clock.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import type { ThreadUow } from './thread-hooks.ts'
import type { ThreadDesk, Threads } from './threads.ts'

/**
 * The runner of the chats (`docs/architecture.md` "Chats"): a stored message starts the chat's agent, and a line that points at
 * the message is typed until it is taken and answered. The server restarts many times a day, so every decision is made from
 * the tables and the terminal: a restart between any two steps finds what is left to do.
 */

/** The role row a chat's agent runs on. */
const THREAD_ROLE = 'thread'
/** How long the core may hold a line for the owner's draft in the tab (its `draft_wait` is 60 s), and its quiet pause. */
const OWNER_DRAFT_HOLD_MS = 75_000
/** A start is not tried again sooner, so a program that dies at once is not started on every pass. */
const START_AGAIN_MS = 30_000

export interface ThreadSessionDeps {
  clock: Clock
  uow: ThreadUow
  /** the chats to look at, those that are off left out */
  desk: Threads['desk']
  terminals: Pick<Terminals, 'findMany' | 'start' | 'type' | 'nameTab' | 'holdsDraft'>
  /** a row of the role table */
  role(name: string): Promise<Result<{ tier: Tier; effort: Effort; program?: string }>>
  /** the main checkout of a repo */
  locate(repo: string): Promise<Result<string>>
  /** the account a new lead would get; null when none is open */
  account(): Promise<Result<string | null>>
  /** the chat's own token (`kernel/thread-token.ts`) */
  token(thread: number): string
  /** makes the folder of the chat's drafts */
  folder(path: string): Promise<Result<void>>
  /** the factory's own repo: the charter's, and the seat of a chat over several products */
  self: string
  dataDir: string
  /** whether the hooks' spool was read since the server started: an answer may lie in it */
  spoolReplayed(): boolean
}

/** What a pass did for one chat. */
export type ThreadStep = { thread: number } & (
  | { did: 'idle' }
  /** a line was typed; `started`: into a session this pass started */
  | { did: 'typed'; ns: number[]; started: boolean }
  /** nothing could be typed yet and nothing is wrong: a draft in the box, a dialog, a start just tried */
  | { did: 'held'; why: string }
  | { did: 'failed'; why: string }
  /** the terminal is gone and no message waits: the session's row was ended */
  | { did: 'ended' }
)

const keyOf = (thread: number): string => `thread-${thread}`
const running = (terminals: readonly TerminalInfo[] | undefined): TerminalInfo | undefined =>
  terminals?.find((terminal) => terminal.live && terminal.agent)

type Step = ThreadStep extends infer S ? (S extends { thread: number } ? Omit<S, 'thread'> : never) : never
type Look = { desk: ThreadDesk; terminals: Map<string, TerminalInfo[]> }

export function threadSessions(deps: ThreadSessionDeps) {
  /** the chats a pass works on now, so none is worked on twice at once. No decision reads it */
  const inFlight = new Set<number>()
  let looking: Promise<unknown> = Promise.resolve()

  /**
   * One look at a time, and it claims the chats it answers. A chat that was in flight when the look began is left out even if
   * it is free by now: what was read of it may be older than what was done.
   */
  function look(): Promise<Result<Look>> {
    const next = looking.then(async (): Promise<Result<Look>> => {
      const busy = new Set(inFlight)
      const desk = await deps.desk()
      if (!desk.ok) return desk
      const chats = desk.value.chats.filter((chat) => !busy.has(chat.thread))
      if (chats.length === 0) return ok({ desk: { ...desk.value, chats }, terminals: new Map() })
      const terminals = await deps.terminals.findMany(chats.map((chat) => keyOf(chat.thread)))
      if (!terminals.ok) return terminals
      for (const chat of chats) inFlight.add(chat.thread)
      return ok({ desk: { ...desk.value, chats }, terminals: terminals.value })
    })
    looking = next.catch(() => undefined)
    return next
  }

  /** Makes the row the start is for: null when one was tried a moment ago. */
  async function claim(thread: number, account: string): Promise<Result<ThreadSession | null>> {
    const at = deps.clock.now()
    return deps.uow.run(async ({ threads }) => {
      await threads.lock(thread)
      const last = await threads.session(thread)
      if (last && at.getTime() - last.startedAt.getTime() < START_AGAIN_MS) return ok(null)
      const fresh = { address: null, startedAt: at, lastHook: null, lastHookAt: null, background: false }
      if (last?.address === null) {
        await threads.seatAgain(last.id, { account, at })
        return ok({ ...fresh, id: last.id })
      }
      if (last) await threads.ended(last.id, { why: 'crash', at })
      return ok({ ...fresh, id: await threads.seat({ thread, key: keyOf(thread), account, at }) })
    })
  }

  type Seated = { session: ThreadSession; terminal: TerminalInfo }

  /** A fresh session of the chat, never a resumed one. The row is written first, the address after. */
  async function start(chat: DueThread, reposOf: ThreadDesk['reposOf']): Promise<Result<Seated | string>> {
    const { home, repos } = seatRepos(chat, reposOf, deps.self)
    const [checkout, factory, role, account] = await Promise.all([
      deps.locate(home),
      deps.locate(deps.self),
      deps.role(THREAD_ROLE),
      deps.account(),
    ])
    if (!checkout.ok) return checkout
    if (!factory.ok) return factory
    if (!role.ok) return role
    if (!account.ok) return account
    if (account.value === null) return ok('no account is open')
    const { member, ...seat } = threadSeat({
      thread: chat.thread,
      repos,
      checkout: checkout.value,
      factory: factory.value,
      dataDir: deps.dataDir,
    })
    const folder = await deps.folder(seat.env.FACTORY_THREAD_DIR)
    if (!folder.ok) return folder
    const session = await claim(chat.thread, account.value)
    if (!session.ok) return session
    if (session.value === null) return ok('a start was tried a moment ago')
    const started = await deps.terminals.start({
      ...seat,
      prompt: '',
      ...role.value,
      account: account.value,
      member: { ...member, token: deps.token(chat.thread) },
    })
    if (!started.ok) return started
    const seated = await seatIn(session.value, started.value)
    if (seated.ok && started.value.tab) await deps.terminals.nameTab({ tab: started.value.tab, name: seat.tabName })
    return seated
  }

  /** Writes where the session's terminal is, once: after a start, or for one whose start nobody saw the end of. */
  async function seatIn(session: ThreadSession, terminal: TerminalInfo): Promise<Result<Seated>> {
    if (session.address !== terminal.address) {
      const written = await deps.uow.run(async ({ threads }) =>
        ok(await threads.startedIn(session.id, terminal.address)),
      )
      if (!written.ok) return written
    }
    return ok({ session: { ...session, address: terminal.address }, terminal })
  }

  /** Types the line, unless the box holds words of the owner's: his draft would be sent with it. */
  async function point(chat: DueThread, { session, terminal }: Seated, begun: boolean): Promise<Result<Step>> {
    const pointing = pointingOf({
      open: chat.open,
      session,
      atPrompt: terminal.status === 'idle' || terminal.status === 'done' || session.lastHook === 'turn_ended',
      now: deps.clock.now(),
    })
    const [oldest] = pointing?.ns ?? []
    if (!pointing || oldest === undefined) return ok({ did: 'idle' })
    const draft = await deps.terminals.holdsDraft(keyOf(chat.thread), { owner: true, ours: POINTERS_ONLY })
    if (!draft.ok) return draft
    if (draft.value) {
      const held = await deps.uow.run(async ({ threads }) => ok(await threads.held(pointing.ns, 'draft')))
      return held.ok ? ok({ did: 'held', why: 'a draft is in its input box' }) : held
    }
    const typed = await deps.terminals.type({
      terminal: terminal.address,
      text: pointerLine(oldest),
      force: pointing.queue,
      idle: session.lastHook === 'turn_ended',
      holdMs: OWNER_DRAFT_HOLD_MS,
    })
    // An uncertain send counts as typed: if it was lost, the agent stays silent and the line is typed again.
    if (!typed.ok && !typed.error.detail.startsWith('uncertain')) return typed
    if (typed.ok && typed.value === 'busy') return ok({ did: 'held', why: 'the agent is not at its prompt' })
    const at = deps.clock.now()
    const noted = await deps.uow.run(async ({ threads }) => ok(await threads.typed(pointing.ns, at)))
    return noted.ok ? ok({ did: 'typed', ns: pointing.ns, started: begun }) : noted
  }

  async function serve(chat: DueThread, { desk, terminals }: Look): Promise<Result<Step>> {
    const { session, open } = chat
    const terminal = running(terminals.get(keyOf(chat.thread)))
    if (session && terminal) {
      const seated = await seatIn(session, terminal)
      return seated.ok ? point(chat, seated.value, false) : seated
    }
    if (open.length > 0) {
      const started = await start(chat, desk.reposOf)
      if (!started.ok) return started
      if (typeof started.value === 'string') return ok({ did: 'held', why: started.value })
      return point(chat, started.value, true)
    }
    const at = deps.clock.now()
    if (!session || at.getTime() - session.startedAt.getTime() < START_AGAIN_MS) return ok({ did: 'idle' })
    const ended = await deps.uow.run(async ({ threads }) => ok(await threads.ended(session.id, { why: 'crash', at })))
    return ended.ok ? ok({ did: 'ended' }) : ended
  }

  return {
    /** One pass over the chats no other pass works on, side by side; a chat that fails holds no other back. */
    async pass(): Promise<Result<ThreadStep[], PortError>> {
      if (!deps.spoolReplayed()) return ok([])
      const looked = await look()
      if (!looked.ok) return err(looked.error)
      return ok(
        await Promise.all(
          looked.value.desk.chats.map(async (chat): Promise<ThreadStep> => {
            const { thread } = chat
            try {
              const step = await serve(chat, looked.value)
              return step.ok ? { thread, ...step.value } : { thread, did: 'failed', why: step.error.detail }
            } finally {
              inFlight.delete(thread)
            }
          }),
        ),
      )
    },
  }
}

export type ThreadSessions = ReturnType<typeof threadSessions>
