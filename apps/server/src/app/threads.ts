import {
  newProductKey,
  THREAD_FILE_MAX_BYTES,
  THREAD_PAGE,
  THREAD_TAKE_MAX,
  THREAD_TEXT_MAX,
  THREAD_TITLE_CUT,
  THREAD_NOTE_VERSIONS,
  type ThreadAbout,
  type ThreadAuthor,
  type ThreadLandedBody,
  type ThreadOption,
  type ThreadTell,
  RHYTHM_IDS,
  type ThreadPoints,
  type ThreadVia,
  THREAD_NOTE_AUTHORS,
  type ThreadNoteAuthor,
  type ThreadsView,
  type ThreadTiersView,
  type ThreadHome,
  whenWords,
} from '@software-factory/contract'
import { dateIn, hostTimeZone } from '../domains/capacity/away.ts'
import type { ArtifactId, CollectionId } from '../domains/checkpoints/artifact.ts'
import type { ErrandStore } from '../domains/errands/ports.ts'
import { parseLeadKey } from '../domains/leads/names.ts'
import type { ErrandId } from '../domains/errands/errand.ts'
import type { CheckpointStore, CollectionStore } from '../domains/checkpoints/ports.ts'
import { type MarkRecord, pageOf as markPageOf } from '../domains/marks/mark.ts'
import type { MarkStore } from '../domains/marks/ports.ts'
import { chatText, hisPart } from '../domains/marks/route.ts'
import type { PlanningStore } from '../domains/planning/ports.ts'
import { planStatus } from '../domains/planning/slate.ts'
import { rightsOf, type RightsRepo } from '../domains/threads/rights.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import { replay } from '../domains/work/machine.ts'
import { takesStop } from '../domains/work/table.ts'
import { laterPlansOf } from './plan-later.ts'
import {
  ASKED_KINDS,
  ENDED_BY_AGENT,
  ENDED_BY_HIM,
  ENDED_PROBE,
  ENDED_TAKEN_BACK,
  filedBy,
  isStopped,
  JOIN_ACT,
  newProductRefusal,
  LANDED_ACT,
  MARKS_IDS,
  OWN_IDS,
  PACE_DAYS,
  paceKey,
  isTalk,
  type TitleBy,
  paceWords,
  cardId,
  pictureId,
  type ReadThreadAct,
  replyNoteId,
  sayId,
  takeCount,
  textRefusal,
  optionsRefusal,
  aboutRefusal,
  type DueThread,
  type Thread,
  type ThreadMarks,
  touched,
  type ThreadMessage,
  type ThreadNotes,
  type ThreadStore,
  type HeldPlan,
  type MessageTravel,
  type ThreadEnding,
  type FoundChat,
} from '../domains/threads/thread.ts'
import { FIND_MAX, findWords, passageOf } from '../kernel/find-words.ts'
import type { ChangeStore } from '../domains/improve/changes.ts'
import { valueOf } from '../kernel/machine-change.ts'
import { ownerChat, TALK_DAYS } from '../domains/threads/owner-chat.ts'
import {
  beganId,
  faultBegan,
  faultEnded,
  type FaultSeen,
  TRACE_IDS,
  type TraceLine,
} from '../domains/threads/traces.ts'
import { storeAnswer } from './thread-answer.ts'
import { clockWords, type Pressed } from './thread-sessions.ts'
import { type ChatSeat, type SeatedSession, tiersView } from '../domains/threads/model.ts'
import { keepPicture, keepPictureBytes, pictureName, picturePaths, type ThreadFileStore } from './thread-files.ts'
import { seatRepos } from '../domains/threads/seat.ts'
import { finish, keptBy } from './thread-ending.ts'
import { joinChats, passMessage, splitChat, undoJoin, undoSplit, holdsPlans } from './thread-moves.ts'
import { addCard } from './thread-cards.ts'
import {
  checkDecided,
  firstNotes,
  namedMessages,
  namingAsk,
  notesRefusal,
  titleRefusal,
  withHeadings,
} from '../domains/threads/notes.ts'
import { agentLines, codeLines, type Lines } from '../domains/threads/ending.ts'
import { type AgentNow, agentNow } from '../domains/threads/keep.ts'
import { END_IDS } from '../kernel/end-ids.ts'
import { ORDER_IDS } from '../domains/threads/orders.ts'
import { probeText } from '../domains/threads/probes.ts'
import { PROBE_IDS } from '../kernel/probe-ids.ts'
import { PLAN_IDS, type PlanLook } from '../domains/threads/news.ts'
import { everyWords, nextLook, type RhythmInput, rhythmOf } from '../domains/threads/rhythm.ts'
import type { Clock } from '../kernel/clock.ts'
import type { IssueId } from '../kernel/ids.ts'
import { type Key, key } from '../kernel/keys.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { idOf } from '../kernel/ids.ts'
import { productsOf } from '../read/products.ts'
import type { ProjectGroups } from '../read/project-groups.ts'
import {
  changesOf,
  marksOf,
  packetLines,
  PACKET_MESSAGES,
  renderPacket,
  type ThreadFacts,
} from '../read/thread-state.ts'
import { storedPlanName } from '../read/short-name.ts'
import { isWorkRepo, openProjectsOf } from '../read/work.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface ThreadsDeps {
  /** what a chat's agent runs on when nobody chose, and whether any account is open */
  model: {
    factory(): Promise<Result<ChatSeat, PortError>>
    account(): Promise<Result<{ account: string | null; opensAt: Date | null }, PortError>>
  }
  uow: UnitOfWork<{
    threads: ThreadStore
    marks: Pick<MarkStore, 'toChat'>
    work: Pick<WorkStore, 'history'>
    changes: Pick<ChangeStore, 'insert' | 'end'>
    checkpoints: Pick<CheckpointStore, 'artifact' | 'artifactLinks' | 'permissions'>
    errands: Pick<ErrandStore, 'errand' | 'joinsOf'>
    collections: Pick<CollectionStore, 'collection'>
    planning: Pick<
      PlanningStore,
      'projects' | 'plans' | 'planEvents' | 'planRows' | 'filedRows' | 'edges' | 'issuePlans'
    >
    reads: Parameters<typeof laterPlansOf>[0]['reads']
  }>
  clock: Clock
  /** the factory's own repo: whose product hears what concerns the whole machine */
  self?: string | undefined
  /** `FACTORY_THREADS`: the slugs of the products whose chats are on, or `all` with `-<slug>` exceptions */
  listed: readonly string[]
  /** whether this host has the checkout at a project's path; `all` leaves out a product without one. Absent: it has */
  hasCheckout?: ((repo: string) => boolean) | undefined
  /** the products file as parsed JSON (`config/products.json` with the host's overlay) */
  productsFile: () => Promise<unknown>
  /** the owner's sidebar groups (`read/project-groups.ts`); absent, every product is in Other */
  projectGroups?: (() => Promise<ProjectGroups>) | undefined
  /** the real path of a repo a request names (`adapters/git/repos.ts`); absent: it is taken as said */
  locate?: ((repo: string) => Promise<Result<string, PortError>>) | undefined
  /** one error line for a listed product that is off */
  log: (message: string) => void
  /** where the plans chats hold stand (`read/plan-news.ts`): what ending a chat reads; absent, a plan keeps its chat open */
  planLooks?: ((refs: readonly string[]) => Promise<PlanLook[]>) | undefined
  /** the pictures of messages; absent, none is taken */
  attachments?: ThreadFileStore | undefined
  /** where a picture the agent shows may lie, and how it is read; absent, none is taken */
  agentFiles?: AgentFiles | undefined
  /** a message to an agent was stored: the runner looks now and not at its next beat */
  kick?: () => void
  /** presses the stop key of a chat's agent (`app/thread-sessions.ts`); absent: no agent runs here */
  press?: (thread: number) => Promise<Result<Pressed, PortError>>
  /** what a chat's agent is told before its messages; absent, a take prints none */
  state?: {
    read(input: { inProducts: (product: string) => boolean; held: readonly HeldPlan[] }): Promise<ThreadFacts>
    /** the names in the chat's FACTORY_THREAD_DIR; null: it could not be read */
    files(thread: number): Promise<string[] | null>
    /** a reading that failed or took long, for the log */
    built(thread: number, ms: number, failed: string | null): void
    /** the Console's address the page names: FACTORY_CONSOLE_URL, else its loopback listener; null: none */
    consoleUrl: string | null
  }
}

export interface AgentFiles {
  /** the chat's own folder (FACTORY_THREAD_DIR) */
  dir(thread: number): string
  /** the factory's own project name, where a chat with no home starts */
  self: string
  /** the main checkout of a repo, where the chat's agent starts; null: none here */
  checkout(repo: string): Promise<string | null>
  /** the bytes of a file inside one of `roots` with every link followed (`adapters/shell/thread-files.ts`) */
  read(path: string, roots: readonly string[], maxBytes: number): Promise<Result<Uint8Array, string>>
}

/** How many products of his newest chats the "For" list names first. */
const USED_MAX = 4

/** Every product with a checkout here; `-<slug>` beside it leaves one out. */
const ALL = 'all'

const NO_GROUPS: ProjectGroups = { order: [], of: () => 'Other' }

/** The chats the runner looks at, and the repos of a product's slug. */
export interface ThreadDesk {
  chats: DueThread[]
  reposOf: (product: string) => readonly string[]
}

/** The page an address is on, for comparing: origin and path without a closing slash; null for no URL. */
const samePage = (url: string): string | null => {
  const page = markPageOf(url)
  return page && `${page.origin}${page.pathname.replace(/\/+$/, '')}`
}

/** A batch of sent marks, on its way to a chat. */
export interface ChatMarks {
  repo: string
  batch: string
  marks: readonly MarkRecord[]
  author: Extract<ThreadAuthor, 'owner' | 'host'>
}

/** Where a batch of marks went: the chat and the message in it. */
export interface SentToChat {
  thread: number
  message: number
}

/** A sentence a page says for him. */
export interface SayInput {
  /** absent: the chat of `conversation` */
  to?:
    | {
        thread?: number | undefined
        plan?: string | undefined
        issue?: string | undefined
        product?: string | undefined
        machine?: boolean | undefined
        /** a new chat of `product` */
        new?: boolean | undefined
      }
    | undefined
  /** how a message of Hermes or the Iris server came in */
  via?: ThreadVia | undefined
  /** the conversation of Iris's his memo was spoken in */
  conversation?: string | null | undefined
  text: string
  about?: string | undefined
  id: string
  author: Extract<ThreadAuthor, 'owner' | 'host'>
}

export interface Said {
  thread: number
  title: string
  n: number
  id: string
  /** this message began the chat */
  opened: boolean
}

/** A fault with the projects it hits, as `leave` posts it. */
export type Leaving = readonly (FaultSeen & { projects: readonly string[] })[]

/** how often the runner's look starts a reading of the chats' state */
const STATE_SWEEP_MS = 15_000
/** A reading of the state is used this long before the next is made. */
const STATE_FRESH_MS = 60_000
/** one older than this is not handed out: the take says the state is missing */
const STATE_STALE_MS = 5 * 60_000
/** how long a take waits for a reading */
const STATE_WAIT_MS = 2000

export type ThreadError =
  /** no such chat, or one that is off: one answer for both */
  | { kind: 'no_thread'; thread: number }
  /** not listed, or no project at all: one answer for both; null: none is listed */
  | { kind: 'no_product'; product: string | null }
  | { kind: 'text'; detail: string }
  /** the sender's id is another chat's message */
  | { kind: 'taken'; id: string }
  /** the id already names a message, and the call asks for another chat */
  | { kind: 'told_elsewhere'; id: string; thread: number }
  | { kind: 'unknown_message'; n: number }
  | { kind: 'unknown_renewal'; id: number }
  /** a write of the agent's, or a card, on a repo that is no project */
  | { kind: 'unknown_repo'; repo: string }
  /** a write the agent may make only on a message of his, which it did not name; `newest`: his last one here */
  | { kind: 'needs_word'; detail: string; newest: number | null }
  /** a write of the agent's on an artifact that is no Report */
  | { kind: 'not_report'; artifact: string }
  /** another wrote the notes after the version the writer read */
  | { kind: 'notes_changed'; current: ThreadNotes; yours: string }
  /** the chat may not end yet: what keeps it open */
  | { kind: 'kept'; detail: string }
  /** a split, join or pass that cannot be made */
  | { kind: 'move'; detail: string }

/** What a write of the agent concerns (`api/thread-gate.ts`); an id nothing has is the route's to refuse. */
export interface WriteRefs {
  /** repos the request names, as a path or a name */
  repos?: readonly string[]
  issues?: readonly IssueId[]
  /** Issues whose dependents the write moves or cancels: they are written too */
  movedFrom?: readonly IssueId[]
  /** artifacts that must be Reports */
  reports?: readonly ArtifactId[]
  artifacts?: readonly ArtifactId[]
  collections?: readonly CollectionId[]
  /** Errands: their own Issue and product, and every Issue that joined them */
  errands?: readonly ErrandId[]
  /** leads by session key (`lead-<n>-<attempt>`): their Issues */
  sessions?: readonly string[]
  /** plans, as `<project>/<plan>` */
  plans?: readonly string[]
  /** the owner's message the write says it follows */
  message?: number | null
  /** the write needs that message: `always`, or only for an Issue that is not the chat's own */
  onWord?: 'always' | 'unless_own'
}

