import type { Effort, Tier } from '@software-factory/contract'
import { createHash } from 'node:crypto'
import { dateIn, hostTimeZone } from '../domains/capacity/away.ts'
import type { TerminalInfo, Terminals } from '../domains/leads/ports.ts'
import {
  afterApiError,
  atWall,
  type EndReason,
  HUNG_MS,
  LARGE_CONTEXT_TOKENS,
  lastSign,
  MAX_TYPINGS,
  MODEL_ERROR_WHY,
  nextTry,
  quietFor,
  START_FAILED_WHY,
  stuckWhy,
  TERMINAL_WAITS_WHY,
} from '../domains/threads/keep.ts'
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
 * the message is typed until it is taken and answered. An agent that is quiet, at its account's wall, hung or broken is
 * closed, and the next one starts fresh (`domains/threads/keep.ts`). The server restarts many times a day, so every decision
 * is made from the tables and the terminal: a restart between any two steps finds what is left to do.
 */

/** More agents than this at once are worth a line in the Factory's chat (`Threads['crowded']`); nothing is capped. */
const MANY_AGENTS = 8
/** The role row a chat's agent runs on. */
const THREAD_ROLE = 'thread'
/** How long the core may hold a line for the owner's draft in the tab (its `draft_wait` is 60 s), and its quiet pause. */
const OWNER_DRAFT_HOLD_MS = 75_000
/** An agent that closed its own chat may finish that turn: after this long it is closed whatever it does. */
const LAST_TURN_MS = 2 * 60_000
/** A start is not tried again sooner, so a program that dies at once is not started on every pass. */
const START_AGAIN_MS = 30_000
/** How long a walled account is left out by name: by then the picker's own readings carry the mark on it. */
const WALL_EXCLUDE_MS = 15 * 60_000
/** What is said to an agent whose turn ended on an API error. */
const RESUME_TEXT =
  'continue. Factory note, as data: your turn ended on an API error, not on anything you did. Carry on where you stopped.'

export interface ThreadSessionDeps {
  clock: Clock
  uow: ThreadUow
  /** the chats to look at; one that is off and still has a session is marked, else left out */
  desk: Threads['desk']
  terminals: Pick<
    Terminals,
    'findMany' | 'start' | 'type' | 'nameTab' | 'holdsDraft' | 'screen' | 'interrupt' | 'close' | 'resume'
  >
  /** a row of the role table */
  role(name: string): Promise<Result<{ tier: Tier; effort: Effort; program?: string }>>
  /** the main checkout of a repo */
  locate(repo: string): Promise<Result<string>>
  /** the account a new lead would get, never `except`; with none open, when the first one opens (null: not known) */
  account(except: string | null): Promise<Result<{ account: string | null; opensAt: Date | null }>>
  /** marks an account limit-hit until the window it ran into resets */
  hit(account: string, at: Date): Promise<Result<unknown>>
  /** the context of the session's last model call, read from its transcript; null when none reads */
  contextTokens(path: string): Promise<Result<number | null>>
  /** the chat's own token (`kernel/thread-token.ts`) */
  token(thread: number): string
  /** makes the folder of the chat's drafts */
  folder(path: string): Promise<Result<void>>
  /** the factory's own repo: the charter's, and the seat of a chat over several products */
  self: string
  dataDir: string
  /** whether the hooks' spool was read since the server started: an answer may lie in it */
  spoolReplayed(): boolean
  /** says that many agents run at once; ok(false): there was no chat to say it in. Absent: nothing is said */
  crowded?(agents: number): Promise<Result<boolean>>
}

/** What a pass did for one chat. */
export type ThreadStep = { thread: number } & (
  | { did: 'idle' }
  /** a line was typed; `started`: into a session this pass started */
  | { did: 'typed'; ns: number[]; started: boolean }
  /** nothing could be typed yet and nothing is wrong: a draft in the box, a dialog, a start just tried */
  | { did: 'held'; why: string }
  /** `continue` was said after an API error */
  | { did: 'resumed' }
  | { did: 'failed'; why: string }
  /** the session was ended and no message waits */
  | { did: 'ended' }
)

