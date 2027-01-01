import { OWN_IDS } from '../../kernel/own-ids.ts'
import { ENDED_BY_HIM } from '../../kernel/end-ids.ts'
import { createHash } from 'node:crypto'
import { FILING_ACTS, LANDED_ACT } from '../../kernel/filing-acts.ts'
import {
  isTalk,
  type ThreadAuthor,
  type ThreadKind,
  type ThreadTell,
  type ThreadNoteAuthor,
  type ThreadAbout,
  type ThreadOption,
  type ThreadPoints,
  type ThreadVia,
  type ThreadState,
  THREAD_ABOUT_MAX,
  THREAD_OPTIONS_MAX,
  THREAD_OPTIONS_MIN,
  THREAD_TEXT_MAX,
  BLOCK_LINE,
  THREAD_NEW_PRODUCT,
  REPLY_NOTE_IDS,
  productSlug,
} from '@software-factory/contract'
import type { IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'
import type { EndingFacts } from './ending.ts'
import type { JoinMoved } from './moves.ts'
import type { Order, Shipped } from './orders.ts'
import type { Rhythm } from './rhythm.ts'
import type { ChatSeat, SeatedSession } from './model.ts'
import type { Trace } from './traces.ts'

/**
 * A chat of the owner about one undertaking (a thread, in code): what was said, message by message, kept for good. A
 * product has many. A message's state is derived from its times, never stored. Its author says by which way it came; only
 * `owner` is his word.
 */

/** A product's key where the products file gives it none; the file's `key` wins (`Products.keyOf`). */
export { productSlug }

/** Why a name is none for a new product; null when it is one. */
export const newProductRefusal = (name: string): string | null =>
  THREAD_NEW_PRODUCT.test(name)
    ? null
    : 'a new product has a name of 1 to 40 letters, digits, spaces, dots, dashes or underscores'

/** A chat as stored, bar its messages. */
export interface Thread {
  thread: number
  /** its title, or the first four words of its first message until it has one */
  title: string
  /** the slug of its home product; null: a chat over several */
  product: string | null
  /** the slug of every product it touches, the home one first */
  products: string[]
  /** the name it was begun with that no product has yet (`product` is then null); a move clears it */
  newProduct: string | null
  madeAt: Date
  endedAt: Date | null
  /** marks the talk that once was the only one, which the page puts first; nothing writes it and nothing else depends on it (`isTalk`) */
  standing: boolean
}

/**
 * A talk (the contract's `isTalk`, which the Console reads too) starts in the owner's notes, is never asked to close,
 * gains no product and holds no plan.
 */
export { isTalk }

/** Who gave a chat its own title; null: the factory's words, or nobody knows. */
export type TitleBy = 'agent' | 'owner' | null

/** What the owner keeps about a chat: how far he has read it, and whether he pinned it. */
export interface ThreadMarks {
  thread: number
  readN: number
  pinned: boolean
}

/** Every product a new chat touches, each once, the home one first. */
export const touched = (home: string | null, others: readonly string[]): string[] => [
  ...new Set([...(home === null ? [] : [home]), ...others]),
]

/** A message as stored. */
export interface ThreadMessage {
  n: number
  id: string
  thread: number
  plan: string | null
  author: ThreadAuthor
  kind: ThreadKind
  /** how a message of Hermes or the Iris server came in; null for every other message */
  via: ThreadVia | null
  to: number | null
  text: string
  options: ThreadOption[] | null
  answers: number | null
  /** the sha256 of each picture */
  files: string[]
  /** what it is about */
  about: ThreadAbout[]
  /** the places of a picture it points at */
  points: ThreadPoints | null
  /** what it shows as a card: `artifact_…` or `issue_…`; null: no card */
  card: string | null
  sourceSha: string | null
  heldWhy: string | null
  storedAt: Date
  typedAt: Date | null
  takenAt: Date | null
  answeredAt: Date | null
  /** when he stopped the agent on it, and when he opened it again; both null: never stopped */
  stoppedAt: Date | null
  goneOnAt: Date | null
  /** what a line of the factory is about; null for every other message */
  trace: Trace | null
}

/** Stopped by him and not opened again: it is pointed at by nothing and is no reason to start or end an agent. */
export const isStopped = (message: Pick<ThreadMessage, 'stoppedAt' | 'goneOnAt'>): boolean =>
  message.stoppedAt !== null && message.goneOnAt === null

/** The kinds that are said to the agent and wait for its answer. */
export const ASKED_KINDS: readonly ThreadKind[] = ['message', 'marks', 'comment']

/** The state of what was said to the agent; null for its own words, which wait for nothing. */
export function stateOf(
  message: Pick<ThreadMessage, 'kind' | 'takenAt' | 'answeredAt' | 'stoppedAt' | 'goneOnAt'>,
): ThreadState | null {
  if (!ASKED_KINDS.includes(message.kind)) return null
  if (message.answeredAt) return 'answered'
  if (isStopped(message)) return 'stopped'
  return message.takenAt ? 'reading' : 'received'
}

/** How many of the messages one take hands out: whole ones, oldest first, until the next would pass `max` characters. */
export function takeCount(messages: readonly Pick<ThreadMessage, 'text'>[], max: number): number {
  let used = 0
  const over = messages.findIndex((message) => (used += Array.from(message.text).length) > max)
  return over === -1 ? messages.length : over
}

/** The id of what the agent says on its own: the same say again is the same message. */
export const sayId = (input: {
  thread: number
  kind: ThreadKind
  to: number | null
  text: string
  options?: readonly ThreadOption[]
  tell?: ThreadTell
}): Key => {
  const said: unknown[] = [input.thread, input.kind, input.to, input.text]
  if (input.options) said.push(input.options.map((o) => [o.answer, o.means]))
  // only when given, so the id of a say without it stays what it was
  if (input.tell) said.push(input.tell)
  return `${OWN_IDS}say:${createHash('sha256').update(JSON.stringify(said)).digest('hex')}` as Key
}

/** Why a say's answers are not stored; null when they are. */
export function optionsRefusal(kind: ThreadKind, options: readonly ThreadOption[]): string | null {
  if (kind !== 'question') return 'only a question takes answers'
  if (options.length < THREAD_OPTIONS_MIN || options.length > THREAD_OPTIONS_MAX)
    return `a question takes ${THREAD_OPTIONS_MIN} to ${THREAD_OPTIONS_MAX} answers, got ${options.length}`
  return new Set(options.map((o) => o.answer)).size < options.length ? 'two answers hold the same words' : null
}

/** Why a text is not stored; null when it is. A message is never cut. */
export function textRefusal(text: string): string | null {
  if (text.trim() === '') return 'the text is empty'
  if (text.includes('\0') || !text.isWellFormed())
    return 'the text holds a NUL or a lone surrogate, which cannot be stored'
  const length = Array.from(text).length
  return length > THREAD_TEXT_MAX
    ? `the text is ${length} characters: a message takes at most ${THREAD_TEXT_MAX}`
    : null
}

/** Why the chips of a message are not stored; null when they are. */
export function aboutRefusal(about: readonly ThreadAbout[]): string | null {
  return about.length > THREAD_ABOUT_MAX
    ? `the message has ${about.length} chips: a message carries at most ${THREAD_ABOUT_MAX}`
    : null
}

export { OWN_IDS }
/** What the id of a message of marks starts with: the server's own too (`app/marks-send.ts`). */
export const MARKS_IDS = 'marks:'

/** A chat shows a thing as a card once: the id is the chat and the thing. */
export const cardId = (thread: number, ref: string): Key => `${OWN_IDS}card:${thread}:${ref}` as Key

/** The words a card's message holds: the card itself reads title and state when it is shown. */
export const CARD_WORDS = { document: 'Showed a document', shipped: 'Showed a shipped change' } as const

/** The same picture under the same title is the same message. */
export const pictureId = (thread: number, sha: string, title: string): Key =>
  `${OWN_IDS}picture:${createHash('sha256')
    .update(JSON.stringify([thread, sha, title.trim()]))
    .digest('hex')}` as Key

/** The id of the answer to a message: a message has one. */
export const answerId = (to: number): Key => `${OWN_IDS}answer:${to}` as Key

/** The id of the note he reads under a comment of his, as the answer to its message. */
export const replyNoteId = (to: number): Key => `${REPLY_NOTE_IDS}${to}` as Key

/** The chat a session's key names (`thread-<number>`), else null. */
export function threadOfSession(session: string): number | null {
  const number = Number(/^thread-([1-9]\d*)$/.exec(session)?.[1])
  return Number.isSafeInteger(number) && number <= 2_147_483_647 ? number : null
}

/** What names one closing text, so the stop check, the spooled line and a replay of it are one stop. */
export const closingSha = (text: string): string => createHash('sha256').update(text).digest('hex')

/** How far apart two readings of the same closing text are still the same stop. */
export const SAME_STOP_MS = 60_000

const blockLine = (line: string): { n: number; goesOn: boolean } | null => {
  const match = BLOCK_LINE.exec(line.trim())
  const n = Number(match?.[1])
  return Number.isSafeInteger(n) ? { n, goesOn: match?.[2] !== undefined } : null
}

/** The message numbers a closing text has a block line for, each once. */
export const blockNumbers = (text: string): number[] => [
  ...new Set(text.split('\n').flatMap((line) => blockLine(line)?.n ?? [])),
]

/** What a closing text stores: the answer to a message, or news (with `to` when it is a word on one). */
export interface Said {
  kind: 'answer' | 'news'
  to: number | null
  text: string
}

/**
 * The blocks of a closing text: a line `[#n]` of an open message begins the answer to it, `[#n goes on]` the same while
 * no background work runs (with it, a word on it), and either line of a message that has its answer begins a word on that
 * one. Any other line `[#…]` is text. What stands before the first block belongs to it, and a block named twice gets both
 * parts. An empty block is none.
 */
function textBlocks(
  text: string,
  open: readonly number[],
  answered: readonly number[],
  backgroundTasks: boolean,
): Said[] {
  const blocks = new Map<string, { kind: Said['kind']; to: number; lines: string[] }>()
  let before: string[] = []
  let current: string[] | null = null
  for (const line of text.split('\n')) {
    const mark = blockLine(line)
    const isOpen = mark !== null && open.includes(mark.n)
    if (mark === null || !(isOpen || answered.includes(mark.n))) {
      ;(current ?? before).push(line)
      continue
    }
    const kind = isOpen && (!mark.goesOn || !backgroundTasks) ? 'answer' : 'news'
    const key = `${kind}:${mark.n}`
    const block = blocks.get(key) ?? { kind, to: mark.n, lines: before }
    before = []
    blocks.set(key, block)
    current = block.lines
  }
  return [...blocks.values()]
    .map(({ kind, to, lines }) => ({ kind, to, text: lines.join('\n').trim() }))
    .filter((block) => block.text !== '')
}

/** How long a closing line may be and still only point at the question just asked. */
const POINTER_MAX = 100

/**
 * Whether the news of a turn that ended on a question is that filler ("the question is in the chat"): one short line
 * with no link. The question already takes the answer's place.
 */
export const onlyPoints = (text: string): boolean =>
  text.length <= POINTER_MAX && !text.includes('\n') && !/\]\(|https?:/.test(text)

/** What one stop of a chat's agent comes to. */
export interface Closing {
  /** in the order of the text */
  said: Said[]
  /** the message the agent is turned back for; null: the stop passes */
  sendBack: number | null
}

/**
 * Reads the closing text of a turn against the messages that were taken and had no answer when it ended, and those it
 * names that had one. No words are dropped. `canSendBack` is false for a line that only records a stop which has
 * happened: it turns nobody back.
 */
export function readClosing(input: {
  text: string
  open: readonly number[]
  /** those of `open` he stopped: an answer to one is stored, the agent is never turned back for one */
  stopped?: readonly number[]
  answered: readonly number[]
  backgroundTasks: boolean
  stopHookActive: boolean
  canSendBack: boolean
}): Closing {
  const { open, answered, backgroundTasks, stopHookActive, canSendBack } = input
  const text = input.text.trim()
  const said = textBlocks(text, open, answered, backgroundTasks)
  const owed = open.filter((n) => !input.stopped?.includes(n))
  const oldest = owed[0]
  const turnBack = canSendBack && !backgroundTasks && !stopHookActive
  if (said.length === 0) {
    if (text === '') return { said, sendBack: turnBack ? (oldest ?? null) : null }
    const news = (to: number | null): Closing => ({ said: [{ kind: 'news', to, text }], sendBack: null })
    if (oldest === undefined) return news(null)
    if (backgroundTasks) return news(owed.length === 1 ? oldest : null)
    if (stopHookActive) return { said: [{ kind: 'answer', to: oldest, text }], sendBack: null }
    return canSendBack ? { said, sendBack: oldest } : news(null)
  }
  const left = owed.find((n) => !said.some((block) => block.to === n))
  return { said, sendBack: turnBack ? (left ?? null) : null }
}

export const sendBackText = (n: number): string =>
  `Message ${n} is still open. Run factory thread take, then answer each under a line [#n].`

/** One hook line of the chat's session, as its live row keeps it. */
export interface ThreadHeard {
  kind: string
  at: Date
  transcript: string | null
  /** whether background work is in flight; null: the line does not say */
  background: boolean | null
  walled: boolean
  context: boolean
}

/** One thing the agent of a chat did. */
export interface ThreadAct {
  act: string
  target: string
  /** the owner's message it follows; null: its own idea */
  message: number | null
  detail: Record<string, unknown>
  at: Date
}

/** An act with its target's title and state as they are now. */
export type ReadThreadAct = ThreadAct & {
  title: string | null
  state: string | null
  wait: string | null
  /** of an Issue: its short name */
  short?: string
}

export { LANDED_ACT }
/** The act of a write that brought a product into the chat: its target is the product's slug. */
export const JOIN_ACT = 'thread.product'

/** Why a chat ended, as its row keeps it and the list says it. */
export const ENDED_BY_AGENT = 'Closed by its agent'
export { ENDED_BY_HIM }
export const ENDED_PROBE = 'Its probe is over'
export const ENDED_QUIET = 'Nothing was open'
export const ENDED_TAKEN_BACK = 'Taken back'

/** How many Issues and plan rows an act brought in: an Issue filed is one, a landing its added rows. */
export const filedBy = (act: Pick<ThreadAct, 'act' | 'detail'>): number => {
  if (act.act === LANDED_ACT) return typeof act.detail.added === 'number' ? act.detail.added : 0
  return FILING_ACTS.has(act.act) ? 1 : 0
}

/** A day's Issues and plan rows are worth a word past this many and past twice the busiest day before. */
const PACE_FLOOR = 20
export const PACE_DAYS = 14

export const paceWords = (thread: number, today: number, busiest: number): string | null =>
  today > PACE_FLOOR && today > 2 * busiest
    ? `Chat ${thread} filed ${today} Issues and plan rows today; its busiest day of the last ${PACE_DAYS} had ${busiest}. Nothing is limited.`
    : null

/** The key of a chat's pace entry in the record of changes: one a day. */
export const paceKey = (thread: number, day: string): string => `chat pace:${thread}:${day}`

/** The line typed into the agent's terminal for a waiting message: a pointer, never the words of the message. */
export const pointerLine = (n: number): string => `Message ${n} waits. Run: factory thread take`

/** A box that holds nothing but such lines: an interrupt puts the last one back, and that is no draft of the owner's. */
export const POINTERS_ONLY = /^(?:Message \d+ waits\. Run: factory thread take ?)+$/

/** A message to a chat's agent that has no answer, bar its words. */
export interface OpenMessage {
  n: number
  typedAt: Date | null
  takenAt: Date | null
  /** a look of a rhythm that starts from the notes: when it was stored, else null */
  lookAt?: Date | null
  /** when he opened a stopped message again: it is pointed at at once */
  goneOnAt?: Date | null
}

/** The live session of a chat, as its row holds it. */
export interface ThreadSession {
  id: string
  account: string | null
  /** the tier and effort it started on; null: started before a chat could be set */
  seat: ChatSeat | null
  /** what it wrote last of its transcript's path; null until a hook said it */
  transcript: string | null
  /** when its hooks last said its account's limit stopped it */
  walledAt: Date | null
  /** a hash of the screen as it was last seen, and since when it shows that */
  screenSeen: string | null
  screenAt: Date | null
  /** the number of its start for the messages that waited */
  tries: number
  /** lines typed since the last answer */
  typings: number
  resumes: number
  resumedAt: Date | null
  /** null: its start was not seen to end */
  address: string | null
  startedAt: Date
  lastHook: string | null
  lastHookAt: Date | null
  /** when its hooks last changed what it is at; null: no hook yet */
  stateAt: Date | null
  background: boolean
}

/** A chat the runner looks at: one that has an open message or a live session. */
export interface DueThread {
  thread: number
  product: string | null
  products: string[]
  newProduct: string | null
  /** the tier and effort he set for the chat; null: the factory's own choice */
  chosen: ChatSeat | null
  /** the chat is off now (its product left the list): its agent is closed and none is started */
  off?: boolean
  session: ThreadSession | null
  /** oldest first */
  open: OpenMessage[]
  /** set on an ended chat whose agent still runs */
  ended?: { at: Date; byAgent: boolean } | undefined
}

/** How long a session at its prompt may say nothing before the line is typed again. */
const RETYPE_MS = 30_000

/** The messages to point the agent at now, oldest first; `queue`: the line may wait in a running turn. */
export interface Pointing {
  ns: number[]
  queue: boolean
}

/**
 * What to type, from the tables and the terminal alone. A message this session was never pointed at (nor took by itself) is
 * typed at once, into a running turn too. One it was pointed at is typed again only when the session sits at its prompt
 * with no background work and nothing was heard for `RETYPE_MS`: the line was lost, or the turn ended without the answer.
 */
export function pointingOf(input: {
  open: readonly OpenMessage[]
  session: Pick<ThreadSession, 'startedAt' | 'lastHookAt' | 'background'>
  atPrompt: boolean
  now: Date
}): Pointing | null {
  const { open, session, atPrompt, now } = input
  const reached = (m: OpenMessage): number => Math.max(m.typedAt?.getTime() ?? 0, m.takenAt?.getTime() ?? 0)
  const fresh = open.filter((m) => reached(m) < Math.max(session.startedAt.getTime(), m.goneOnAt?.getTime() ?? 0))
  if (fresh.length > 0) return { ns: fresh.map((m) => m.n), queue: true }
  if (open.length === 0 || !atPrompt || session.background) return null
  const heardAt = Math.max(session.lastHookAt?.getTime() ?? 0, ...open.map(reached))
  return now.getTime() - heardAt < RETYPE_MS ? null : { ns: open.map((m) => m.n), queue: false }
}

export interface NewThreadMessage {
  id: string
  thread: number
  plan: string | null
  author: ThreadAuthor
  kind: ThreadKind
  to: number | null
  text: string
  /** how a message of Hermes came in */
  via?: ThreadVia
  /** the closing text it was read from */
  sourceSha?: string
  options?: ThreadOption[]
  tell?: ThreadTell
  answers?: number
  files?: string[]
  points?: ThreadPoints
  trace?: Trace | null
  about?: ThreadAbout[]
  card?: string
  at: Date
}

/** One version of a chat's page of notes. */
export interface ThreadNotes {
  version: number
  text: string
  author: ThreadNoteAuthor
  at: Date
}

/** A thing printed to a session, by its stable key: a hash of its words and what to call it when it is gone. */
export type ToldMarks = Record<string, { hash: string; label: string }>

/** What the live session of a chat holds of what it was told. */
export interface ToldSession {
  id: number
  /** when its context began: at its start and after a compaction */
  contextAt: Date | null
  /** the newest version of the notes it was shown */
  seen: number
  told: { at: Date; notes: number; marks: ToldMarks } | null
}

/** How a chat ended, and where a join sent it. */
export interface ThreadEnding {
  pinned: boolean
  endWhy: string | null
  endWords: string | null
  reopenedAt: Date | null
  joinedInto: number | null
  joinedAt: Date | null
  moved: JoinMoved | null
}

/** Where a message came from and went to. */
export interface MessageTravel {
  n: number
  from: { thread: number; n: number | null } | null
  passed: { thread: number; title: string } | null
}

/** A plan a chat holds. */
export interface HeldPlan {
  ref: string
  since: Date
}

/** A plan an open chat holds, with what the pass last saw of it. */
/** An Issue of a plan that closed done or healed, with its title. */
export interface PlanClosed {
  issue: string
  title: string
  closedAt: Date
}

/** A chat's built news: the newest built or over message of each plan, when the chat's newest built message was stored, and whether one still waits for an answer. */
export interface BuiltNews {
  newest: { plan: string; id: string; storedAt: Date }[]
  lastBuiltAt: Date | null
  unanswered: boolean
}

export interface PlanHolding {
  id: string
  thread: number
  ref: string
  seen: string | null
  /** since when the chat holds it */
  since: Date
}

/** A rhythm with its newest look. */
export interface StoredRhythm extends Rhythm {
  /** the newest look stored, and when; null: none yet */
  lastN: number | null
  lastAt: Date | null
  /** that look has no answer yet */
  waiting: boolean
}

/** Where the words of a search stand in a chat. */
export const FOUND_IN = ['title', 'message', 'notes'] as const

/** One chat a search found, with its best hit: `text` is that of the message or the notes, empty for a title hit. */
export interface FoundChat extends Thread {
  where: (typeof FOUND_IN)[number]
  n: number | null
  text: string
  /** when the hit was said; a title's is its chat's newest message */
  at: Date
}

export interface ThreadStore {
  /**
   * Every chat that holds all of `words`, each read as the start of a word, in its title, one message or its newest
   * notes; no probe, and nothing the factory wrote. A title hit first, then his own words, then the agent's; within
   * each the open chats first, then the newest.
   */
  find(words: readonly string[]): Promise<FoundChat[]>
  /** what the record holds that keeps the chat open, and the newest ask to close it */
  endingFacts(
    thread: number,
  ): Promise<{ facts: EndingFacts; ask: { n: number; storedAt: Date; heldWhy: string | null } | null }>
  ending(thread: number): Promise<ThreadEnding>
  /** ends the chat at `at`; `joined` for one that went on in another */
  end(
    thread: number,
    input: { at: Date; why: string; words: string | null; joined?: { into: number; moved: JoinMoved | null } },
  ): Promise<void>
  /** the plans the chat holds go to `into`, with what the pass saw of each; answers their refs */
  movePlans(from: number, into: number, at: Date, only?: readonly string[]): Promise<string[]>
  /** false: the other chat has a rhythm of its own, or this one has none */
  moveRhythm(from: number, into: number): Promise<boolean>
  /** moves messages whole, as if no agent had seen them, and the marks they carry; `origin` is kept on them */
  moveMessages(ns: readonly number[], into: number, origin: number | null): Promise<void>
  /** stores a copy of a message in another chat, the marks it carries with it */
  copyMessage(input: {
    of: ThreadMessage
    id: string
    into: number
    at: Date
    answeredAt: Date | null
  }): Promise<ThreadMessage | null>
  /**
   * Copies what was said in `from`, up to the answer to message `upTo`, into `into`: the factory's own lines stay. A copy
   * is closed, carries no way it went and leaves `from` as it is.
   */
  copyTalk(input: { from: number; into: number; upTo: number; at: Date }): Promise<void>
  /** removes a message nobody has taken yet; false: it was taken, or something of the chat points at it */
  unsay(n: number): Promise<boolean>
  /** closes a message with no answer: it went on in another chat */
  settle(n: number, at: Date): Promise<void>
  travel(ns: readonly number[]): Promise<MessageTravel[]>
  /** another home, the products it touches kept; a new product's name is dropped */
  moveHome(
    thread: number,
    product: string | null,
    exact?: { products: readonly string[]; newProduct: string | null },
  ): Promise<void>
  /** every plan a chat holds now; `thread` narrows to one */
  holdings(thread?: number): Promise<PlanHolding[]>
  sawPlan(id: string, seen: string): Promise<void>
  /** the Issues of a plan (\`<project>/<plan>\`) closed done or healed in [from, to), oldest first, without those the chat filed on a message of his */
  closedOfPlan(thread: number, ref: string, from: Date, to: Date): Promise<PlanClosed[]>
  /** the newest built or over message of each plan of a chat, the newest built message's time, and whether a built one is unanswered */
  builtNews(thread: number): Promise<BuiltNews>
  /** the chats that ended before `before` and are still ended */
  endedBefore(before: Date): Promise<number[]>
  /** an ended chat is open again */
  reopen(thread: number, at: Date): Promise<void>
  rhythm(thread: number): Promise<StoredRhythm | null>
  rhythms(): Promise<StoredRhythm[]>
  /** replaces the chat's rhythm */
  setRhythm(rhythm: Rhythm): Promise<void>
  dropRhythm(thread: number): Promise<void>
  /** takes the rhythm off a chat and keeps it with the chat until it is open again */
  shelveRhythm(thread: number): Promise<void>
  /** puts the kept rhythm back, its next look an interval after `at`; call before `reopen`, which forgets it */
  unshelveRhythm(thread: number, at: Date): Promise<void>
  /** for a chat split off another: its first message, the one it is a copy of and that one's chat; else null */
  begunFrom(thread: number): Promise<{ copy: number; original: number; source: number } | null>
  /** every message of a split chat but its copy goes back to `into`; the original stands as the copy does */
  takeBack(input: { thread: number; into: number; copy: number; original: number; at: Date }): Promise<void>
  /** the last look handled; `n` the message it stored */
  looked(thread: number, input: { slot: Date; n: number | null }): Promise<void>
  /**
   * The chats holding a plan of an Issue that shipped with an address to look at, with that address; the newest ship
   * first. Open and ended chats alike.
   */
  shownBy(): Promise<{ thread: number; look: string }[]>
  /**
   * The open chats that touch `product` in which the owner wrote, or a mark was sent, since `since`: the one written in
   * last first.
   */
  talkedIn(product: string, since: Date): Promise<number[]>
  /** whether a probe made the chat, or split it off one a probe made */
  probe(thread: number): Promise<boolean>
  /** the chat's first message; null: none */
  first(thread: number): Promise<ThreadMessage | null>
  /** whether somebody has written in it: a message, marks or a comment that is not the factory's own */
  spoken(thread: number): Promise<boolean>
  /** whether the chat has a message on a step that stands still which is unanswered or newer than `since` */
  heardStill(thread: number, since: Date): Promise<boolean>
  /** the newest version of the page; null: nobody has written one */
  notes(thread: number): Promise<ThreadNotes | null>
  /** stores the next version, on the live session and the newest message */
  addNotes(thread: number, notes: ThreadNotes & { session: number | null }): Promise<void>
  /** whether `author` wrote a version above `version` */
  wroteSince(thread: number, version: number, author: ThreadNoteAuthor): Promise<boolean>
  /** sets the title, null: the one made from the first message; answers the title that was set before */
  name(thread: number, title: string | null, by: TitleBy): Promise<string | null>
  /** the chat's own title (null: it has none) and who gave it */
  ownTitle(thread: number): Promise<{ title: string | null; by: TitleBy }>
  toldSession(thread: number): Promise<ToldSession | null>
  /** records that the session was shown this version of the notes */
  saw(session: number, version: number): Promise<void>
  /** keeps what the session was told; `whole` is the page printed to a new session, null keeps the one held */
  tell(session: number, told: { at: Date; notes: number; marks: ToldMarks; whole: string | null }): Promise<void>
  /** the newest `limit` messages that wait for nothing, oldest first */
  settled(thread: number, limit: number): Promise<ThreadMessage[]>
  /** the numbers among `ns` that are messages of the owner in this chat */
  ownMessages(thread: number, ns: readonly number[]): Promise<number[]>
  heldPlans(thread: number): Promise<HeldPlan[]>
  /** makes a chat and answers its number; null when its `madeId` is taken */
  /** the names new products have in open chats, the longest used first */
  newProducts(): Promise<string[]>
  open(input: {
    madeId: string
    newProduct?: string | null
    product: string | null
    products: string[]
    at: Date
    title?: string
    titleBy?: TitleBy
  }): Promise<number | null>
  thread(thread: number): Promise<Thread | null>
  madeBy(madeId: string): Promise<Thread | null>
  /** every chat, with the probes or without, the open ones first, the newest first in each half */
  threads(input?: { probes: boolean }): Promise<Thread[]>
  /** adds products to the ones the chat touches, at the end */
  addProducts(thread: number, products: readonly string[]): Promise<void>
  /** the chat whose agent filed this document (its `artifact new`); null: none did */
  writerOf(artifact: string): Promise<number | null>
  /** the chat that holds the plan (`<project>/<plan>`) now */
  holderOf(plan: string): Promise<number | null>
  /** the chat of the newest message posted into this conversation of Iris's; null: none */
  chatOfConversation(conversation: string): Promise<number | null>
  /** the sha256 of every picture a message of any chat names */
  namedFiles(): Promise<string[]>
  /** the message with this id and those whose id continues it after a colon, oldest first */
  family(id: string): Promise<ThreadMessage[]>
  /** replaces what a message that has not been taken says, and by which way it now came */
  retext(n: number, text: string, author: ThreadAuthor): Promise<void>
  /** takes the chat's turn to write, held until the transaction ends: the order of n is the order of commit */
  lock(thread: number): Promise<void>
  byId(id: string): Promise<ThreadMessage | null>
  get(n: number): Promise<ThreadMessage | null>
  /** stores the message; null when its id, or a second answer to one message, is taken */
  add(message: NewThreadMessage): Promise<ThreadMessage | null>
  /** whether an Issue has shipped at least once */
  hasShipped(issue: string): Promise<boolean>
  /** the Issues of a plan that shipped with a picture since then, the oldest ship first */
  shippedWithPicture(plan: string, since: Date): Promise<string[]>
  answered(n: number, at: Date): Promise<void>
  /** whether question `n` still waits: no tap answered it and he wrote nothing since */
  openQuestion(thread: number, n: number): Promise<boolean>
  /** moves the owner's read mark forward to `n`, never back and never past the chat's newest message; `at` is when he last read it */
  read(thread: number, n: number, at: Date): Promise<ThreadMarks>
  /** moves the read mark back to before the newest message of the agent's side, so the chat is new again */
  unread(thread: number): Promise<ThreadMarks>
  /** the last message he has read, 0 for none */
  readUpTo(thread: number): Promise<number>
  /** pins at `at` or unpins (null); a pinned chat keeps the time it was first pinned */
  pin(thread: number, at: Date | null): Promise<ThreadMarks>
  /** puts an ended chat away at `at`, so the rail drops it, or takes that back (null) */
  putAway(thread: number, at: Date | null): Promise<ThreadMarks>
  /** marks every unanswered message as stopped by him; answers their numbers */
  stop(thread: number, at: Date): Promise<number[]>
  /** opens the stopped messages of the chat again */
  goOn(thread: number, at: Date): Promise<void>
  /** what was said to the chat's agent and has no answer yet, oldest first */
  unanswered(thread: number): Promise<ThreadMessage[]>
  /** the owner's last message in the chat */
  newestOfOwner(thread: number): Promise<ThreadMessage | null>
  /** the newest message of the chat stored by `at` */
  newestAt(thread: number, at: Date): Promise<ThreadMessage | null>
  /** what was taken and had no answer at `at`, oldest first */
  openAt(thread: number, at: Date): Promise<ThreadMessage[]>
  /** the numbers among `ns` that are messages to the agent in this chat and had their answer at `at` */
  answeredAmong(thread: number, ns: readonly number[], at: Date): Promise<number[]>
  /**
   * Whether that closing text was stored for a stop between the two times, with no message taken between that one and
   * `at`: one taken since makes the same words another stop.
   */
  said(thread: number, sourceSha: string, stop: { from: Date; at: Date; to: Date }): Promise<boolean>
  /** writes the line on the chat's live session; false when there is none, or the line is older than what the row holds */
  heard(thread: number, line: ThreadHeard): Promise<boolean>
  /** every open chat that has an unanswered message or a live session: the runner's one look */
  due(): Promise<DueThread[]>
  /** the tier and effort he set for the chat; null: none */
  chosen(thread: number): Promise<ChatSeat | null>
  /** sets the chat's tier and effort; null: the factory's own choice */
  setChosen(thread: number, seat: ChatSeat | null): Promise<void>
  /** the choice and the live session of each of these chats */
  seats(
    threads: readonly number[],
  ): Promise<{ thread: number; chosen: ChatSeat | null; session: SeatedSession | null }[]>
  /** makes the row of a session that is about to start; the chat has no live one */
  seat(session: {
    thread: number
    key: string
    account: string
    at: Date
    tries: number
    seat: ChatSeat
    continues: boolean
  }): Promise<string>
  /** the row of a start that came to nothing is used for the next try */
  seatAgain(
    id: string,
    input: { account: string; at: Date; tries: number; seat: ChatSeat; continues: boolean },
  ): Promise<void>
  /** the newest session of the chat, ended or not */
  latest(thread: number): Promise<{
    tries: number
    startedAt: Date
    endWhy: string | null
    endedAt: Date | null
    account: string | null
    /** the transcript to go on with: of the newest session that started, when it was ended for another tier or effort */
    talk: string | null
  } | null>
  /** when the chat last had a new message or comment to the agent, or an answer */
  movedAt(thread: number): Promise<Date | null>
  /** what the screen shows now differs from what was seen */
  sawScreen(id: string, input: { screen: string; at: Date }): Promise<void>
  /** a line was typed into the session; `again`: for a message it was already pointed at */
  pointed(id: string, again: boolean): Promise<void>
  /** `continue` was sent after an API error */
  resumed(id: string, at: Date): Promise<void>
  /** Try again: the starts count from zero and the waiting messages lose their reason */
  retry(thread: number): Promise<void>
  /** the sessions that another one followed, oldest first: the changes of agent */
  renewals(thread: number): Promise<{ id: number; at: Date; why: string; account: string | null }[]>
  /** what the session that followed the ended one `id` was told; null: no such change in this chat */
  toldAfter(thread: number, id: number): Promise<{ told: string | null } | null>
  /** the written versions of the notes, newest first */
  noteVersions(thread: number, limit: number): Promise<ThreadNotes[]>
  /** the chat's live session; read under `lock` before a start */
  session(thread: number): Promise<ThreadSession | null>
  /** where the session's terminal is */
  startedIn(id: string, address: string): Promise<void>
  ended(id: string, input: { why: string; at: Date }): Promise<void>
  /** the agent was pointed at these now; what held the line back is gone */
  typed(ns: readonly number[], at: Date): Promise<void>
  /** why the line for these is not typed, null: nothing holds it now; a reason that stands is not written again */
  held(ns: readonly number[], why: string | null): Promise<void>
  /** marks the messages the agent has in hand; one taken before keeps its first time */
  taken(ns: readonly number[], at: Date): Promise<void>
  /** the newest `limit` messages below `before`, oldest first */
  page(thread: number, input: { before?: number; limit: number }): Promise<ThreadMessage[]>
  /** stores the act; the same act, target and message again is the same row. `wrong` is a number that names no message */
  act(thread: number, act: ThreadAct & { wrong: number | null }): Promise<void>
  /** the chat's acts, oldest first */
  acts(thread: number): Promise<ReadThreadAct[]>
  /** the Issues of this chat: of the plans it holds, and filed by it or a chat joined into it, or replacing those */
  chatIssues(thread: number): Promise<Set<IssueId>>
  /** the acts of one page: those of its messages `ns`, and the agent's own from `from` up to `until`; oldest first */
  pageActs(thread: number, page: { ns: readonly number[]; from?: Date; until?: Date }): Promise<ReadThreadAct[]>
  /** the wrong numbers no take has told yet, marked as told */
  tellWrong(thread: number, at: Date): Promise<number[]>
  /** the chat holds the plan from now, unless a chat already does */
  holdPlan(input: { thread: number; project: string; plan: string; at: Date }): Promise<void>
  /** what every chat filed on an answered (or stopped) message of his, one set a message */
  orders(): Promise<Order[]>
  /** by Issue, what its newest applied ship says (who sees it included) and the commit its newest live proof saw; an Issue never shipped is not in the map */
  shipsOfIssues(issues: readonly string[]): Promise<Map<string, Shipped>>
}