/** A message of the owner in the chat, as the write that follows it may quote it. */
export interface HisMessage {
  n: number
  text: string
  at: Date
}

export interface Admitted {
  /** the products the chat gains once the write has happened */
  joins: string[]
  his: HisMessage | null
}

type Stores = Parameters<Parameters<ThreadsDeps['uow']['run']>[0]>[0]

/** The product that keeps a chat off, null when the chat is on: its home is listed and every product it touches is open. */
type OffOf = (chat: Pick<Thread, 'product' | 'products'>) => { product: string } | null

/** An act as a page gives it: whether his Stop would be taken now. */
export type Found = Omit<FoundChat, 'text'> & { passage: string }

export type PageAct = ReadThreadAct & { stops: boolean }

const withStops = (acts: ReadThreadAct[]): PageAct[] =>
  // the column holds nothing but the wait reasons the machine writes
  acts.map((act) => ({ ...act, stops: takesStop(act.state ?? '', act.wait as Parameters<typeof takesStop>[1]) }))

/** A chat with a page of its messages, oldest first, each with what it led to. */
export interface ThreadPage {
  thread: Thread
  messages: (ThreadMessage & { acts: PageAct[]; travel: MessageTravel | null })[]
  ending: ThreadEnding
  /** the acts of the agent's own idea in the time of these messages */
  own: PageAct[]
  /** the changes of agent in that time: when the one before was ended, why, and on which account it ran */
  renewals: { id: number; at: Date; why: string; account: string | null }[]
  more: boolean
  /** the plans it holds now, the longest held first */
  plans: { plan: string; name: string; outcome: string | null; since: Date }[]
  /** the chat's clock; null: it has none */
  rhythm: ReadRhythm | null
  /** what its agent is at; null: it has none */
  agent: (AgentNow & { session: string }) | null
  /** his choice of tier and effort, and what the live session holds of it */
  seat: { chosen: ChatSeat | null; session: SeatedSession | null }
  /** the last message he has read, 0 for none */
  readN: number
}

/** A chat's rhythm as a read gives it. */
export interface ReadRhythm {
  every: string
  until: string
  from: string | null
  to: string | null
  do: string
  next: Date | null
  last: Date | null
}

async function rhythmRead(store: ThreadStore, thread: number, now: Date): Promise<ReadRhythm | null> {
  const rhythm = await store.rhythm(thread)
  return (
    rhythm && {
      every: everyWords(rhythm.every),
      until: rhythm.until,
      from: rhythm.from,
      to: rhythm.to,
      do: rhythm.what,
      next: nextLook(rhythm, now, hostTimeZone()),
      last: rhythm.lastAt,
    }
  )
}

/** The starts of the ids only the server makes. */
const SERVER_IDS = [
  OWN_IDS,
  MARKS_IDS,
  PLAN_IDS,
  RHYTHM_IDS,
  END_IDS,
  PROBE_IDS,
  TRACE_IDS,
  ORDER_IDS,
  'annotation:',
  'verdict:',
]

const idRefusal = (id: string): string | null => {
  const start = SERVER_IDS.find((own) => id.startsWith(own))
  return start ? `an id that starts with ${start} is the server's own` : null
}

/** Whether a probe began the chat: only such a chat takes a probe's messages and is ended by one. */
const isProbe = (store: ThreadStore, thread: number): Promise<boolean> => store.probe(thread)

/** A document as its chat is looked for. */
export interface DocumentRef {
  id: ArtifactId
  title: string
  /** the project it is filed under, or its Issue's */
  repo: string | null
  /** `<project>/<plan>` */
  plans: readonly string[]
}

/** The id of the chat made for a document that had none; a number follows once an earlier one has ended. */
const documentChatId = (artifact: string): string => `${OWN_IDS}doc:${artifact}`

/**
 * The chat of a document, the one place that says which: the chat whose agent wrote it, else the one that holds its plan,
 * else the one made for it. An open chat goes before an ended one; null: it has none yet.
 */
async function chatOfDocument(store: ThreadStore, document: DocumentRef): Promise<Thread | null> {
  const numbers = [await store.writerOf(document.id)]
  for (const plan of document.plans) numbers.push(await store.holderOf(plan))
  const chats: Thread[] = []
  for (const number of numbers) {
    const chat = number === null ? null : await store.thread(number)
    if (chat) chats.push(chat)
  }
  for (let round = 1; ; round++) {
    const made = await store.madeBy(`${documentChatId(document.id)}${round === 1 ? '' : `:${round}`}`)
    if (!made) break
    chats.push(made)
  }
  return chats.find((chat) => chat.endedAt === null) ?? chats[0] ?? null
}

/** The stores a message about a document is written with, on the caller's transaction. */
export interface DocumentStores {
  threads: ThreadStore
  planning: Pick<PlanningStore, 'projects'>
}

/** Stores one message in the document's chat; false when the chats are off for it, or the id is there already. */
export type PostToChat = (
  stores: DocumentStores,
  document: DocumentRef,
  message: { id: string; text: string; his: boolean; at: Date },
) => Promise<boolean>

/** How a comment on a document reaches the agent of a chat (`app/checkpoints.ts`). */
export interface DocumentChats {
  /** reads the products file, so before the transaction; null when no chat is on */
  prepare(): Promise<PostToChat | null>
  /** after the commit: a message waits */
  kick(): void
}

/** The acts with each landed plan's state as the slate says it; a plan no sync has read yet has none. */
async function withPlanStates(stores: Stores, acts: ReadThreadAct[]): Promise<ReadThreadAct[]> {
  if (!acts.some((act) => act.act === LANDED_ACT)) return acts
  const known = new Set((await stores.planning.plans()).map((plan) => plan.id))
  const later = await laterPlansOf(stores)
  const events = Map.groupBy(await stores.planning.planEvents(), (event) => event.plan)
  return acts.map((act) => {
    const plan = String(act.detail.plan)
    if (act.act !== LANDED_ACT || !known.has(plan)) return act
    return { ...act, state: later.has(plan) ? 'later' : planStatus(events.get(plan) ?? []) }
  })
}

/** The plans a chat holds with what a screen names them by; a plan of a work project is in none. */
async function plansHeld(stores: Stores, thread: number): Promise<ThreadPage['plans']> {
  const held = await stores.threads.heldPlans(thread)
  if (held.length === 0) return []
  const open = openProjectsOf(await stores.planning.projects())
  const stored = new Map((await stores.planning.plans()).map((plan) => [plan.id, plan]))
  return held.flatMap(({ ref, since }) => {
    const [project = ''] = ref.split('/')
    if (isWorkRepo(project, open)) return []
    const plan = stored.get(ref)
    return [{ plan: ref, name: storedPlanName(ref, plan), outcome: plan?.outcome ?? null, since }]
  })
}

async function pageOf(
  stores: Stores,
  thread: Thread,
  { before, limit = THREAD_PAGE, now }: { before?: number; limit?: number; now: Date },
): Promise<ThreadPage> {
  const store = stores.threads
  const rows = await store.page(thread.thread, { ...(before === undefined ? {} : { before }), limit: limit + 1 })
  const messages = rows.slice(-limit)
  const more = rows.length > limit
  const travel = new Map((await store.travel(messages.map((m) => m.n))).map((one) => [one.n, one]))
  // an older page ends where the next one begins, and a page with older ones above it begins at its first message
  const from = more ? messages[0]?.storedAt : undefined
  const until = before === undefined ? undefined : (await store.get(before))?.storedAt
  const inPage = ({ at }: { at: Date }) => (!from || at >= from) && (!until || at < until)
  const read = await store.pageActs(thread.thread, {
    ns: messages.map((m) => m.n),
    ...(from ? { from } : {}),
    ...(until ? { until } : {}),
  })
  const acts = withStops(await withPlanStates(stores, read))
  const session = await store.session(thread.thread)
  const agent = agentNow(session, session ? ((await store.unanswered(thread.thread)).at(-1)?.heldWhy ?? null) : null)
  return {
    agent: agent && { session: `thread-${thread.thread}`, ...agent },
    seat: {
      chosen: await store.chosen(thread.thread),
      session: session && { seat: session.seat, transcript: session.transcript },
    },
    thread,
    ending: await store.ending(thread.thread),
    messages: messages.map((message) => ({
      ...message,
      acts: acts.filter((act) => act.message === message.n),
      travel: travel.get(message.n) ?? null,
    })),
    own: acts.filter((act) => act.message === null),
    renewals: (await store.renewals(thread.thread)).filter(inPage),
    more,
    readN: await store.readUpTo(thread.thread),
    plans: await plansHeld(stores, thread.thread),
    rhythm: await rhythmRead(store, thread.thread, now),
  }
}

/** The act of `factory artifact new`, as the agent of a chat makes it. */
const PUBLISH_ACT = 'artifact.new'

/** What a show answers: the message it added, else the one the chat had. */
async function putMessage(
  store: ThreadStore,
  added: ThreadMessage | null,
  id: string,
): Promise<Result<{ thread: number; n: number; stored: boolean }, ThreadError>> {
  const message = added ?? (await store.byId(id))
  return message ? ok({ thread: message.thread, n: message.n, stored: added !== null }) : err({ kind: 'taken', id })
}

/** Why a tapped answer is not stored; null when it is. A question is answered once, with words it gave, by him. */
async function answersRefusal(
  store: ThreadStore,
  thread: number,
  { answers, text, author }: { answers: number; text: string; author: ThreadAuthor },
): Promise<ThreadError | null> {
  if (author !== 'owner' && author !== 'probe') return { kind: 'text', detail: 'only the owner answers a question' }
  const question = await store.get(answers)
  if (question?.thread !== thread) return { kind: 'unknown_message', n: answers }
  if (!question.options?.some((option) => option.answer === text))
    return { kind: 'text', detail: `message ${answers} gives no such answer` }
  return (await store.openQuestion(thread, answers))
    ? null
    : { kind: 'move', detail: `question ${answers} is closed already` }
}

/** The chats `number` went on through, itself first; the last is where its messages go now. */
async function goesOn(store: ThreadStore, number: number): Promise<number[]> {
  if ((await store.thread(number)) === null) return [number]
  const { joinedInto } = await store.ending(number)
  return joinedInto === null ? [number] : [number, ...(await goesOn(store, joinedInto))]
}

/**
 * The chats `number` went on through, every link locked as it stands: a join or an undo of any of them needs its lock,
 * so the chain is read again under the locks and taken again if it moved.
 */
async function landing(store: ThreadStore, number: number): Promise<number[]> {
  for (;;) {
    const chain = await goesOn(store, number)
    for (const one of [...chain].toSorted((a, b) => a - b)) await store.lock(one)
    if ((await goesOn(store, number)).join() === chain.join()) return chain
  }
}

const DAY_MS = 86_400_000

/** The number as a message of the owner in this chat, else null and the number kept to be told. */
async function followed(store: ThreadStore, thread: number, given: number | null) {
  if (given === null) return { message: null, wrong: null }
  const message = await store.get(given)
  // a probe's message stands for his, so a probe can see what a chat is told about what it filed
  return message?.thread === thread && (message.author === 'owner' || message.author === 'probe')
    ? { message: given, wrong: null }
    : { message: null, wrong: given }
}

/** One entry a day in the record of changes, never a line in the chat, once its Issues and plan rows are far past its days before. */
async function recordPace(
  { threads: store, changes }: { threads: ThreadStore; changes: Pick<ChangeStore, 'insert' | 'end'> },
  thread: number,
  at: Date,
): Promise<void> {
  const zone = hostTimeZone()
  const byDay = new Map<string, number>()
  for (const act of await store.acts(thread)) {
    const day = dateIn(act.at, zone)
    byDay.set(day, (byDay.get(day) ?? 0) + filedBy(act))
  }
  const today = dateIn(at, zone)
  const before = Array.from({ length: PACE_DAYS }, (_, i) => dateIn(new Date(at.getTime() - (i + 1) * DAY_MS), zone))
  const filed = byDay.get(today) ?? 0
  const what = paceWords(thread, filed, Math.max(0, ...before.map((day) => byDay.get(day) ?? 0)))
  if (what === null) return
  const key = paceKey(thread, today)
  const added = await changes.insert({
    key,
    at,
    what,
    project: null,
    issue: null,
    ref: null,
    by: 'the factory',
    figure: 'Issues and plan rows of one chat in a day',
    limit: null,
    before: valueOf(String(filed)),
    source: 'chat pace',
  })
  // nothing was changed and nothing is to judge: no pass of a manager is to weigh it
  if (added) await changes.end(key, at, 'never measured')
}

type Written = (ThreadNotes & { note: string | null }) | { newer: ThreadNotes }