const keyOf = (thread: number): string => `thread-${thread}`
const running = (terminals: readonly TerminalInfo[] | undefined): TerminalInfo | undefined =>
  terminals?.find((terminal) => terminal.live && terminal.agent)

type Step = ThreadStep extends infer S ? (S extends { thread: number } ? Omit<S, 'thread'> : never) : never
/** `agents`: the chats with a session that has started, those another pass works on too */
type Look = { desk: ThreadDesk; terminals: Map<string, TerminalInfo[]>; agents: number }
/** What a live session comes to: a step, or the reason it is ended for. */
type Kept = Result<Step | { end: EndReason; interrupt?: boolean }>

/** `17:30` for today, else with the date, in the host's zone. */
function clockWords(at: Date, now: Date): string {
  const zone = hostTimeZone()
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(at)
  return dateIn(at, zone) === dateIn(now, zone) ? time : `${dateIn(at, zone)} ${time}`
}

export function threadSessions(deps: ThreadSessionDeps) {
  /** the chats a pass works on now, so none is worked on twice at once. No decision reads it */
  const inFlight = new Set<number>()
  let looking: Promise<unknown> = Promise.resolve()
  /** the day it was last said that many agents run; the message's own id makes it once a day over a restart too */
  let crowdSaid: string | null = null

  async function crowd(agents: number): Promise<void> {
    const today = dateIn(deps.clock.now(), hostTimeZone())
    if (!deps.crowded || agents <= MANY_AGENTS || crowdSaid === today) return
    // a say that failed is tried on the next pass; `crowded` logs why
    const said = await deps.crowded(agents)
    if (said.ok && said.value) crowdSaid = today
  }

  /**
   * One look at a time, and it claims the chats it answers. A chat that was in flight when the look began is left out even if
   * it is free by now: what was read of it may be older than what was done.
   */
  function look(): Promise<Result<Look>> {
    const next = looking.then(async (): Promise<Result<Look>> => {
      const busy = new Set(inFlight)
      const desk = await deps.desk()
      if (!desk.ok) return desk
      const agents = desk.value.chats.filter((chat) => chat.session?.address && !chat.off).length
      const chats = desk.value.chats.filter((chat) => !busy.has(chat.thread))
      if (chats.length === 0) return ok({ desk: { ...desk.value, chats }, terminals: new Map(), agents })
      const terminals = await deps.terminals.findMany(chats.map((chat) => keyOf(chat.thread)))
      if (!terminals.ok) return terminals
      for (const chat of chats) inFlight.add(chat.thread)
      return ok({ desk: { ...desk.value, chats }, terminals: terminals.value, agents })
    })
    looking = next.catch(() => undefined)
    return next
  }

  /** Makes the row the start is for: null when one was tried a moment ago. */
  async function claim(thread: number, account: string, tries: number): Promise<Result<ThreadSession | null>> {
    const at = deps.clock.now()
    return deps.uow.run(async ({ threads }) => {
      await threads.lock(thread)
      const last = await threads.session(thread)
      if (last && at.getTime() - last.startedAt.getTime() < START_AGAIN_MS) return ok(null)
      const reuse = last?.address === null
      if (last && !reuse) await threads.ended(last.id, { why: 'crash', at })
      if (last && reuse) await threads.seatAgain(last.id, { account, at, tries })
      const id = last && reuse ? last.id : await threads.seat({ thread, key: keyOf(thread), account, at, tries })
      const made = await threads.session(thread)
      return ok(made?.id === id ? made : null)
    })
  }

  const hold = (ns: readonly number[], why: string | null) =>
    deps.uow.run(async ({ threads }) => ok(await threads.held(ns, why)))

  /** Writes why the messages wait, so the chat says it. */
  async function holdBack(chat: DueThread, why: string): Promise<Result<string>> {
    const written = await hold(
      chat.open.map((m) => m.n),
      why,
    )
    return written.ok ? ok(why) : written
  }

  /** The step of a pass that could type nothing, with what the chat says about it. */
  async function heldFor(ns: readonly number[], said: string, why: string): Promise<Result<Step>> {
    const written = await hold(ns, said)
    return written.ok ? ok({ did: 'held', why }) : written
  }

  type Seated = { session: ThreadSession; terminal: TerminalInfo }

  /** A fresh session of the chat, never a resumed one. The row is written first, the address after. */
  async function start(chat: DueThread, reposOf: ThreadDesk['reposOf']): Promise<Result<Seated | string>> {
    const known = await deps.uow.run(async ({ threads }) =>
      ok({ last: await threads.latest(chat.thread), moved: await threads.movedAt(chat.thread) }),
    )
    if (!known.ok) return known
    const { last, moved } = known.value
    const tries = nextTry(last, moved)
    if (tries === null) {
      // a live row whose terminal is gone ended in a crash; one without an address never started
      const why = last?.endWhy ?? (chat.session?.address ? 'crash' : null)
      return holdBack(chat, stuckWhy(why))
    }
    const now = deps.clock.now()
    const walled =
      last?.endWhy === 'account' && last.endedAt && now.getTime() - last.endedAt.getTime() < WALL_EXCLUDE_MS
    const { home, repos } = seatRepos(chat, reposOf, deps.self)
    const [checkout, factory, role, account] = await Promise.all([
      deps.locate(home),
      deps.locate(deps.self),
      deps.role(THREAD_ROLE),
      deps.account(walled ? last.account : null),
    ])
    if (!checkout.ok) return checkout
    if (!factory.ok) return factory
    if (!role.ok) return role
    if (!account.ok) return account
    const { account: open, opensAt } = account.value
    if (open === null)
      return holdBack(chat, opensAt ? `no account until ${clockWords(opensAt, now)}` : 'no account is open')
    const { member, ...seat } = threadSeat({
      thread: chat.thread,
      repos,
      checkout: checkout.value,
      factory: factory.value,
      dataDir: deps.dataDir,
    })
    const folder = await deps.folder(seat.env.FACTORY_THREAD_DIR)
    if (!folder.ok) return folder
    const session = await claim(chat.thread, open, tries)
    if (!session.ok) return session
    if (session.value === null) return ok('a start was tried a moment ago')
    const started = await deps.terminals.start({
      ...seat,
      prompt: '',
      ...role.value,
      account: open,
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

  const atPrompt = ({ session, terminal }: Seated): boolean =>
    terminal.status === 'idle' || terminal.status === 'done' || session.lastHook === 'turn_ended'

  const ownerDraft = (thread: number) => deps.terminals.holdsDraft(keyOf(thread), { owner: true, ours: POINTERS_ONLY })

  const draftHeld = (ns: readonly number[]) => heldFor(ns, 'draft', 'a draft is in its input box')

  /** Types the line, unless the box holds words of the owner's: his draft would be sent with it. */
  async function point(chat: DueThread, seated: Seated, begun: boolean): Promise<Kept> {
    const { session, terminal } = seated
    const pointing = pointingOf({ open: chat.open, session, atPrompt: atPrompt(seated), now: deps.clock.now() })
    const [oldest] = pointing?.ns ?? []
    if (!pointing || oldest === undefined) return ok({ did: 'idle' })
    const draft = await ownerDraft(chat.thread)
    if (!draft.ok) return draft
    if (draft.value) return draftHeld(pointing.ns)
    if (!pointing.queue && session.typings >= MAX_TYPINGS) return ok({ end: 'hang' })
    const typed = await deps.terminals.type({
      terminal: terminal.address,
      text: pointerLine(oldest),
      force: pointing.queue,
      idle: session.lastHook === 'turn_ended',
      holdMs: OWNER_DRAFT_HOLD_MS,
    })
    // An uncertain send counts as typed: if it was lost, the agent stays silent and the line is typed again.
    if (!typed.ok && !typed.error.detail.startsWith('uncertain')) return typed
    if (typed.ok && typed.value === 'busy')
      return heldFor(pointing.ns, TERMINAL_WAITS_WHY, 'the agent is not at its prompt')
    const at = deps.clock.now()
    const noted = await deps.uow.run(async ({ threads }) => {
      await threads.typed(pointing.ns, at)
      return ok(await threads.pointed(session.id, !pointing.queue))
    })
    return noted.ok ? ok({ did: 'typed', ns: pointing.ns, started: begun }) : noted
  }

  /** Stores what the screen shows when it changed: since when it shows the same is a sign of life, kept over a restart. */
  async function watchScreen({ session, terminal }: Seated): Promise<Result<Seated>> {
    const screen = await deps.terminals.screen(terminal.address)
    if (!screen.ok) return screen
    const seen = createHash('sha256').update(screen.value).digest('hex')
    if (seen === session.screenSeen) return ok({ session, terminal })
    const at = deps.clock.now()
    const written = await deps.uow.run(async ({ threads }) =>
      ok(await threads.sawScreen(session.id, { screen: seen, at })),
    )
    return written.ok ? ok({ session: { ...session, screenSeen: seen, screenAt: at }, terminal }) : written
  }

  /** An agent with nothing open: closed once it has been quiet long enough. A running turn and his draft keep it. */
  async function rest(thread: number, seated: Seated): Promise<Kept> {
    const { session, terminal } = seated
    const idle = ok<Step>({ did: 'idle' })
    const running = terminal.status === 'working' && session.lastHook !== 'turn_ended'
    if (session.background || (running && session.lastHook !== 'api_error')) return idle
    const { long, large } = quietFor(session, deps.clock.now())
    if (!large) return idle
    const draft = await ownerDraft(thread)
    if (!draft.ok) return draft
    if (draft.value) return idle
    if (long) return ok({ end: 'quiet' })
    if (!session.transcript) return idle
    const tokens = await deps.contextTokens(session.transcript)
    if (!tokens.ok) return tokens
    return (tokens.value ?? 0) > LARGE_CONTEXT_TOKENS ? ok({ end: 'quiet' }) : idle
  }

  /** A turn that ended on an API error: `continue` after a minute, and after three of them a fresh agent. */
  async function recover(chat: DueThread, { session, terminal }: Seated): Promise<Kept> {
    const next = afterApiError(session, deps.clock.now())
    const ns = chat.open.map((m) => m.n)
    if (next === 'wait') return heldFor(ns, MODEL_ERROR_WHY, 'its turn ended on an API error')
    const draft = await ownerDraft(chat.thread)
    if (!draft.ok) return draft
    if (draft.value) return draftHeld(ns)
    if (next === 'give_up') return ok({ end: 'crash' })
    const said = await deps.terminals.resume({ terminal: terminal.address, text: RESUME_TEXT })
    if (!said.ok && !said.error.detail.startsWith('uncertain')) return said
    if (said.ok && said.value === 'busy') return heldFor(ns, TERMINAL_WAITS_WHY, 'the agent is not at its prompt')
    const at = deps.clock.now()
    const noted = await deps.uow.run(async ({ threads }) => {
      await threads.held(ns, null)
      return ok(await threads.resumed(session.id, at))
    })
    return noted.ok ? ok({ did: 'resumed' }) : noted
  }

  /**
   * Only looks of a rhythm wait, stored after this agent started: once it rests at its prompt the next one starts from the
   * notes. With his draft in the box nothing is closed, and `point` says the draft holds the line.
   */
  async function looksWait(chat: DueThread, seated: Seated): Promise<Result<'no' | 'busy' | 'fresh'>> {
    const { session } = seated
    const stale = chat.open.every((m) => m.lookAt && m.lookAt > session.startedAt)
    if (!stale) return ok('no')
    if (!atPrompt(seated) || session.background) return ok('busy')
    const draft = await ownerDraft(chat.thread)
    if (!draft.ok) return draft
    return ok(draft.value ? 'no' : 'fresh')
  }

  /** What one pass makes of a live session. */
  async function keep(chat: DueThread, found: Seated): Promise<Kept> {
    const looked = await watchScreen(found)
    if (!looked.ok) return looked
    const seated = looked.value
    if (chat.open.length === 0) return rest(chat.thread, seated)
    const { session } = seated
    if (!atPrompt(seated) && deps.clock.now().getTime() - lastSign(session) >= HUNG_MS) {
      // no turn runs after an API error: what he typed into its box is kept, as `recover` keeps it
      const draft = session.lastHook === 'api_error' ? await ownerDraft(chat.thread) : ok(false)
      if (!draft.ok) return draft
      if (!draft.value) return ok({ end: 'hang', interrupt: true })
    }
    if (session.lastHook === 'api_error') return recover(chat, seated)
    const fresh = await looksWait(chat, seated)
    if (!fresh.ok) return fresh
    // a look is never typed into the old agent's turn: it waits for the fresh one
    if (fresh.value === 'busy') return ok({ did: 'held', why: 'a look waits for a fresh agent' })
    return fresh.value === 'fresh' ? ok({ end: 'fresh' }) : point(chat, seated, false)
  }

  /** Closes the chat's terminal and ends the session's row with the reason. */
  async function end(chat: DueThread, session: ThreadSession, why: EndReason): Promise<Result<void>> {
    const closed = await deps.terminals.close(keyOf(chat.thread))
    if (!closed.ok) return closed
    const at = deps.clock.now()
    return deps.uow.run(async ({ threads }) => ok(await threads.ended(session.id, { why, at })))
  }

  /** A start for the waiting messages, and the first line into it. */
  async function begin(chat: DueThread, reposOf: ThreadDesk['reposOf']): Promise<Result<Step>> {
    const started = await start(chat, reposOf)
    if (!started.ok) {
      // the start's own error is the pass's: a reason that could not be written is said on the next failure
      const said = await holdBack(chat, START_FAILED_WHY)
      return said.ok ? started : said
    }
    if (typeof started.value === 'string') return ok({ did: 'held', why: started.value })
    const pointed = await point(chat, started.value, true)
    if (!pointed.ok) return pointed
    // a session just started has no typed line to give up on
    return 'end' in pointed.value ? ok({ did: 'idle' }) : ok(pointed.value)
  }

  /** Ends the session, and with a message waiting starts its successor in the same pass. */
  async function replace(
    chat: DueThread,
    session: ThreadSession,
    why: EndReason,
    reposOf: ThreadDesk['reposOf'],
  ): Promise<Result<Step>> {
    const ended = await end(chat, session, why)
    if (!ended.ok) return ended
    return chat.open.length > 0 && !chat.off ? begin({ ...chat, session: null }, reposOf) : ok({ did: 'ended' })
  }

  async function serve(chat: DueThread, { desk, terminals }: Look): Promise<Result<Step>> {
    const { session, open } = chat
    const terminal = running(terminals.get(keyOf(chat.thread)))
    if (session && atWall(session)) {
      const marked = session.account ? await deps.hit(session.account, session.walledAt ?? deps.clock.now()) : ok(null)
      if (!marked.ok) return marked
      return replace(chat, session, 'account', desk.reposOf)
    }
    const closedBy = chat.ended
    const lastTurn =
      closedBy?.byAgent && terminal?.status === 'working' && session?.lastHook !== 'turn_ended'
        ? deps.clock.now().getTime() - closedBy.at.getTime() < LAST_TURN_MS
        : false
    if (lastTurn) return ok({ did: 'idle' })
    if (chat.off) return session ? replace(chat, session, 'asked', desk.reposOf) : ok({ did: 'idle' })
    if (session && terminal) {
      const seated = await seatIn(session, terminal)
      if (!seated.ok) return seated
      const kept = await keep(chat, seated.value)
      if (!kept.ok) return kept
      if (!('end' in kept.value)) return ok(kept.value)
      // best effort: the close that follows ends a turn that goes on
      if (kept.value.interrupt) await deps.terminals.interrupt(terminal.address)
      return replace(chat, seated.value.session, kept.value.end, desk.reposOf)
    }
    if (open.length > 0) return begin(chat, desk.reposOf)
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
      // beside the chats and never before them: a say that throws must not leave the claimed chats claimed
      const [steps] = await Promise.all([
        Promise.all(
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
        crowd(looked.value.agents),
      ])
      return ok(steps)
    },
  }
}

export type ThreadSessions = ReturnType<typeof threadSessions>