/** The page as it stands: the newest version, else the one its first message makes (version 0). */
async function notesOf(store: ThreadStore, thread: Thread): Promise<ThreadNotes> {
  const stored = await store.notes(thread.thread)
  if (stored) return stored
  // a talk's notes are what the agent wrote down to remember, with no headings and nothing made up for it
  if (isTalk(thread)) return { version: 0, text: '', author: 'factory', at: thread.madeAt }
  const opening = (await store.first(thread.thread))?.text ?? ''
  return { version: 0, text: firstNotes(opening), author: 'factory', at: thread.madeAt }
}

/** What a take prints before the messages, and what the session is then held to know. */
async function statePage(
  store: ThreadStore,
  thread: Thread,
  input: {
    facts: ThreadFacts | null
    files: string[] | null
    chats: Thread[]
    /** a message is handed out a second time: the page is printed whole */
    again: boolean
    agent: boolean
    at: Date
    consoleUrl: string | null
  },
): Promise<{ state: string; ask: string | null }> {
  const { facts, at } = input
  const notes = await notesOf(store, thread)
  const acted = (await store.acts(thread.thread)).filter((act) => act.at.getTime() > notes.at.getTime()).length
  const session = input.agent ? await store.toldSession(thread.thread) : null
  const told = session?.told ?? null
  const whole = told === null || input.again || (session?.contextAt ?? told.at) > told.at
  const his = await store.wroteSince(thread.thread, told?.notes ?? 0, 'owner')
  const lines = packetLines({
    facts,
    chats: input.chats,
    settled: await store.settled(thread.thread, PACKET_MESSAGES),
    files: input.files,
  })
  const read = facts ? `read ${whenWords(facts.at)}` : 'the state of its plans is missing now (take again in a minute)'
  const fresh =
    thread.newProduct === null
      ? ''
      : ` This chat is for a new product, "${thread.newProduct}": it has no repo yet; follow config/thread/new-product.md.`
  const ask = namingAsk(await store.ownTitle(thread.thread), thread)
  const consoleAt = input.consoleUrl ? ` The Console answers at ${input.consoleUrl.replace(/\/+$/, '')}.` : ''
  const head = [
    `State of chat ${thread.thread}, ${read}. Not in it: Reports he has not read (factory read open-for-you), closed Issues and counts (factory read project-page <project>), deploys, code.${consoleAt}${fresh}`,
  ]
  const since = acted === 0 ? '' : `, ${acted} ${acted === 1 ? 'act' : 'acts'} since`
  const written = `written ${whenWords(notes.at, { now: at })}${since}`
  const page = `${his ? 'he changed the notes\n' : ''}The notes of this chat (version ${notes.version}, ${written}):\n${notes.text}`
  let text: string
  let marks = marksOf(lines)
  if (whole) text = renderPacket({ head, notes: page, lines })
  else {
    const since = changesOf(lines, told.marks, facts !== null)
    marks = since.marks
    const notesLine = notes.version > told.notes && notes.author !== 'thread' ? page : null
    const nothing = notesLine === null && since.changed.length === 0 && since.gone.length === 0
    text = renderPacket({
      head: [`${head[0]} ${nothing ? 'No change since' : 'Below: only what changed since'} your last take.`],
      notes: notesLine,
      lines: since.changed,
      gone: since.gone,
    })
  }
  // shown with its state or without: what the agent writes next starts from it
  if (session) await store.saw(session.id, notes.version)
  // a page without its state is not what it was told: the next take of a new session prints it whole
  if (session && (facts || !whole))
    await store.tell(session.id, { at, notes: notes.version, marks, whole: whole ? text : null })
  return { state: text, ask }
}

/**
 * The name a chat is begun with when no product has it: refused when one does, in the spelling of the chat that had it
 * first. A new product stands alone, so `products` is empty beside it.
 */
async function newNameFor(
  store: ThreadStore,
  input: { name: string; products: readonly string[]; nameTaken: (name: string) => string | null },
): Promise<Result<string, ThreadError>> {
  const fresh = input.name.trim()
  if (input.products.length > 0) return err({ kind: 'text', detail: 'name a new product or existing ones, not both' })
  const refusal = newProductRefusal(fresh) ?? input.nameTaken(fresh)
  if (refusal !== null) return err({ kind: 'text', detail: refusal })
  // one product, one name
  const key = newProductKey(fresh)
  return ok((await store.newProducts()).find((name) => newProductKey(name) === key) ?? fresh)
}

/** The chats: what is stored and read, and which of them are on. */
export function threads(deps: ThreadsDeps) {
  const {
    uow,
    clock,
    self,
    listed,
    productsFile,
    projectGroups,
    locate,
    log,
    kick,
    press,
    state,
    planLooks,
    hasCheckout,
    attachments,
    agentFiles,
  } = deps
  const all = listed.includes(ALL)
  const except = new Set(listed.flatMap((entry) => (entry.startsWith('-') ? [entry.slice(1)] : [])))
  /** the listed slugs, without `all` and its exceptions */
  const named = listed.filter((entry) => entry !== ALL && !entry.startsWith('-'))

  /** Why a message's pictures are not taken: one the server does not hold. Looked up before the transaction. */
  const filesRefusal = async (shas: readonly string[]): Promise<ThreadError | null> => {
    for (const sha of shas) {
      if (!attachments || !(await pictureName(attachments, sha)))
        return { kind: 'text', detail: `no picture ${sha}: upload it first (POST /v1/threads/files)` }
    }
    return null
  }
  /** the listed products already told off, so a reason is logged once and not once a poll */
  const told = new Set<string>()

  /** the products by slug: their repos, and why no chat may touch one now (null when one may) */
  const productsNow = async (
    planning: DocumentStores['planning'],
    file: unknown,
    groups: ProjectGroups = NO_GROUPS,
  ) => {
    const stored = await planning.projects()
    const open = openProjectsOf(stored)
    const projects = stored.map((p) => ({ name: p.name, repo: p.repo, work: isWorkRepo(p.name, open) }))
    const products = productsOf(file, groups, projects)
    const reposBySlug = new Map<string, Set<string>>()
    const names = new Map<string, string>()
    /** the products whose slug an earlier one has: they are off. The products file's come first, in its order */
    const shadowed: { slug: string; name: string }[] = []
    for (const name of new Set([...products.names, ...projects.map((p) => products.productOf(p.name))])) {
      const slug = products.keyOf(name)
      if (names.has(slug)) shadowed.push({ slug, name })
      else {
        names.set(slug, name)
        reposBySlug.set(slug, new Set(products.reposOf(name)))
      }
    }
    const offWhy = (slug: string): string | null => (reposBySlug.has(slug) ? null : 'no project has it')
    /** a repo as the rights rule reads it: by its project's name, its path or a folder below it */
    const rightsRepo = (repo: string): RightsRepo => {
      const project = stored.find((p) => p.name === repo || p.repo === repo || repo.startsWith(`${p.repo}/`))
      const product = products.productOf(project?.name ?? repo)
      return { repo, known: project !== undefined, product: products.keyOf(product) }
    }
    const nameOf = (slug: string): string => names.get(slug) ?? slug
    /** the product that has this name, as its own or as one of its repos'; null when nobody has it */
    const holderOf = (name: string): string | null => {
      const key = newProductKey(name)
      const holder = [...reposBySlug].find(([slug, repos]) =>
        [slug, nameOf(slug), ...repos].some((word) => newProductKey(word) === key),
      )
      return holder?.[0] ?? null
    }
    /** why a name cannot begin a new product; null when nobody has it */
    const nameTaken = (name: string): string | null => {
      const holder = holderOf(name)
      return holder === null ? null : `${nameOf(holder)} has the name ${name} already: begin the chat for it`
    }
    const checkedOut = (slug: string): boolean => {
      // the repo the chat's agent starts in is the product's first
      const [first] = reposBySlug.get(slug) ?? []
      const path = stored.find((p) => p.name === first)?.repo
      return path !== undefined && (hasCheckout?.(path) ?? true)
    }
    /** whether the setting has this product's chats on; a chat also needs `offWhy` to be null */
    const isListed = (slug: string): boolean =>
      all ? !except.has(slug) && offWhy(slug) === null && checkedOut(slug) : listed.includes(slug)
    return {
      isListed,
      /** the slugs whose chats the setting has on */
      listedSlugs: (): readonly string[] => (all ? [...names.keys()].filter(isListed) : named),
      shadowed: shadowed.map((one) => ({ ...one, first: nameOf(one.slug) })),
      reposOf: (slug: string): readonly string[] => [...(reposBySlug.get(slug) ?? [])],
      nameOf,
      holderOf,
      nameTaken,
      offWhy,
      rightsRepo,
      /** the product's group and its repos by name, as a chat's "For" lists it */
      listing: (slug: string) => ({
        product: slug,
        name: nameOf(slug),
        group: products.groupOf(nameOf(slug)),
        repos: [...(reposBySlug.get(slug) ?? [])],
      }),
    }
  }

  /** The `ref` as it is stored, or why the chat may show no card of it: a card only for what he can open. */
  const openable = async (
    { checkpoints, work, threads: store }: Stores,
    ref: string,
    rightsRepo: (repo: string) => RightsRepo,
  ): Promise<Result<string, ThreadError>> => {
    const artifact = idOf('artifact', ref)
    const issue = artifact ? null : idOf('issue', ref)
    let repo: string | null | undefined
    if (artifact) {
      const found = await checkpoints.artifact(artifact)
      if (!found) return err({ kind: 'text', detail: `there is no ${ref}` })
      if (found.retiredAt) return err({ kind: 'text', detail: `${ref} is retired` })
      repo = found.repo ?? found.issueRepo
    } else if (issue) {
      const history = await work.history(issue)
      if (!history) return err({ kind: 'text', detail: `there is no ${ref}` })
      if (!(await store.hasShipped(issue))) return err({ kind: 'text', detail: `${ref} has not shipped` })
      repo = replay(issue, history).repo
    } else return err({ kind: 'text', detail: `${ref} is no file, artifact_<n> or issue_<n>` })
    const home = repo ? rightsRepo(repo) : null
    if (home && !home.known) return err({ kind: 'unknown_repo', repo: home.repo })
    return ok(artifact ?? issue ?? ref)
  }

  /** The file is read and kept outside every transaction, then named by the message. */
  const showPicture = async (
    number: number,
    file: string,
    title: string,
  ): Promise<Result<{ thread: number; n: number; stored: boolean }, ThreadError | PortError>> => {
    if (title.trim() === '') return err({ kind: 'text', detail: 'give the picture a title (--title)' })
    if (!attachments || !agentFiles) return err(portError('gone', 'no picture store'))
    const roots = await run<string[]>(async (store, offOf, _stores, reposOf) => {
      const chat = await store.thread(number)
      if (chat === null || offOf(chat) || chat.endedAt !== null) return err({ kind: 'no_thread', thread: number })
      return ok([seatRepos(chat, reposOf, agentFiles.self).home])
    })
    if (!roots.ok) return roots
    const [home = agentFiles.self] = roots.value
    const checkout = await agentFiles.checkout(home)
    const read = await agentFiles.read(
      file,
      [agentFiles.dir(number), ...(checkout === null ? [] : [checkout])],
      THREAD_FILE_MAX_BYTES,
    )
    if (!read.ok) return err({ kind: 'text', detail: read.error })
    const kept = await keepPictureBytes(attachments, read.value)
    if (!kept.ok) return kept
    return inOpenThread(number, async (store) => {
      await store.lock(number)
      const id = pictureId(number, kept.value.sha, title)
      const added = await store.add({
        id,
        thread: number,
        plan: null,
        author: 'thread',
        kind: 'news',
        to: null,
        text: title.trim(),
        files: [kept.value.sha],
        at: clock.now(),
      })
      return putMessage(store, added, id)
    })
  }

  const post =
    (file: unknown): PostToChat =>
    async ({ planning, threads: store }, document, message) => {
      if (document.repo === null) return false
      const { offWhy, rightsRepo, isListed } = await productsNow(planning, file)
      const home = rightsRepo(document.repo)
      if (!home.known) return false
      const on = (chat: Pick<Thread, 'product' | 'products'>) =>
        (chat.product === null || isListed(chat.product)) && chat.products.every((slug) => offWhy(slug) === null)
      let chat = await chatOfDocument(store, document)
      // a chat joined into another is answered by the chat it went on in
      if (chat && chat.endedAt !== null) {
        const landed = (await landing(store, chat.thread)).at(-1) ?? chat.thread
        if (landed !== chat.thread) chat = await store.thread(landed)
      }
      if (chat && !on(chat)) return false
      // his comment opens the chat of the document again, as any message of his does
      if (chat && chat.endedAt !== null && message.his && isListed(home.product)) {
        await store.lock(chat.thread)
        await store.reopen(chat.thread, message.at)
        chat = await store.thread(chat.thread)
      }
      if (chat?.endedAt !== null) {
        if (!isListed(home.product)) return false
        const opening = { product: home.product, products: [home.product], at: message.at }
        const title = Array.from(document.title).slice(0, THREAD_TITLE_CUT).join('').toWellFormed()
        let number: number | null = null
        for (let round = 1; number === null; round++) {
          const madeId = `${documentChatId(document.id)}${round === 1 ? '' : `:${round}`}`
          number = await store.open({ ...opening, madeId, title })
          if (number !== null) break
          const made = await store.madeBy(madeId)
          if (made?.endedAt === null) number = made.thread
        }
        chat = await store.thread(number)
        if (!chat) return false
      }
      await store.lock(chat.thread)
      const added = await store.add({
        id: message.id,
        thread: chat.thread,
        plan: document.plans[0] ?? null,
        author: message.his ? 'owner' : 'host',
        kind: 'comment',
        to: null,
        text: message.text,
        at: message.at,
      })
      return added !== null
    }

  /** Runs with the products as they are now: `offOf` names the first thing that keeps a chat off, null when it is on. */
  const run = async <T, E = ThreadError>(
    work: (
      store: ThreadStore,
      offOf: OffOf,
      stores: Stores,
      reposOf: ThreadDesk['reposOf'],
      rightsRepo: (repo: string) => RightsRepo,
      /** the products whose chats the setting has on, `all` resolved */
      listedSlugs: () => readonly string[],
      nameTaken: (name: string) => string | null,
      holderOf: (name: string) => string | null,
    ) => Promise<Result<T, E>>,
  ): Promise<Result<T, E | PortError>> => {
    const file = await productsFile()
    return uow.run<T, E>(async (stores) => {
      const { planning, threads: store } = stores
      const { offWhy, reposOf, rightsRepo, isListed, listedSlugs, shadowed, nameTaken, holderOf } = await productsNow(
        planning,
        file,
      )
      for (const product of named) {
        const why = offWhy(product)
        if (why === null) told.delete(product)
        else if (!told.has(product)) {
          log(`the chats of ${product} (FACTORY_THREADS) are off: ${why}`)
          told.add(product)
        }
      }
      for (const { slug, name, first } of shadowed) {
        // keyed apart from the listed slugs: the loop above forgets a slug that is on
        const key = `shadowed:${name}`
        if (!isListed(slug) || told.has(key)) continue
        log(`the chats of ${name} (FACTORY_THREADS) are off: ${first} has the name ${slug}`)
        told.add(key)
      }
      const offOf: OffOf = ({ product, products }) => {
        if (product !== null && !isListed(product)) return { product }
        const off = products.find((slug) => offWhy(slug) !== null)
        return off === undefined ? null : { product: off }
      }
      return work(store, offOf, stores, reposOf, rightsRepo, listedSlugs, nameTaken, holderOf)
    })
  }

  /** Hands the result on, and tells the runner when a message was stored. */
  const kicked = <T, E>(result: Result<T, E>): Result<T, E> => {
    if (result.ok) kick?.()
    return result
  }

  /** Runs on one chat that is on. */
  const inThread = async <T>(
    number: number,
    work: (
      store: ThreadStore,
      thread: Thread,
      stores: Stores,
      rightsRepo: (repo: string) => RightsRepo,
      offOf: OffOf,
      nameTaken: (name: string) => string | null,
    ) => Promise<Result<T, ThreadError>>,
  ): Promise<Result<T, ThreadError | PortError>> => {
    if (listed.length === 0) return err({ kind: 'no_thread', thread: number })
    return run<T>(async (store, offOf, stores, _reposOf, rightsRepo, _listedSlugs, nameTaken) => {
      const thread = await store.thread(number)
      return thread === null || offOf(thread)
        ? err({ kind: 'no_thread', thread: number })
        : work(store, thread, stores, rightsRepo, offOf, nameTaken)
    })
  }

  /** Runs on one chat that is on and has not ended: what its agent may write. */
  const inOpenThread = <T>(
    number: number,
    work: (store: ThreadStore, chat: Thread, stores: Stores) => Promise<Result<T, ThreadError>>,
  ) =>
    inThread<T>(number, async (store, thread, stores) =>
      thread.endedAt === null ? work(store, thread, stores) : err({ kind: 'no_thread', thread: number }),
    )

  /**
   * Stop: the open messages are stored as stopped first, so nothing points at them again, then the stop key is pressed
   * outside every transaction. With nothing open and no turn running it changes nothing.
   */
  const stop = async (
    number: number,
  ): Promise<Result<Pressed & { thread: number; stopped: number[] }, ThreadError | PortError>> => {
    const stored = await inThread<number[]>(number, async (store) => {
      await store.lock(number)
      return ok(await store.stop(number, clock.now()))
    })
    if (!stored.ok) return stored
    const pressed = press ? await press(number) : ok<Pressed>({ agent: 'none', running: { helpers: 0, commands: 0 } })
    return pressed.ok ? ok({ thread: number, stopped: stored.value, ...pressed.value }) : pressed
  }

  /** Runs with a second chat that is on, both locked, the lower number first so two moves never wait on each other. */
  const both = async <T>(
    { store, offOf }: { store: ThreadStore; offOf: OffOf },
    number: number,
    other: number,
    work: (other: Thread) => Promise<Result<T, ThreadError>>,
  ): Promise<Result<T, ThreadError>> => {
    for (const one of [number, other].toSorted((a, b) => a - b)) await store.lock(one)
    const thread = await store.thread(other)
    return thread === null || offOf(thread) ? err({ kind: 'no_thread', thread: other }) : work(thread)
  }

  /** Whether every Issue named is the chat's own (`chatIssues`). */
  const ownsAll = async (store: ThreadStore, number: number, ids: readonly IssueId[] = []): Promise<boolean> => {
    if (ids.length === 0) return false
    const own = await store.chatIssues(number)
    return ids.every((id) => own.has(id))
  }

  /** Every repo a write concerns, or why it is refused whatever the repo. */
  const reposOfWrite = async (stores: Stores, refs: WriteRefs): Promise<Result<string[], ThreadError>> => {
    const { work, planning, checkpoints, collections } = stores
    const repos = [...(refs.repos ?? [])]
    const issues = new Set(refs.issues)
    // a plan reaches every repo its rows name by `repo:` and every repo one of its Issues was filed in
    const plans = new Set(refs.plans)
    for (const id of plans) {
      const [project = id, plan] = id.split('/')
      repos.push(project)
      for (const row of await planning.planRows(project, plan)) {
        const target = (row.head as { repo?: unknown } | null)?.repo
        if (typeof target === 'string') repos.push(target)
      }
    }
    if (plans.size > 0) {
      for (const [issue, plan] of await planning.issuePlans()) if (plans.has(plan)) issues.add(issue)
    }
    for (const session of refs.sessions ?? []) {
      // a key that names no lead is the route's to refuse
      const lead = parseLeadKey(session)
      if (lead) issues.add(lead.issue)
    }
    for (const id of refs.errands ?? []) {
      const errand = await stores.errands.errand(id)
      // an Errand that does not exist is the route's to refuse
      if (!errand) continue
      const repo = await checkpoints.permissions.errandRepo(id)
      if (repo) repos.push(repo)
      const plan = await checkpoints.permissions.errandPlan(id)
      if (plan) repos.push(plan.split('/')[0] ?? plan)
      if (errand.issueId) issues.add(errand.issueId)
      for (const join of await stores.errands.joinsOf(id)) issues.add(join.issueId)
    }
    for (const issue of refs.movedFrom ?? []) {
      for (const edge of await planning.edges()) if (edge.after === issue) issues.add(edge.issue)
    }
    const artifacts = new Set(refs.artifacts)
    for (const id of refs.collections ?? []) {
      const repo = (await collections.collection(id))?.repo
      if (repo) repos.push(repo)
    }
    for (const id of refs.reports ?? []) {
      const artifact = await checkpoints.artifact(id)
      if (artifact && artifact.kind !== 'report') return err({ kind: 'not_report', artifact: id })
      artifacts.add(id)
    }
    for (const id of artifacts) {
      const artifact = await checkpoints.artifact(id)
      const repo = artifact?.repo ?? artifact?.issueRepo
      if (repo) repos.push(repo)
    }
    if (artifacts.size > 0) {
      for (const linked of (await checkpoints.artifactLinks([...artifacts])).values()) {
        for (const issue of linked) issues.add(issue)
      }
    }
    for (const issue of issues) {
      const history = await work.history(issue)
      if (history) repos.push(replay(issue, history).repo)
    }
    return ok(repos)
  }

  /** the newest reading of each chat's state, and the readings under way */
  const readings = new Map<number, ThreadFacts>()
  const reading = new Map<number, Promise<void>>()

  /** Reads one chat's state, outside every transaction; a second caller joins the reading under way. */
  const build = (number: number): Promise<void> => {
    if (!state) return Promise.resolve()
    const under = reading.get(number)
    if (under) return under
    const started = performance.now()
    const run = (async () => {
      let failed: string | null = null
      try {
        const chat = await inThread(number, async (store, thread) =>
          ok({ products: thread.products, held: await store.heldPlans(number) }),
        )
        if (!chat.ok) failed = chat.error.kind
        else {
          const mine = new Set(chat.value.products)
          const listed = productsOf(await productsFile(), NO_GROUPS, [])
          const inProducts = (product: string): boolean => mine.has(listed.keyOf(product))
          readings.set(number, await state.read({ inProducts, held: chat.value.held }))
        }
      } catch (error) {
        failed = error instanceof Error ? error.message : String(error)
      } finally {
        reading.delete(number)
        state.built(number, performance.now() - started, failed)
      }
    })()
    reading.set(number, run)
    return run
  }

  /** when each chat's state was last asked for by `refresh` */
  const tried = new Map<number, number>()

  const age = (number: number): number => {
    const at = readings.get(number)?.at
    return at ? clock.now().getTime() - at.getTime() : Number.POSITIVE_INFINITY
  }

  /** The state for one take: a fresh reading, else one made within `STATE_WAIT_MS`, else a young one, else none. */
  const stateOfChat = async (number: number): Promise<ThreadFacts | null> => {
    if (!state || listed.length === 0) return null
    if (age(number) >= STATE_FRESH_MS) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([build(number), new Promise<void>((done) => (timer = setTimeout(done, STATE_WAIT_MS)))])
      clearTimeout(timer)
    }
    return age(number) < STATE_STALE_MS ? (readings.get(number) ?? null) : null
  }

  let sweptAt = 0
  /** starts a `refresh` beside the runner's look, at most every `STATE_SWEEP_MS`; no look waits for it */
  const sweep = (): void => {
    const at = clock.now().getTime()
    if (!state || at - sweptAt < STATE_SWEEP_MS) return
    sweptAt = at
    void refresh()
  }

  /** reads the state of every chat that is on with an open message or a live session, at most once a minute each */
  const refresh = async (): Promise<void> => {
    if (!state || listed.length === 0) return
    const due = await run(async (store, offOf) => ok((await store.due()).filter((chat) => offOf(chat) === null)))
    if (!due.ok) return
    for (const { thread } of due.value) {
      // a reading that failed leaves none behind: the attempt is what keeps the next a minute away
      const at = clock.now().getTime()
      if (at - (tried.get(thread) ?? 0) < STATE_FRESH_MS) continue
      tried.set(thread, at)
      if (age(thread) >= STATE_FRESH_MS) await build(thread)
    }
  }

  const documents: DocumentChats = {
    prepare: async () => (listed.length === 0 ? null : post(await productsFile())),
    kick: () => kick?.(),
  }

  /**
   * The open chat an act or a trace belongs to (`domains/threads/owner-chat.ts`); null: none, or none that is on.
   * `machine`: what concerns the whole factory, whose chats with a rhythm come first.
   */
  async function findChat(
    store: ThreadStore,
    offOf: OffOf,
    { holder, product, machine }: { holder: number | null; product: string; machine?: boolean | undefined },
  ): Promise<number | null> {
    const openChat = async (number: number): Promise<Thread | null> => {
      const chat = await store.thread(number)
      return chat !== null && chat.endedAt === null && !offOf(chat) ? chat : null
    }
    const open = async (numbers: readonly number[]): Promise<number[]> => {
      const found: number[] = []
      for (const number of numbers) if (await openChat(number)) found.push(number)
      return found
    }
    const rhythm: Thread[] = []
    if (machine) {
      for (const one of await store.rhythms()) {
        const chat = await openChat(one.thread)
        if (chat?.product === product) rhythm.push(chat)
      }
    }
    const since = new Date(clock.now().getTime() - TALK_DAYS * DAY_MS)
    return ownerChat({
      holder: holder !== null && (await openChat(holder)) ? holder : null,
      rhythm: rhythm.toSorted((a, b) => b.madeAt.getTime() - a.madeAt.getTime()).map((chat) => chat.thread),
      talked: await open(await store.talkedIn(product, since)),
    })
  }

  /**
   * The open chat a page's marks belong to, the first that fits: the one that holds the plan of the Issue whose ship
   * carries the page's address, else the one of the product written in last within MARKS_TALK_DAYS; null: none.
   */
  async function chatOfPage(store: ThreadStore, offOf: OffOf, product: string, url: string): Promise<number | null> {
    const page = samePage(url)
    let holder: number | null = null
    for (const shown of await store.shownBy()) {
      if (samePage(shown.look) !== page) continue
      const chat = await store.thread(shown.thread)
      if (chat?.endedAt !== null || offOf(chat)) continue
      holder = shown.thread
      break
    }
    return findChat(store, offOf, { holder, product })
  }

  const chatsOn = async (which: { probes: boolean }): Promise<Result<Thread[], ThreadError | PortError>> => {
    if (listed.length === 0) return ok([])
    return run<Thread[]>(async (store, offOf) => ok((await store.threads(which)).filter((thread) => !offOf(thread))))
  }

  /** sets the tier and effort the chat answers with from his next message; null: the factory's own choice */
  const setSeat = (number: number, seat: ChatSeat | null) =>
    inOpenThread<ThreadPage['seat']>(number, async (store) => {
      await store.lock(number)
      await store.setChosen(number, seat)
      const session = await store.session(number)
      return ok({ chosen: seat, session: session && { seat: session.seat, transcript: session.transcript } })
    })

  return {
    documents,

    /** The chat a document belongs to (`chatOfDocument`), for the way back from its page; null: none that is on. */
    chatOf: (document: DocumentRef) =>
      run<{ thread: number; title: string } | null>(async (store, offOf, _stores, _reposOf, rightsRepo) => {
        if (document.repo === null) return ok(null)
        const home = rightsRepo(document.repo)
        if (!home.known) return ok(null)
        const chat = await chatOfDocument(store, document)
        return ok(chat && !offOf(chat) ? { thread: chat.thread, title: chat.title } : null)
      }),

    /**
     * His sentence from a page, into the chat it belongs to (`findChat`), else a new chat of the product. The same id
     * again answers the stored message, so a double click is one.
     */
    said: async ({
      to,
      text,
      about,
      id,
      author,
      via,
      conversation,
    }: SayInput): Promise<Result<Said, ThreadError | PortError>> => {
      if (listed.length === 0) return err({ kind: 'no_product', product: null })
      const done = await run<Said>(async (store, offOf, stores, _reposOf, rightsRepo) => {
        const refusal = idRefusal(id) ?? textRefusal(text)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        const answer = async (message: ThreadMessage): Promise<Result<Said, ThreadError>> => {
          const chat = await store.thread(message.thread)
          if (!chat || offOf(chat)) return err({ kind: 'taken', id })
          const opened = (await store.madeBy(id))?.thread === chat.thread
          return ok({ thread: chat.thread, title: chat.title, n: message.n, id, opened })
        }
        const slugOf = (repo: string): string => {
          // `to.product` may be the slug itself, which is no project's name
          if (repo === to?.product && !offOf({ product: repo, products: [repo] })) return repo
          return rightsRepo(repo).product ?? repo
        }
        /** The repo and plan `to` names, by itself or through its Issue. */
        const aimed = async (): Promise<Result<{ repo: string | null; plan: string | null }, ThreadError>> => {
          let repo = to?.product ?? null
          let plan = to?.plan ?? null
          if (to?.issue !== undefined) {
            const issue = `issue_${to.issue.replace(/^issue_/, '')}` as IssueId
            const history = await stores.work.history(issue)
            if (!history) return err({ kind: 'text', detail: `there is no Issue ${to.issue}` })
            repo ??= replay(issue, history).repo
            plan ??= (await stores.planning.issuePlans()).get(issue) ?? null
          }
          repo ??= plan?.split('/')[0] ?? (to?.machine ? (self ?? null) : null)
          return ok({ repo, plan })
        }
        /** whether a repeated call asks for another chat than the one that has the message */
        const elsewhere = async (message: ThreadMessage): Promise<boolean> => {
          if (to === undefined) return false
          const home = (await landing(store, message.thread)).at(-1) ?? message.thread
          const isHome = async (thread: number) => ((await landing(store, thread)).at(-1) ?? thread) === home
          if (to.thread !== undefined) return !(await isHome(to.thread))
          if (to.new) return (await store.madeBy(id)) === null
          const named = await aimed()
          if (!named.ok) return true
          const { repo, plan } = named.value
          const holder = plan === null ? null : await store.holderOf(plan)
          // only an open holder takes a first send, so only an open one decides a repeat
          const held = holder === null ? null : await store.thread(holder)
          if (held !== null && held.endedAt === null && !offOf(held)) return !(await isHome(held.thread))
          if (repo === null) return false
          const chat = await store.thread(home)
          const product = slugOf(repo)
          return chat?.product !== product && !chat?.products.includes(product)
        }
        const known = await store.byId(id)
        // the console's ids are random: only Hermes and the Iris server, whose ids are a memo's, can name one for a second chat
        if (known && via && (await elsewhere(known))) return err({ kind: 'told_elsewhere', id, thread: known.thread })
        if (known) return answer(known)

        const toNew = to?.new === true
        let number = to?.thread ?? null
        let plan = to?.plan ?? null
        let product: string | null = null
        if (to === undefined) {
          number = conversation ? await store.chatOfConversation(conversation) : null
          if (number === null) return err({ kind: 'text', detail: 'name `to`: no chat is known for this conversation' })
        } else if (number === null) {
          const named = await aimed()
          if (!named.ok) return named
          const { repo } = named.value
          plan = named.value.plan
          if (repo === null) return err({ kind: 'text', detail: 'name a chat, a plan, an Issue or a product' })
          const slug = repo === to.product && !offOf({ product: repo, products: [repo] })
          product = slugOf(repo)
          if ((!slug && !rightsRepo(repo).known) || offOf({ product, products: [product] }))
            return err({ kind: 'no_product', product })
          const holder = plan === null || toNew ? null : await store.holderOf(plan)
          number = toNew ? null : await findChat(store, offOf, { holder, product, machine: to.machine })
        }
        const at = clock.now()
        if (number === null && product !== null) {
          const title = about === undefined ? undefined : Array.from(about).slice(0, THREAD_TITLE_CUT).join('')
          number =
            (await store.open({ madeId: id, product, products: [product], at, ...(title ? { title } : {}) })) ??
            (await store.madeBy(id))?.thread ??
            null
        }
        // a message to a joined chat goes on in the chat it went on in, under the locks that keep it there
        const landed = number === null ? null : ((await landing(store, number)).at(-1) ?? number)
        const chat = landed === null ? null : await store.thread(landed)
        if (!chat || offOf(chat)) return err({ kind: 'no_thread', thread: number ?? 0 })
        const added = await store.add({
          id,
          thread: chat.thread,
          plan,
          author,
          kind: 'message',
          to: null,
          text,
          ...(via ? { via } : {}),
          at,
        })
        if (added) await store.reopen(chat.thread, at)
        const message = added ?? (await store.byId(id))
        return message ? answer(message) : err({ kind: 'taken', id })
      })
      return kicked(done)
    },

    /** Takes a said sentence back while nobody has taken it; a chat that was made for it alone ends. */
    unsay: async (
      id: string,
      author: SayInput['author'],
      /** Hermes takes back what it passed on, whoever's words it is */
      hermes = false,
    ): Promise<Result<{ undone: boolean }, ThreadError | PortError>> =>
      run<{ undone: boolean }>(async (store, offOf) => {
        const message = await store.byId(id)
        const chat = message && (await store.thread(message.thread))
        if (!message || !chat || offOf(chat) || message.kind !== 'message') return ok({ undone: false })
        if (hermes ? message.via?.by !== 'owner:hermes' : message.author !== author) return ok({ undone: false })
        await store.lock(chat.thread)
        const made = (await store.madeBy(id))?.thread === chat.thread
        if (!(await store.unsay(message.n))) return ok({ undone: false })
        if (made && (await store.first(chat.thread)) === null)
          await store.end(chat.thread, { at: clock.now(), why: ENDED_TAKEN_BACK, words: null })
        return ok({ undone: true })
      }),

    /**
     * Leaves the lines of what is broken where they belong: a fault's start to the chat of each product it hits, its end
     * to the chat that had its start.
     * No chat: nothing is opened and nothing kept, the record of changes holds it. Answers how many were stored.
     */
    leave: async (faults: Leaving): Promise<Result<number, PortError>> => {
      if (listed.length === 0 || faults.length === 0) return ok(0)
      return run<number, never>(async (store, offOf, _stores, _reposOf, rightsRepo) => {
        const zone = hostTimeZone()
        let stored = 0
        const post = async (thread: number, line: TraceLine): Promise<void> => {
          if (await store.byId(line.id)) return
          await store.lock(thread)
          const added = await store.add({
            id: line.id,
            thread,
            plan: null,
            author: 'factory',
            kind: 'note',
            to: null,
            text: line.text,
            trace: line.trace,
            at: clock.now(),
          })
          if (added) stored++
        }
        for (const fault of faults) {
          const products = new Set(fault.projects.map(rightsRepo).flatMap((one) => (one.known ? [one.product] : [])))
          for (const product of products) {
            const began = await store.byId(beganId(fault.id, product))
            const { endedAt } = fault
            if (endedAt !== null) {
              if (began) await post(began.thread, faultEnded({ ...fault, endedAt }, product, zone))
              continue
            }
            if (began) continue
            const chat = await findChat(store, offOf, { holder: null, product })
            if (chat !== null) await post(chat, faultBegan(fault, product, zone))
          }
        }
        return ok(stored)
      })
    },

    /**
     * Stores a batch of marks as one message of its page's chat (`chatOfPage`), in a new chat of the product where none
     * fits, and notes chat and message on each mark. The same batch again is the same message. null: no chat for the
     * repo's product is on.
     */
    sendMarks: async ({ repo, batch, marks, author }: ChatMarks): Promise<Result<SentToChat | null, PortError>> => {
      const [first] = marks
      if (!first || listed.length === 0) return ok(null)
      const sent = await run<SentToChat | null, never>(async (store, offOf, stores, _reposOf, rightsRepo) => {
        const { product, known } = rightsRepo(repo)
        if (!known || offOf({ product, products: [product] })) return ok(null)
        const id = key('marks', batch)
        let message = await store.byId(id)
        if (!message) {
          const at = clock.now()
          let number = await chatOfPage(store, offOf, product, first.url)
          if (number === null) {
            number = await store.open({ madeId: id, product, products: [product], at })
            if (number === null) return ok(null)
            await store.name(number, Array.from(`Marks on ${first.pathname}`).slice(0, THREAD_TITLE_CUT).join(''), null)
          }
          await store.lock(number)
          message = await store.add({
            id,
            thread: number,
            plan: null,
            author,
            kind: 'marks',
            to: null,
            text: chatText(marks, THREAD_TEXT_MAX),
            at,
          })
          message ??= await store.byId(id)
        }
        if (!message) return ok(null)
        await stores.marks.toChat(
          marks.map((mark) => mark.n),
          { thread: message.thread, message: message.n },
        )
        return ok({ thread: message.thread, message: message.n })
      })
      return sent.ok && sent.value !== null ? kicked(sent) : sent
    },

    /**
     * Whether the agent of a chat may make this write (`domains/threads/rights.ts`), before it happens. Only a chat that
     * is on and open writes; the products it gains are stored with the act, after the write.
     */
    admit: async (number: number, refs: WriteRefs): Promise<Result<Admitted, ThreadError | PortError>> => {
      const named: string[] = []
      for (const repo of refs.repos ?? []) {
        const found = locate ? await locate(repo) : null
        // a repo the trust boundary refuses is the route's to refuse
        if (found && !found.ok && found.error.kind !== 'refused') return found
        named.push(found?.ok ? found.value : repo)
      }
      return inThread<Admitted>(number, async (store, thread, stores, rightsRepo) => {
        if (thread.endedAt !== null) return err({ kind: 'no_thread', thread: number })
        const repos = await reposOfWrite(stores, { ...refs, repos: named })
        if (!repos.ok) return repos
        const rights = rightsOf(repos.value.map(rightsRepo), thread.products)
        if (!rights.allowed) return err({ kind: 'unknown_repo', repo: rights.repo })
        // a talk files at the product and stays without one
        const joins = isTalk(thread) ? [] : rights.joins
        const given = refs.message ?? null
        const message = given === null ? null : await store.get(given)
        const his =
          message?.thread === number && message.author === 'owner'
            ? {
                n: message.n,
                text: message.kind === 'marks' || message.kind === 'comment' ? hisPart(message.text) : message.text,
                at: message.storedAt,
              }
            : null
        if (refs.onWord && !his && !(refs.onWord === 'unless_own' && (await ownsAll(store, number, refs.issues)))) {
          const newest = (await store.newestOfOwner(number))?.n ?? null
          const needed =
            refs.onWord === 'always'
              ? "a chat's agent sets a project's places only on a message of his"
              : 'this chat neither filed the Issue nor holds its plan: it moves it only on a message of his'
          const missing =
            given === null
              ? 'set FACTORY_MESSAGE to the number of the one that orders this'
              : `message ${given} is none of his in this chat; set FACTORY_MESSAGE to the number of the one that orders this`
          return err({ kind: 'needs_word', detail: `${needed}: ${missing}`, newest })
        }
        return ok({ joins, his })
      })
    },

    /**
     * Says once a day, in the Factory's newest chat, that many agents run at once. Nothing is limited. False when the
     * Factory has no open chat to say it in.
     */
    crowded: async (input: { agents: number; load: string; self: string }) => {
      if (listed.length === 0) return ok(false)
      return run<boolean, never>(async (store, offOf, _stores, _reposOf, rightsRepo) => {
        const factory = rightsRepo(input.self).product
        const open = (await store.threads({ probes: false }))
          .filter((chat) => chat.product === factory && chat.endedAt === null && !offOf(chat))
          .toSorted((a, b) => b.madeAt.getTime() - a.madeAt.getTime())
        // a chat nobody has written in starts no agent for this
        let newest: Thread | undefined
        for (const chat of open) {
          if (!(await store.spoken(chat.thread))) continue
          newest = chat
          break
        }
        if (!newest) return ok(false)
        const at = clock.now()
        await store.lock(newest.thread)
        await store.add({
          id: `${OWN_IDS}agents:${dateIn(at, hostTimeZone())}` as Key,
          thread: newest.thread,
          plan: null,
          author: 'factory',
          kind: 'news',
          to: null,
          text: `${input.agents} chat agents are running at once. Nothing is stopped or limited. This host's load is ${input.load}.`,
          at,
        })
        return ok(true)
      })
    },

    /** logs what is off now, so a wrong setting shows at the start and not at the first message */
    async check(): Promise<void> {
      if (listed.length > 0) await run(async () => ok(null))
    },

    /** begins a chat with its first message; the same id again answers the same chat */
    create: async (input: {
      /** of the author `probe` the id is the server's own (`probe`) */
      id: string
      text: string
      product: string | null
      products: readonly string[]
      /** a name for a new product, with `product` and `products` empty; one a product or repo has begins its chat */
      newProduct?: string
      /** the tier and effort it answers with; left out: the factory's own choice */
      seat?: ChatSeat
      author: ThreadAuthor
      via?: ThreadVia
      files?: string[]
      about?: ThreadAbout[]
    }): Promise<Result<ThreadPage, ThreadError | PortError>> => {
      if (listed.length === 0) return err({ kind: 'no_product', product: input.product })
      const missing = await filesRefusal(input.files ?? [])
      if (missing) return err(missing)
      const made = await run<ThreadPage>(
        async (store, offOf, stores, _reposOf, _rightsRepo, _listedSlugs, nameTaken, holderOf) => {
          const refusal =
            (input.author === 'probe' ? null : idRefusal(input.id)) ??
            textRefusal(input.text) ??
            aboutRefusal(input.about ?? [])
          if (refusal !== null) return err({ kind: 'text', detail: refusal })
          let product = input.product
          let products = touched(input.product, input.products)
          let newProduct: string | null = null
          // the same id again answers the chat, whatever has become of the name meanwhile
          if (input.newProduct !== undefined && (await store.madeBy(input.id)) === null) {
            // a client may keep a first message for a name a product has by now: it is that product's chat
            const holder = products.length === 0 ? holderOf(input.newProduct.trim()) : null
            if (holder === null) {
              const named = await newNameFor(store, { name: input.newProduct, products, nameTaken })
              if (!named.ok) return named
              newProduct = named.value
            } else {
              product = holder
              products = [holder]
            }
          }
          const off = offOf({ product, products })
          if (off) return err({ kind: 'no_product', product: off.product })
          const at = clock.now()
          const number = await store.open({ madeId: input.id, product, products, newProduct, at })
          if (number === null) {
            const made = await store.madeBy(input.id)
            return made === null || offOf(made)
              ? err({ kind: 'taken', id: input.id })
              : ok(await pageOf(stores, made, { now: clock.now() }))
          }
          const first = await store.add({
            id: input.id,
            thread: number,
            plan: null,
            author: input.author,
            kind: 'message',
            to: null,
            text: input.text,
            ...(input.via ? { via: input.via } : {}),
            ...(input.files ? { files: input.files } : {}),
            ...(input.about ? { about: input.about } : {}),
            at,
          })
          if (input.seat) await store.setChosen(number, input.seat)
          // read after the message: the title is its start
          const thread = first && (await store.thread(number))
          return thread ? ok(await pageOf(stores, thread, { now: clock.now() })) : err({ kind: 'taken', id: input.id })
        },
      )
      return kicked(made)
    },

    /**
     * Opens a chat with its title, notes and plans and no message (`thread open`): nothing starts until someone writes in
     * it. The same id again answers the same chat.
     */
    open: async (input: {
      id: string
      product: string
      title: string
      notes: string
      plans: readonly string[]
      /** the chat's own agent opens it: its title rule holds */
      agent: boolean
      /** who the title is from; absent: not known */
      titleBy?: TitleBy
    }): Promise<Result<ThreadPage, ThreadError | PortError>> => {
      if (listed.length === 0) return err({ kind: 'no_product', product: input.product })
      return run<ThreadPage>(async (store, offOf, stores, _reposOf, rightsRepo) => {
        const title = input.title.trim()
        // nobody wrote a message here, so no line under Decided can be his
        const { text } = checkDecided(withHeadings(input.notes), new Set(), '')
        const refusal =
          idRefusal(input.id) ??
          titleRefusal(title, input.agent ? { products: [input.product] } : undefined) ??
          notesRefusal(text)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        const off = offOf({ product: input.product, products: [input.product] })
        if (off) return err({ kind: 'no_product', product: off.product })
        const made = await store.madeBy(input.id)
        if (made)
          return offOf(made)
            ? err({ kind: 'taken', id: input.id })
            : ok(await pageOf(stores, made, { now: clock.now() }))
        const plans = [...new Set(input.plans)]
        const known = new Set((await stores.planning.plans()).map((plan) => plan.id))
        for (const plan of plans) {
          if (!known.has(plan)) return err({ kind: 'text', detail: `there is no plan ${plan}` })
          const holder = await store.holderOf(plan)
          if (holder !== null) return err({ kind: 'move', detail: `plan ${plan} is held by chat ${holder}` })
        }
        const projects = openProjectsOf(await stores.planning.projects())
        const ofWork = plans.find((plan) => isWorkRepo(plan.split('/')[0] ?? '', projects))
        // its plans are left out of every chat (`plansHeld`), so it would hold one nobody sees
        if (ofWork !== undefined)
          return err({ kind: 'text', detail: `${ofWork} is a work repo's plan: no chat holds one` })
        const repos = await reposOfWrite(stores, { plans })
        if (!repos.ok) return repos
        const rights = rightsOf(repos.value.map(rightsRepo), [input.product])
        if (!rights.allowed) return err({ kind: 'unknown_repo', repo: rights.repo })
        const at = clock.now()
        const products = [input.product, ...rights.joins]
        const number = await store.open({
          madeId: input.id,
          product: input.product,
          products,
          at,
          title,
          titleBy: input.titleBy ?? null,
        })
        if (number === null) return err({ kind: 'taken', id: input.id })
        await store.addNotes(number, { version: 1, text, author: 'factory', at, session: null })
        for (const ref of plans) {
          const [project = '', plan = ''] = ref.split('/')
          await store.holdPlan({ thread: number, project, plan, at })
        }
        const thread = await store.thread(number)
        return thread ? ok(await pageOf(stores, thread, { now: at })) : err({ kind: 'taken', id: input.id })
      })
    },

    /**
     * What the runner looks at: every open chat with an unanswered message or a live session. One that is off and has a
     * session is marked `off`, for its agent to be closed; one without is left out.
     */
    desk: async (): Promise<Result<ThreadDesk, PortError>> => {
      const nothing: ThreadDesk = { chats: [], reposOf: () => [] }
      const due = await uow.run(async ({ threads: store }) => ok(await store.due()))
      if (!due.ok) return due
      const chats = due.value
      sweep()
      // with no chat at all nothing else is read: this runs every two seconds
      if (chats.length === 0) return ok(nothing)
      return run<ThreadDesk, never>(async (_store, offOf, _stores, reposOf) =>
        ok({
          chats: chats.flatMap((chat) => {
            // an ended chat that still has an agent: it is closed, and nothing is served
            if (chat.ended) return chat.session ? [{ ...chat, off: true }] : []
            // with nothing listed every chat is off, one without a home product too
            if (listed.length > 0 && offOf(chat) === null) return [chat]
            return chat.session ? [{ ...chat, off: true }] : []
          }),
          reposOf,
        }),
      )
    },

    /** the products a chat may be started for now, in the order `FACTORY_THREADS` names them */
    products: async (): Promise<Result<Pick<ThreadsView, 'on' | 'used' | 'newProducts'>, PortError>> => {
      if (listed.length === 0) return ok({ on: [], used: [], newProducts: [] })
      const [file, groups] = await Promise.all([productsFile(), projectGroups?.() ?? NO_GROUPS])
      return uow.run(async ({ planning, threads: store }) => {
        const { offWhy, listing, listedSlugs, nameTaken } = await productsNow(planning, file, groups)
        const rank = (group: string) => groups.order.indexOf(group)
        const on = listedSlugs()
          .filter((slug) => offWhy(slug) === null)
          .map(listing)
          .toSorted((a, b) => rank(a.group) - rank(b.group) || a.name.localeCompare(b.name))
        const newest = (await store.threads({ probes: false }))
          .toSorted((a, b) => b.madeAt.getTime() - a.madeAt.getTime())
          .flatMap((chat) =>
            chat.product !== null && on.some((one) => one.product === chat.product) ? [chat.product] : [],
          )
        // one entry a name; a name a product has got by now is that product's
        const fresh = new Map((await store.newProducts()).toReversed().map((name) => [newProductKey(name), name]))
        const newProducts = [...fresh.values()].filter((name) => nameTaken(name) === null).toSorted()
        return ok({ on, used: [...new Set(newest)].slice(0, USED_MAX), newProducts })
      })
    },

    /** The chats that are on and hold the words of `query`, best first, at most `FIND_MAX`. */
    find: async (query: string): Promise<Result<Found[], ThreadError | PortError>> => {
      const words = findWords(query)
      if (words.length === 0 || listed.length === 0) return ok([])
      return run<Found[]>(async (store, offOf) =>
        ok(
          (await store.find(words))
            .filter((chat) => !offOf(chat))
            .slice(0, FIND_MAX)
            .map(({ text, ...chat }) => ({ ...chat, passage: passageOf(text, words) })),
        ),
      )
    },

    /** every chat that is on, the open ones first; no probe is on a list */
    list: () => chatsOn({ probes: false }),

    /** the same with the probes, for the pass that wakes and ends chats: one a broken run left open ends as any does */
    every: () => chatsOn({ probes: true }),

    /** the owner has read the chat up to message `n`; the mark never moves back */
    markRead: (number: number, n: number) =>
      inThread<ThreadMarks>(number, async (store) => ok(await store.read(number, n, clock.now()))),

    /** "mark as new": the chat is unread again; reading it (`markRead`) takes that back */
    markUnread: (number: number) => inThread<ThreadMarks>(number, async (store) => ok(await store.unread(number))),

    /** Try again: the chat's waiting messages get new starts */
    retry: async (number: number) =>
      kicked(
        await inThread<{ thread: number }>(number, async (store) => {
          await store.lock(number)
          await store.retry(number)
          await store.goOn(number, clock.now())
          return ok({ thread: number })
        }),
      ),

    stop,

    /** Stop for a probe chat only: what a lead measures a stop with. */
    probeStop: async (number: number) => {
      const probe = await inThread<boolean>(number, async (store) => ok(await isProbe(store, number)))
      if (!probe.ok) return probe
      return probe.value ? stop(number) : err({ kind: 'no_thread' as const, thread: number })
    },

    pin: (number: number, pinned: boolean) =>
      inThread<ThreadMarks>(number, async (store) => ok(await store.pin(number, pinned ? clock.now() : null))),

    /** takes an ended chat out of the rail, or back into it; it changes no message, plan or Issue */
    putAway: (number: number, away: boolean) =>
      inThread<ThreadMarks>(number, async (store) => ok(await store.putAway(number, away ? clock.now() : null))),

    /**
     * Closes a chat. Its agent closes it only when nothing keeps it open, with three lines of its own; he closes it
     * at any time, and code writes the lines where none are given. An ended chat stays ended.
     */
    end: async (
      number: number,
      input: { lines?: Lines | undefined; agent: boolean; probe?: boolean },
    ): Promise<Result<{ thread: number; ended: boolean; lines: string | null }, ThreadError | PortError>> => {
      const held = await inThread<string[]>(number, async (store) => {
        return ok((await store.heldPlans(number)).map((plan) => plan.ref))
      })
      if (!held.ok) return held
      // read outside every transaction: the roadmap's read is no short one
      const looks = new Map(
        (held.value.length > 0 && planLooks ? await planLooks(held.value) : []).map((look) => [look.ref, look]),
      )
      return kicked(
        await inThread<{ thread: number; ended: boolean; lines: string | null }>(number, async (store, chat) => {
          if (input.probe && !(await isProbe(store, number))) return err({ kind: 'no_thread', thread: number })
          await store.lock(number)
          if ((await store.thread(number))?.endedAt !== null)
            return ok({ thread: chat.thread, ended: false, lines: (await store.ending(number)).endWords })
          const at = clock.now()
          const { facts, ask } = await store.endingFacts(number)
          if (input.agent) {
            if (!input.lines) return err({ kind: 'text', detail: 'give --out, --waits and --yours' })
            // what it has taken it answers in this turn; only what it has not seen keeps the chat open
            const unseen = (await store.unanswered(number)).filter((m) => !m.takenAt && !m.id.startsWith(END_IDS))
            const kept = keptBy({ ...facts, open: unseen.length }, looks, at)
            if (kept.length > 0)
              return err({ kind: 'kept', detail: `the chat stays open: ${kept.join('; ')}. He ends it with End` })
          }
          const lines = await finish(store, number, {
            at,
            why: input.probe ? ENDED_PROBE : input.agent ? ENDED_BY_AGENT : ENDED_BY_HIM,
            lines: input.lines
              ? agentLines(input.lines, codeLines(facts, looks).out, facts.answer)
              : codeLines(facts, looks),
            author: input.agent ? 'thread' : 'factory',
            ask,
          })
          await store.shelveRhythm(number)
          return ok({ thread: number, ended: true, lines })
        }),
      )
    },

    /** takes an end back: the chat is open again, its rhythm with it, and no agent is started */
    reopen: (number: number) =>
      inThread<{ thread: number; reopened: boolean }>(number, async (store) => {
        await store.lock(number)
        if ((await store.thread(number))?.endedAt === null) return ok({ thread: number, reopened: false })
        const { joinedInto } = await store.ending(number)
        if (joinedInto !== null)
          return err({ kind: 'move', detail: `chat ${number} went on in chat ${joinedInto}: thread undo puts it back` })
        const at = clock.now()
        await store.unshelveRhythm(number, at)
        await store.reopen(number, at)
        return ok({ thread: number, reopened: true })
      }),

    /** a new chat that begins with message `n` and a copy of the notes */
    split: async (
      number: number,
      input: {
        n: number
        id: string
        product?: string | null | undefined
        products?: readonly string[] | undefined
        newProduct?: string | undefined
      },
    ) =>
      kicked(
        await inThread<{ thread: number }>(number, async (store, chat, _stores, _rights, offOf, nameTaken) => {
          const refusal = idRefusal(input.id)
          if (refusal !== null) return err({ kind: 'text', detail: refusal })
          // a probe's split is a probe: it stays off his list
          const madeId = (await isProbe(store, number)) ? `${PROBE_IDS}split:${input.id}` : input.id
          // the products or the new name asked for, else the chat's own
          const own = input.product === undefined && input.newProduct === undefined
          const product = own ? chat.product : (input.product ?? null)
          const products = touched(product, input.products ?? (own ? chat.products : []))
          const off = offOf({ product, products })
          if (off) return err({ kind: 'no_product', product: off.product })
          let newProduct = own ? chat.newProduct : null
          if (input.newProduct !== undefined && (await store.madeBy(madeId)) === null) {
            const named = await newNameFor(store, { name: input.newProduct, products, nameTaken })
            if (!named.ok) return named
            newProduct = named.value
          }
          await store.lock(number)
          const notes = await notesOf(store, chat)
          return splitChat(store, chat, {
            n: input.n,
            id: madeId,
            product,
            products,
            newProduct,
            notes: { text: notes.text, author: notes.author },
            at: clock.now(),
          })
        }),
      ),

    join: async (number: number, input: { into: number }) =>
      kicked(
        await inThread<{ thread: number; into: number }>(number, async (store, from, _stores, _rights, offOf) =>
          both({ store, offOf }, number, input.into, async (into) =>
            joinChats(store, {
              from: (await store.thread(number)) ?? from,
              into,
              theirs: (await notesOf(store, from)).text,
              ours: (await notesOf(store, into)).text,
              at: clock.now(),
            }),
          ),
        ),
      ),

    /** puts a joined chat back, or joins one split off back where it came from */
    undo: async (number: number) =>
      kicked(
        await inThread<{ thread: number; into?: number }>(number, async (store, chat, _stores, _rights, offOf) => {
          const { joinedInto } = await store.ending(number)
          if (joinedInto !== null)
            return both({ store, offOf }, number, joinedInto, () => undoJoin(store, number, clock.now()))
          const begun = await store.begunFrom(number)
          if (begun === null) return err({ kind: 'move', detail: `chat ${number} was not joined or split off` })
          return both({ store, offOf }, number, begun.source, async (into) =>
            undoSplit(store, (await store.thread(number)) ?? chat, { begun, into, at: clock.now() }),
          )
        }),
      ),

    /** another home. With `products` or `newProduct` the chat is put back exactly as a move's `was` said it stood */
    move: (
      number: number,
      input: {
        product: string | null
        made?: boolean | undefined
        products?: readonly string[] | undefined
        newProduct?: string | null | undefined
      },
    ) =>
      run<{ thread: number; product: string | null; was: ThreadHome[] }>(async (store, offOf) => {
        const chat = await store.thread(number)
        if (chat === null || offOf(chat)) return err({ kind: 'no_thread', thread: number })
        const { product } = input
        const back = input.products !== undefined || (input.newProduct ?? null) !== null
        const exact = back
          ? {
              products:
                product !== null && input.products?.includes(product) === true
                  ? [...input.products]
                  : touched(product, input.products ?? []),
              newProduct: input.newProduct ?? null,
            }
          : undefined
        const off = offOf({ product, products: exact?.products ?? touched(product, []) })
        if (off) return err({ kind: 'no_product', product: off.product })
        if (exact !== undefined && exact.newProduct !== null) {
          const refusal = product === null ? newProductRefusal(exact.newProduct) : 'a new name has no product yet'
          if (refusal !== null) return err({ kind: 'text', detail: refusal })
        }
        // the product made for a new name: every chat begun with the name is that product's now. A move to any other
        // product puts this one chat right and leaves the rest. A repo may be spelt other than the name ("Küche",
        // `kueche`), so whoever made it says so (`made`)
        const name = chat.newProduct
        const made =
          exact === undefined &&
          name !== null &&
          product !== null &&
          (input.made === true || newProductKey(product) === newProductKey(name))
        const moved = made
          ? (await store.threads({ probes: false }))
              .filter((one) => one.newProduct !== null && newProductKey(one.newProduct) === newProductKey(name))
              .map((one) => one.thread)
          : []
        // the chat as it will stand, not the request: a move with no `products` keeps the ones it has
        const toTalk = isTalk(exact ?? { products: touched(product, chat.products), newProduct: null })
        if (toTalk && (await store.heldPlans(number)).length > 0)
          return err({ kind: 'move', detail: holdsPlans(number) })
        // the lower number first, so two moves never wait on each other
        const was: ThreadHome[] = []
        for (const one of [...new Set([number, ...moved])].toSorted((a, b) => a - b)) {
          await store.lock(one)
          const before = await store.thread(one)
          if (before)
            was.push({ thread: one, product: before.product, products: before.products, newProduct: before.newProduct })
          await store.moveHome(one, product, exact)
        }
        return ok({ thread: number, product, was })
      }),

    /** hands a message of the chat to another one, or to a new chat of the same product */
    pass: async (number: number, input: { n: number; to?: number | undefined; fresh?: boolean | undefined }) =>
      kicked(
        await inThread<{ thread: number; n: number }>(number, async (store, chat, _stores, _rights, offOf) => {
          if ((input.to === undefined) === !input.fresh)
            return err({ kind: 'text', detail: 'name one: --to <chat> or --new' })
          let into = input.to
          if (into === undefined) {
            const madeId = `${OWN_IDS}pass:${input.n}:chat`
            const at = clock.now()
            const message = await store.get(input.n)
            if (message?.thread !== number) return err({ kind: 'unknown_message', n: input.n })
            into =
              (await store.open({
                madeId,
                product: chat.product,
                products: chat.products,
                newProduct: chat.newProduct,
                at,
              })) ?? (await store.madeBy(madeId))?.thread
            if (into === undefined) return err({ kind: 'move', detail: 'the new chat could not be made' })
          }
          if (into === number) return err({ kind: 'move', detail: 'a message is passed to another chat' })
          return both({ store, offOf }, number, into, () =>
            passMessage(store, { from: number, n: input.n, into, at: clock.now() }),
          )
        }),
      ),

    /** stores a message; the same id again answers the stored one */
    send: async (
      number: number,
      input: {
        id: string
        text: string
        plan?: string
        answers?: number
        files?: string[]
        about?: ThreadAbout[]
        points?: ThreadPoints
        author: ThreadAuthor
        via?: ThreadVia
      },
    ) => {
      const missing = await filesRefusal([...(input.files ?? []), ...(input.points ? [input.points.sha] : [])])
      if (missing) return err(missing)
      const sent = await inThread<ThreadMessage>(number, async (store, _thread, _stores, _rights, offOf) => {
        const probe = input.author === 'probe'
        if (probe && !(await isProbe(store, number))) return err({ kind: 'no_thread', thread: number })
        const refusal =
          (probe ? null : idRefusal(input.id)) ?? textRefusal(input.text) ?? aboutRefusal(input.about ?? [])
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        // a message to a joined chat goes on in the chat it went on in
        const chain = await landing(store, number)
        const landed = chain.at(-1) ?? number
        const chat = await store.thread(landed)
        if (chat === null || offOf(chat)) return err({ kind: 'no_thread', thread: landed })
        // the same id again is the stored message, also once its question has closed
        if (input.answers !== undefined && (await store.byId(input.id)) === null) {
          if (landed !== number)
            return err({ kind: 'move', detail: `chat ${number} went on in chat ${landed}: thread undo puts it back` })
          const refused = await answersRefusal(store, number, { ...input, answers: input.answers })
          if (refused !== null) return err(refused)
        }
        const added = await store.add({
          id: input.id,
          thread: chat.thread,
          plan: input.plan ?? null,
          author: input.author,
          kind: 'message',
          to: null,
          text: input.text,
          ...(input.answers === undefined ? {} : { answers: input.answers }),
          ...(input.files ? { files: input.files } : {}),
          ...(input.about ? { about: input.about } : {}),
          ...(input.points ? { points: input.points } : {}),
          ...(input.via ? { via: input.via } : {}),
          at: clock.now(),
        })
        // a message opens an ended chat again; the same one sent again does not
        if (added) await store.reopen(chat.thread, clock.now())
        const message = added ?? (await store.byId(input.id))
        return message && chain.includes(message.thread) ? ok(message) : err({ kind: 'taken', id: input.id })
      })
      return kicked(sent)
    },

    /** the agent's answer to a message. A message has one: a second stores nothing and says so (`stored`) */
    answer: (number: number, input: { to: number; text: string }) =>
      inThread<{ stored: boolean }>(number, async (store) => {
        const refusal = textRefusal(input.text)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        await store.lock(number)
        const asked = await store.get(input.to)
        if (asked?.thread !== number) return err({ kind: 'unknown_message', n: input.to })
        // the note on a comment is its answer too
        if (await store.byId(replyNoteId(asked.n))) return ok({ stored: false })
        return ok({ stored: await storeAnswer(store, asked, { text: input.text, at: clock.now() }) })
      }),

    /** the agent's receipt: the unanswered messages that fit one take, each marked as taken; `again` was before */
    /** `agent`: the chat's own agent takes, so its session is recorded as told; anyone else's take records nothing on it */
    take: async (number: number, { agent = true }: { agent?: boolean } = {}) => {
      if (listed.length === 0) return err({ kind: 'no_thread' as const, thread: number })
      const facts = await stateOfChat(number)
      const files = state ? await state.files(number) : null
      const taken = await run<{
        messages: (ThreadMessage & { again: boolean })[]
        left: number[]
        wrong: number[]
        state: string | null
        ask: string | null
      }>(async (store, offOf) => {
        const chat = await store.thread(number)
        if (chat === null || offOf(chat) || chat.endedAt !== null) return err({ kind: 'no_thread', thread: number })
        await store.lock(number)
        const open = (await store.unanswered(number)).filter((m) => !isStopped(m))
        const wrong = await store.tellWrong(number, clock.now())
        const handed = open.slice(0, takeCount(open, THREAD_TAKE_MAX))
        const at = clock.now()
        await store.taken(
          handed.map((m) => m.n),
          at,
        )
        const messages = handed.map((m) => ({ ...m, takenAt: m.takenAt ?? at, again: m.takenAt !== null }))
        const page = state
          ? await statePage(store, chat, {
              facts,
              files,
              chats: (await store.threads({ probes: false })).filter(
                (t) => t.thread !== number && t.endedAt === null && !offOf(t),
              ),
              again: messages.some((m) => m.again),
              agent,
              at,
              consoleUrl: state.consoleUrl,
            })
          : null
        const left = open.slice(handed.length).map((m) => m.n)
        return ok({ messages, left, wrong, state: page?.state ?? null, ask: page?.ask ?? null })
      })
      if (!taken.ok) return taken
      // the files are looked up outside the transaction
      const messages = await Promise.all(
        taken.value.messages.map(async (m) => ({
          ...m,
          paths: attachments ? await picturePaths(attachments, m.files) : [],
          pointsPath: (attachments && m.points ? (await picturePaths(attachments, [m.points.sha]))[0] : null) ?? null,
        })),
      )
      return ok({ ...taken.value, messages })
    },

    /** keeps a picture for a message to come; answers its sha256 */
    keepFile: (data: string) =>
      attachments ? keepPicture(attachments, data) : Promise.resolve(err(portError('gone', 'no picture store'))),

    /** the bytes of a kept picture and its type by name; null: none */
    file: async (sha: string): Promise<{ name: string; bytes: Uint8Array } | null> => {
      const name = attachments ? await pictureName(attachments, sha) : null
      if (!name || !attachments) return null
      const read = await attachments.files.get(name)
      return read.ok ? { name, bytes: read.value } : null
    },
    /** the chat's page of notes as it stands; read by its agent, the next write starts from it */
    notes: (number: number, { agent }: { agent: boolean }) =>
      inThread<ThreadNotes>(number, async (store, thread) => {
        const current = await notesOf(store, thread)
        const session = agent ? await store.toldSession(number) : null
        if (session) await store.saw(session.id, current.version)
        return ok(current)
      }),

    /** the written versions of the notes, newest first; the page made from the first message is none of them */
    noteVersions: (number: number) =>
      inThread<ThreadNotes[]>(number, async (store) => ok(await store.noteVersions(number, THREAD_NOTE_VERSIONS))),

    /** what the fresh agent of the change `id` was told */
    told: (number: number, id: number) =>
      inThread<{ told: string | null }>(number, async (store) => {
        const found = await store.toldAfter(number, id)
        return found ? ok(found) : err({ kind: 'unknown_renewal', id })
      }),

    /**
     * Writes the next version. A writer who has not read what another wrote since is refused with the newer text: the
     * agent's base is what its session was shown, the refusal itself included, and nothing without a live session. The same text again is no new version.
     */
    writeNotes: async (number: number, input: { text: string; base?: number; author: ThreadNoteAuthor }) => {
      const done = await inThread<Written>(number, async (store, thread) => {
        await store.lock(number)
        const current = await notesOf(store, thread)
        const session = await store.toldSession(number)
        const agent = input.author === 'thread'
        if (!agent && input.base === undefined)
          return err({ kind: 'text', detail: 'name `base`: the version of the notes you read' })
        // only what the server showed it counts for the agent, never what it names; with no live session it was shown nothing
        const base = agent ? (session?.seen ?? 0) : (input.base ?? 0)
        let text = isTalk(thread) ? input.text.trimEnd() : withHeadings(input.text)
        let rewritten = 0
        if (input.author !== 'owner' && !isTalk(thread)) {
          const own = await store.ownMessages(number, namedMessages(text))
          ;({ text, rewritten } = checkDecided(text, new Set(own), current.text))
        }
        const refusal = notesRefusal(text)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        const note = rewritten
          ? `${rewritten} line(s) under Decided named the owner without the number of a message of his: written as the agent's`
          : null
        if (text === current.text) return ok({ ...current, note })
        // the agent's own versions are no news to it; any other writer is one of several hands, its own newer one too
        const others = THREAD_NOTE_AUTHORS.filter((author) => !agent || author !== 'thread')
        for (const author of others) {
          if (!(await store.wroteSince(number, base, author))) continue
          // said as a result and not as an error, which would take back that the agent was shown the newer text
          if (agent && session) await store.saw(session.id, current.version)
          return ok({ newer: current })
        }
        const next = { version: current.version + 1, text, author: input.author, at: clock.now() }
        await store.addNotes(number, { ...next, session: session?.id ?? null })
        if (agent && session) await store.saw(session.id, next.version)
        return ok({ ...next, note })
      })
      if (!done.ok) return done
      return 'newer' in done.value
        ? err({ kind: 'notes_changed' as const, current: done.value.newer, yours: input.text })
        : ok(done.value)
    },

    /**
     * Gives the chat its title, null: the one of its first message again; `was` puts it back. `agent`: the chat's own
     * agent names it.
     */
    name: (number: number, title: string | null, by: { agent: boolean; titleBy?: TitleBy }) =>
      inThread<{ thread: number; title: string; was: string | null }>(number, async (store, chat) => {
        const agent = by.agent ? { products: [chat.product, chat.newProduct] } : undefined
        const refusal = title === null ? null : titleRefusal(title, agent)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        await store.lock(number)
        const was = await store.name(number, title?.trim() ?? null, by.titleBy ?? null)
        return ok({ thread: number, title: (await store.thread(number))?.title ?? '', was })
      }),

    /**
     * What the agent says on its own. A question about a message closes it; news does not. The same say again answers
     * the stored one (`stored` false).
     */
    say: (
      number: number,
      input: { kind: 'question' | 'news'; text: string; to?: number; options?: ThreadOption[]; tell?: ThreadTell },
    ) =>
      inOpenThread<{ message: ThreadMessage; stored: boolean }>(number, async (store) => {
        const refusal = textRefusal(input.text) ?? (input.options ? optionsRefusal(input.kind, input.options) : null)
        if (refusal !== null) return err({ kind: 'text', detail: refusal })
        if (input.tell && input.kind !== 'news') return err({ kind: 'text', detail: 'tell marks news alone' })
        await store.lock(number)
        const to = input.to ?? null
        const asked = to === null ? null : await store.get(to)
        if (to !== null && asked?.thread !== number) return err({ kind: 'unknown_message', n: to })
        if (input.kind === 'question' && asked && !ASKED_KINDS.includes(asked.kind))
          return err({
            kind: 'text',
            detail: `message ${asked.n} is not one to you: a question closes a message to you`,
          })
        const options = input.options ? { options: input.options } : {}
        const tell = input.tell ? { tell: input.tell } : {}
        const id = sayId({ thread: number, kind: input.kind, to, text: input.text, ...options, ...tell })
        const at = clock.now()
        const added = await store.add({
          id,
          thread: number,
          plan: asked?.plan ?? null,
          author: 'thread',
          kind: input.kind,
          to,
          text: input.text,
          ...options,
          ...tell,
          at,
        })
        if (added && input.kind === 'question' && to !== null) await store.answered(to, at)
        const message = added ?? (await store.byId(id))
        return message ? ok({ message, stored: added !== null }) : err({ kind: 'taken', id })
      }),

    /**
     * What the agent did through a write of its own, the message it names kept only if it is the owner's here. The
     * write has happened, so a chat that is off or ended by now keeps it too.
     */
    record: (
      number: number,
      input: { act: string; target: string; message: number | null; joins?: readonly string[] },
    ) =>
      uow.run<null, ThreadError>(async ({ threads: store, changes }) => {
        const chat = await store.thread(number)
        if (chat === null) return err({ kind: 'no_thread', thread: number })
        await store.lock(number)
        const at = clock.now()
        const { message, wrong } = await followed(store, number, input.message)
        await store.act(number, { act: input.act, target: input.target, message, wrong, detail: {}, at })
        // a document it publishes makes its card by itself
        if (input.act === PUBLISH_ACT && input.target.startsWith('artifact_'))
          await addCard(store, number, input.target, at)
        const joins = input.joins ?? []
        if (joins.length > 0) await store.addProducts(number, joins)
        for (const product of joins) {
          await store.act(number, { act: JOIN_ACT, target: product, message, wrong: null, detail: {}, at })
        }
        await recordPace({ threads: store, changes }, number, at)
        return ok(null)
      }),

    /**
     * What the agent puts in its chat to be looked at: a picture of its own, or the card of a document or a shipped
     * Issue. The same one again is the same message (`stored` false).
     */
    show: async (
      number: number,
      input: { ref?: string | undefined; file?: string | undefined; title?: string | undefined },
    ): Promise<Result<{ thread: number; n: number; stored: boolean }, ThreadError | PortError>> => {
      const { ref, file, title = '' } = input
      if ((ref === undefined) === (file === undefined))
        return err({ kind: 'text', detail: 'name one thing to show: a file, artifact_<n> or issue_<n>' })
      if (file !== undefined) return showPicture(number, file, title)
      return inThread(number, async (store, thread, stores, rightsRepo) => {
        if (thread.endedAt !== null) return err({ kind: 'no_thread', thread: number })
        const found = await openable(stores, ref ?? '', rightsRepo)
        if (!found.ok) return found
        await store.lock(number)
        return putMessage(store, await addCard(store, number, found.value, clock.now()), cardId(number, found.value))
      })
    },

    setSeat,

    /** `setSeat` for a probe chat only: what a lead tries a change of model with */
    probeSeat: async (number: number, seat: ChatSeat | null) => {
      const probe = await inThread<boolean>(number, async (store) => ok(await isProbe(store, number)))
      if (!probe.ok) return probe
      return probe.value ? setSeat(number, seat) : err({ kind: 'no_thread' as const, thread: number })
    },

    /** the choice and live session of each chat of a list */
    seats: (numbers: readonly number[]) =>
      run<Awaited<ReturnType<ThreadStore['seats']>>>(async (store) => ok(await store.seats(numbers))),

    /** the factory's own choice: the role row a chat's agent runs on */
    factorySeat: (): Promise<Result<ChatSeat, PortError>> => deps.model.factory(),

    /** the tiers a chat may be set to, and why one cannot be served now */
    tiers: async (): Promise<Result<ThreadTiersView, PortError>> => {
      const [factory, account] = await Promise.all([deps.model.factory(), deps.model.account()])
      if (!factory.ok) return factory
      if (!account.ok) return account
      const { account: open, opensAt } = account.value
      // every tier runs on the same accounts: none open closes them all
      const unavailable =
        open !== null ? null : opensAt ? `no account until ${clockWords(opensAt, clock.now())}` : 'no account is open'
      return ok(tiersView(factory.value, unavailable))
    },

    /** sets the chat's rhythm, replacing one it has; `off` takes it away */
    rhythm: (number: number, input: RhythmInput & { off?: boolean | undefined }) =>
      inOpenThread<{ thread: number; rhythm: ReadRhythm | null }>(number, async (store) => {
        await store.lock(number)
        if (input.off) await store.dropRhythm(number)
        else {
          const made = rhythmOf(input, { thread: number, now: clock.now(), zone: hostTimeZone() })
          if ('refusal' in made) return err({ kind: 'text', detail: made.refusal })
          await store.setRhythm(made.rhythm)
        }
        return ok({ thread: number, rhythm: await rhythmRead(store, number, clock.now()) })
      }),

    /** a plan the agent landed: one act, and the plan is the chat's. The same commit again is the same act */
    landed: (number: number, input: ThreadLandedBody) =>
      inOpenThread<{ stored: boolean }>(number, async (store, chat, { changes }) => {
        await store.lock(number)
        const target = `${input.plan}@${input.commit}`
        const told = await store.acts(number)
        if (told.some((act) => act.act === LANDED_ACT && act.target === target)) return ok({ stored: false })
        const at = clock.now()
        const { message, wrong } = await followed(store, number, input.message ?? null)
        const { plan, commit, added, changed, dropped, dollars = null } = input
        const detail = { plan, commit, added, changed, dropped, dollars }
        await store.act(number, { act: LANDED_ACT, target, message, wrong, detail, at })
        // a talk holds no plan: it would stand on its page and bring its news there
        if (!isTalk(chat)) {
          const [project = '', key = ''] = plan.split('/')
          await store.holdPlan({ thread: number, project, plan: key, at })
        }
        await recordPace({ threads: store, changes }, number, at)
        return ok({ stored: true })
      }),

    read: (number: number, input: { before?: number; limit?: number }) =>
      inThread<ThreadPage>(number, async (_, thread, stores) =>
        ok(await pageOf(stores, thread, { ...input, now: clock.now() })),
      ),
  }
}

export type Threads = ReturnType<typeof threads>

/** Stores one message of a probe, in a chat of its own or the probe chat named; the same id again is the same message. */
export async function askProbe(
  chats: Threads,
  input: { id: string; product?: string | undefined; case: number; step: number; thread?: number | undefined },
): Promise<Result<{ thread: number; n: number }, ThreadError | PortError>> {
  const text = probeText(input.case, input.step)
  if (text === null) return err({ kind: 'text', detail: `case ${input.case} has no message ${input.step}` })
  const message = { id: `${PROBE_IDS}${input.id}`, text, author: 'probe' as const }
  if (input.thread !== undefined) {
    const sent = await chats.send(input.thread, message)
    return sent.ok ? ok({ thread: sent.value.thread, n: sent.value.n }) : sent
  }
  const made = await chats.create({ ...message, product: input.product ?? null, products: [] })
  if (!made.ok) return made
  const first = made.value.messages.find((one) => one.id === message.id)
  return first ? ok({ thread: first.thread, n: first.n }) : err({ kind: 'taken', id: message.id })
}
