import {
  ErrorBody,
  KEPT_READS,
  ThreadEndBody,
  ThreadEndedView,
  ThreadFileBody,
  ThreadFileSha,
  ThreadFileView,
  ThreadFindQuery,
  ThreadFindView,
  ThreadJoinBody,
  ThreadJoinedView,
  ThreadMoveBody,
  ThreadMovedView,
  ThreadPassBody,
  ThreadPassedView,
  ThreadProbeBody,
  ThreadProbeEndedView,
  ThreadProbeView,
  ThreadReopenedView,
  ThreadPutBody,
  ThreadPutView,
  type ThreadShownView,
  ThreadSplitBody,
  ThreadSplitView,
  ThreadStopView,
  ThreadUndoView,
  ThreadLandedBody,
  ThreadLandedView,
  PlanNow,
  PlanEnd,
  PlanStep,
  ThreadListQuery,
  ThreadMarkView,
  ThreadMessageView,
  ThreadNameBody,
  ThreadNamedView,
  ThreadNewBody,
  type ThreadNoteAuthor,
  ThreadOwnerSaidView,
  ThreadOwnerSayBody,
  type ThreadTraceView,
  ThreadUnsaidView,
  ThreadUnsayBody,
  ThreadNotesBody,
  ThreadNotesView,
  ThreadNoteVersionsView,
  ThreadToldView,
  ThreadNumber,
  ThreadOpenBody,
  ThreadQuery,
  ThreadReadBody,
  ThreadRetryView,
  ThreadRhythmBody,
  ThreadRhythmView,
  ThreadSaidView,
  ThreadSayBody,
  ThreadSendBody,
  ThreadsView,
  threadTakeText,
  type ThreadVia,
  ThreadTakeView,
  ThreadView,
  type ThreadPlanCard,
  type ChatEffort,
  type ChatTier,
  ThreadSeatBody,
  ThreadSeatSetView,
  ThreadTiersView,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import { askProbe, type SayInput, type ThreadError, type ThreadPage, type Threads } from '../app/threads.ts'
import { slateOf } from '../app/planning-slate.ts'
import { endWords } from '../domains/threads/keep.ts'
import { toldLine } from '../domains/threads/told.ts'
import { type ChatSeat, seatView, shownSeat } from '../domains/threads/model.ts'
import {
  isTalk,
  LANDED_ACT,
  stateOf,
  type Thread,
  type ThreadMarks,
  type ThreadMessage,
  type TitleBy,
} from '../domains/threads/thread.ts'
import { pictureTypeOfName } from '../kernel/picture.ts'
import { sharedRun } from '../kernel/fresh-for.ts'
import { requestPart } from '../kernel/telemetry.ts'
import type { PortError, Result } from '../kernel/result.ts'
import { questionsOfIssues } from '../read/questions.ts'
import { readOpenAsk } from '../read/yours-chats.ts'
import { readChatWork, readWorkViews, workCounts } from '../read/chat-work.ts'
import { figureOfChat, readFigure } from '../read/thread-figure.ts'
import {
  chatsOf,
  headOf,
  type PlanFigures,
  readChatFacts,
  readChatPlans,
  readHeldPlans,
  standingOf,
} from '../read/chats.ts'
import { readFaults } from '../read/faults.ts'
import { minutesOf } from '../app/library-shelf.ts'
import { readShownCards } from '../read/chat-shown.ts'
import { readProductsFile } from '../read/roadmap.ts'
import { callerOf, threadOf } from './auth.ts'
import { wordCallOf } from './word-hook.ts'
import { callerFilerOf } from './filer.ts'
import type { Words } from '../app/words.ts'
import { errorResponses } from './errors.ts'
import type { AtWorkReader } from './read-at-work.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'
import { faultSources, polled, pollMode, screenMode, type ReadModelDeps } from './read-models.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'the chats are not wired in this process', 'unavailable')

export function refused(error: ThreadError | PortError): Response {
  switch (error.kind) {
    case 'no_thread':
      return failure(404, `no chat ${error.thread}`, 'not_found')
    case 'no_product':
      return failure(
        404,
        error.product === null
          ? 'the chats are off: FACTORY_THREADS names no product'
          : `no chats for ${error.product}: FACTORY_THREADS names the products whose chats are on`,
        'not_found',
      )
    case 'text':
      return failure(422, error.detail, 'invalid_request')
    case 'kept':
    case 'move':
      return failure(409, error.detail, 'refused')
    case 'taken':
      return failure(409, `the id ${error.id} is another chat's message`, 'refused')
    case 'told_elsewhere':
      return failure(409, `the id ${error.id} is already a message of chat ${error.thread}`, 'refused')
    case 'unknown_message':
      return failure(404, `no message ${error.n}`, 'not_found')
    case 'unknown_renewal':
      return failure(404, `no change of agent ${error.id} in this chat`, 'not_found')
    case 'needs_word':
      return Response.json(
        ErrorBody.parse({
          error: error.detail,
          code: 'forbidden',
          ...(error.newest === null ? {} : { details: { hisMessage: error.newest } }),
        }),
        { status: 403 },
      )
    case 'work_repo':
      return failure(
        403,
        `${error.repo} is a work repo (no project.yaml of its own, or work: true): the agent of a chat files and steers nothing there, its first project.yaml included. Tell the owner: that change is made in a session of his own, not from a chat`,
        'forbidden',
      )
    case 'not_report':
      return failure(403, `${error.artifact} is no Report: the agent of a chat writes on Reports only`, 'forbidden')
    case 'notes_changed':
      return Response.json(
        ErrorBody.parse({
          error: `the notes were written after your base: read version ${error.current.version} (in details), put your change into it and write again`,
          code: 'refused',
          details: { current: { ...error.current, at: error.current.at.toISOString() }, yours: error.yours },
        }),
        { status: 409 },
      )
    default:
      return failure(503, error.detail, 'unavailable')
  }
}

/** The agent of one chat takes and says in no other; every other caller the row lets in passes. */
const foreign = (request: Request, thread: number): Response | null => {
  if (callerOf(request) !== 'thread' || threadOf(request) === thread) return null
  return failure(403, `the token of chat ${threadOf(request)} may not write in chat ${thread}`, 'forbidden')
}

/** What a message of Hermes carries beside its text; nothing for any other caller. */
const viaHermes = (request: Request, note?: string): { via?: ThreadVia } => {
  if (callerOf(request) !== 'hermes') return {}
  return { via: { by: 'owner:hermes', ...(note === undefined ? {} : { note }) } }
}

/**
 * What the Iris server puts into a chat: the whole memo it names, read by the factory, as the owner's under the memo's id,
 * so a send by his app and this one are one message. It sends no wording of its own, and a memo that does not count stores
 * nothing. The memo's conversation is not looked at: he picked the receiver.
 */
async function toldByIris(
  body: ThreadOwnerSayBody,
  request: Request,
  words: Words | undefined,
): Promise<SayInput | Response> {
  const { to, memo, ...rest } = body
  const filer = callerFilerOf(request)
  if (to === undefined || memo === undefined || Object.keys(rest).length > 0 || filer?.memo || filer?.sentences)
    return failure(422, 'give --to and the memo alone: no text, id, about, note or range', 'invalid_request')
  if (!words) return failure(503, 'the words are not wired in this process', 'unavailable')
  const said = await words.say({ memo, sentences: undefined })
  if (said.kind === 'none' && said.unread) return failure(503, said.why, 'unavailable')
  if (said.kind !== 'word') return failure(422, said.why, 'invalid_request')
  return { to, id: memo, text: said.word.passage, author: 'owner', via: { by: 'iris', memo } }
}

/**
 * What `thread tell` stores. Hermes naming a memo of his: his sentences as the factory cut them, as the owner's, under the
 * memo's id (with the range for a part of it); a text sent beside them is ignored. Everyone else, and Hermes without a
 * word: the text and id sent, as `messageAuthor` has them. A string: what is wrong with the body.
 */
function toldOf(body: ThreadOwnerSayBody, request: Request): SayInput | string {
  const { to, about, note } = body
  if (body.memo !== undefined) return 'memo is the Iris server’s: only its token sends one'
  const word = wordCallOf(request)
  if (word) {
    const { memo, sentences, before, after } = word
    const whole = before + after === 0
    return {
      to,
      about,
      id: whole ? memo : `${memo}:${sentences}`,
      text: word.passage,
      author: 'owner',
      conversation: word.conversation,
      via: {
        by: 'owner:hermes',
        memo,
        sentences,
        ...(whole ? {} : { before, after }),
        ...(note === undefined ? {} : { note }),
      },
    }
  }
  if (note !== undefined && callerOf(request) !== 'hermes') return 'a note is Hermes’ words: only its token sends one'
  if (body.text === undefined || body.id === undefined)
    return 'give --text and --id; only Hermes naming a memo of his may leave them out'
  if (to === undefined) return 'give --to: only Hermes naming a memo of his may leave it out'
  return { to, about, id: body.id, text: body.text, author: messageAuthor(request), ...viaHermes(request, note) }
}

/** Whose words a write of the notes is: the chat's agent, the owner (his token and his screen), else the factory's. */
const noteAuthor = (request: Request): ThreadNoteAuthor => {
  const caller = callerOf(request)
  if (caller === 'thread') return 'thread'
  return caller === 'owner' || caller === 'console' ? 'owner' : 'factory'
}

const view = (message: ThreadMessage) => ({
  ...message,
  state: stateOf(message),
  storedAt: message.storedAt.toISOString(),
  typedAt: message.typedAt?.toISOString() ?? null,
  takenAt: message.takenAt?.toISOString() ?? null,
  answeredAt: message.answeredAt?.toISOString() ?? null,
  stoppedAt: message.stoppedAt?.toISOString() ?? null,
})

const chat = (thread: Thread) => ({
  ...thread,
  madeAt: thread.madeAt.toISOString(),
  endedAt: thread.endedAt?.toISOString() ?? null,
})
const rhythmView = (rhythm: ThreadPage['rhythm']) =>
  rhythm && { ...rhythm, next: rhythm.next?.toISOString() ?? null, last: rhythm.last?.toISOString() ?? null }
const landedPlan = (act: ThreadPage['own'][number]): string | null =>
  act.act === LANDED_ACT && typeof act.detail.plan === 'string' ? act.detail.plan : null

const page = (
  { thread, messages, own, renewals, more, plans, rhythm, ending, agent, seat, readN }: ThreadPage,
  work: Pick<ThreadView, 'work' | 'workCounts' | 'questions' | 'asked'>,
  figure: ThreadView['figure'],
  stands: Pick<ThreadView, 'state' | 'sentence' | 'since' | 'head' | 'headFacts'>,
  factory: ChatSeat,
  cards: ReadonlyMap<string, ThreadPlanCard>,
  traces: ReadonlyMap<number, ThreadTraceView>,
  shown: ReadonlyMap<string, ThreadShownView>,
): Response => {
  const actView = (act: ThreadPage['own'][number]) => {
    // a talk shows no plan and no progress: what its agent did stays a line
    if (isTalk(thread)) return { ...act, state: null, at: act.at.toISOString() }
    const plan = cards.get(landedPlan(act) ?? '')
    return { ...act, at: act.at.toISOString(), ...(plan ? { plan } : {}) }
  }
  return Response.json(
    ThreadView.parse({
      ...chat(thread),
      ...stands,
      messages: messages.map((m) => ({
        ...view(m),
        told: toldLine(m),
        trace: traces.get(m.n),
        acts: m.acts.map(actView),
        ...(m.card && shown.has(m.card) ? { shown: shown.get(m.card) } : {}),
        ...(m.travel?.from ? { from: m.travel.from } : {}),
        ...(m.travel?.passed ? { passed: m.travel.passed } : {}),
      })),
      ...(thread.endedAt
        ? { ended: { why: ending.endWhy, lines: ending.endWords, joinedInto: ending.joinedInto } }
        : {}),
      own: own.map(actView),
      renewals: renewals.map((r) => ({ ...r, at: r.at.toISOString(), reason: endWords(r.why) })),
      more,
      ...work,
      figure,
      plans: plans.map((plan) => ({ ...plan, since: plan.since.toISOString() })),
      pinned: ending.pinned,
      readN,
      rhythm: rhythmView(rhythm),
      agent: agent && {
        ...agent,
        since: agent.since.toISOString(),
        seat: shownSeat(seat.session?.seat ?? factory),
      },
      seat: seatView({ ...seat, factory }),
    }),
  )
}

/**
 * Whose words a message is: the owner's when his screen brought it (`console`, which the Console listener holds only for a
 * request a tailnet device sent), else a program's or a person's on this host.
 */
const messageAuthor = (request: Request): 'owner' | 'host' => (callerOf(request) === 'console' ? 'owner' : 'host')

const ByNumber = z.object({ thread: ThreadNumber })
const ByRenewal = ByNumber.extend({ id: z.coerce.number().int().min(1) })

/** The plans chats hold are read off the whole roadmap, which a poll must not pay every few seconds. */
const PLANS_FRESH_MS = 30_000
/** How old the stored figures grow before they are renewed; a plan's progress moves by the ship. */
const PLANS_STORED_MS = 60_000
const PlanStates = z.array(
  z.tuple([
    z.string(),
    z.object({
      name: z.string(),
      built: z.number(),
      total: z.number(),
      steps: z.array(PlanStep),
      atOnce: z.number(),
      notLookedAt: z.string().optional(),
      // a figure stored before the read carried them is read again within a minute
      end: PlanEnd.nullable().default(null),
      next: z.string().nullable().default(null),
      now: PlanNow.pick({ state: true, sentence: true, since: true, holder: true, until: true }).nullable(),
    }),
  ]),
)
/** A card's progress moves while he looks at it, and only a chat with a landed plan pays for it. */
const CARDS_FRESH_MS = 8_000

/** The Console's polls of the chats' list are served a finished one this long; a change that moves it drops it at once. */
const LIST_FRESH_MS = 15_000
/** What no change announces shows within this. */
const LIST_STALE_MS = 60_000

/** A refusal inside the list's shared run: thrown out of it, so it is never kept. */
class ListRefused extends Error {
  constructor(readonly refusal: ThreadError | PortError) {
    super(refusal.kind)
  }
}

/** A figure's days are full ones, so a read of it holds for a while. */
const FIGURE_FRESH_MS = 600_000

/** About how many characters of English one token is. */
const CHARS_PER_TOKEN = 4

const marked = (done: Result<ThreadMarks, ThreadError | PortError>): Response =>
  done.ok ? Response.json(ThreadMarkView.parse(done.value)) : refused(done.error)

/**
 * A write on a chat by his screen, his token or the chat's own agent: another chat's agent is refused, and the answer is
 * the use case's.
 */
const onChat = async <T>(
  { request, thread }: { request: Request; thread: number },
  threads: Threads | undefined,
  view: z.ZodType,
  work: (chats: Threads) => Promise<Result<T, ThreadError | PortError>>,
): Promise<Response> => {
  const refusal = foreign(request, thread)
  if (refusal) return refusal
  if (!threads) return unwired()
  const done = await work(threads)
  return done.ok ? Response.json(view.parse(done.value)) : refused(done.error)
}

/** The chats over HTTP; unbound (the OpenAPI document alone), the routes answer 503. */
/** Whose a title is that this request gives: anyone but the owner and his team writes as an agent. */
const titleByOf = (request: Request): TitleBy => {
  const caller = callerOf(request)
  return caller === 'owner' || caller === 'console' || caller === 'member' ? 'owner' : 'agent'
}

export const threadRoutes = (
  threads: Threads | undefined,
  reads: ReadModelDeps | undefined,
  atWork: AtWorkReader,
  consoleUrl?: string,
  words?: Words,
) => {
  /** what the agents of probe chats were handed since the server started: a figure of the doctor's, read by nothing else */
  const probeTakes = new Map<number, { messages: number[]; tokens: number }[]>()
  const now = () => (reads?.now ?? (() => new Date()))()
  const horizon = async () => {
    if (!reads) throw new Error('the read models are not wired in this process')
    const [queue, productsFile] = await Promise.all([
      reads.queueReasons?.().catch(() => null),
      readProductsFile(reads.productsFile ?? DEFAULT_PRODUCTS_FILE),
    ])
    return { sql: reads.sql, options: { now: now(), queue, productsFile, seatTable: reads.seatTable, slate: slateOf } }
  }
  const readPlans = async (key: string) => {
    const { sql, options } = await horizon()
    return readChatPlans(sql, JSON.parse(key) as string[], options)
  }
  const readStates = async (key: string) => [...(await readPlans(key)).states]
  /** the rail asks on every page: where this process stores readings, the plans' figures are one of them */
  const planStates = sharedRun(readStates, { keepMs: PLANS_FRESH_MS })
  const storedStates =
    reads?.readings?.reading({
      name: 'chat-plan-states',
      everyMs: PLANS_STORED_MS,
      parse: (value) => PlanStates.parse(value),
      // figures of other plans would draw a chat that just took one without its bar until the next poll
      serves: (kept, asked) => {
        const held = new Set(JSON.parse(kept) as string[])
        return (JSON.parse(asked) as string[]).every((ref) => held.has(ref))
      },
      // a write outdates the figures, yet the list after his own click does not wait 2 s for them: what the click did to a
      // chat is read with the chat's facts, and a plan's progress is at most one poll behind
      freshAfterWrite: true,
      behindAfterWrite: true,
      read: readStates,
    }) ?? planStates
  /** a chat page's plans: its cards and its standing off one reading */
  const planPage = sharedRun(readPlans, { keepMs: CARDS_FRESH_MS })
  const workOf = async (
    thread: number,
    screen: boolean,
  ): Promise<Pick<ThreadView, 'work' | 'workCounts' | 'questions' | 'asked'>> => {
    if (!reads) return { work: [], workCounts: workCounts([]), questions: [], asked: null }
    const [byThread, asked] = await Promise.all([readChatWork(reads.sql, [thread]), readOpenAsk(reads.sql, thread)])
    const entries = byThread.get(thread) ?? []
    const work = await readWorkViews(reads.sql, entries, {
      // a finished answer is good enough for the chat page his screen shows
      atWork: () => atWork(`at-work|${screen ? 'poll' : 'fresh'}`),
      queue: queueNow,
      seatTable: reads.seatTable,
      keptPicture: reads.keptPicture,
      productsFile: reads.productsFile,
    })
    const open = entries.flatMap((entry) => (entry.group === 'done' ? [] : (entry.issue?.id ?? [])))
    return { work, workCounts: workCounts(entries), questions: await questionsOfIssues(reads.sql, open), asked }
  }
  const queueNow = async () => (await reads?.queueReasons?.().catch(() => null)) ?? null
  /** The chat's state and line, from the same facts as the list's. */
  const standingNow = async (
    thread: Thread,
    /** the figures the page already read, those of the chat's held plans among them */
    read?: ReadonlyMap<string, PlanFigures>,
  ): Promise<Pick<ThreadView, 'state' | 'sentence' | 'since' | 'head' | 'headFacts'>> => {
    if (!reads) return {}
    const [facts] = await readChatFacts(
      reads.sql,
      [thread],
      async (refs) =>
        read && refs.every((ref) => read.has(ref)) ? read : new Map(await planStates(JSON.stringify(refs.toSorted()))),
      queueNow,
    )
    if (!facts) return {}
    const at = now()
    const stands = standingOf(facts, at)
    return isTalk(thread) ? stands : { ...stands, ...headOf(facts, stands, at) }
  }
  // one run a figure and a chat's start a day: the key carries all the series depends on
  const figures = sharedRun(
    async (key: string) => {
      const [figure, madeAt] = JSON.parse(key) as [NonNullable<ThreadView['figure']>['key'], string, string]
      if (!reads) return null
      return readFigure(reads.sql, figure, { madeAt: new Date(madeAt), now: now(), epoch: reads.epoch ?? null })
    },
    { keepMs: FIGURE_FRESH_MS },
  )
  /** What the chat measures; a talk draws none. */
  const figureNow = async ({ thread, rhythm, plans }: ThreadPage): Promise<ThreadView['figure']> => {
    if (!reads || isTalk(thread)) return null
    const key = await figureOfChat(reads.sql, { rhythm: rhythm?.do ?? null, plans: plans.map((plan) => plan.plan) })
    if (key === null) return null
    return figures(JSON.stringify([key, thread.madeAt.toISOString(), now().toISOString().slice(0, 10)]))
  }
  /** The times of the faults the lines on a page are about, read now. */
  const traceViews = async (messages: ThreadPage['messages']): Promise<ReadonlyMap<number, ThreadTraceView>> => {
    const traced = messages.flatMap((m) => (m.trace?.fault ? [{ n: m.n, fault: m.trace.fault }] : []))
    if (!reads || traced.length === 0) return new Map()
    const { faults } = await readFaults(faultSources(reads), now())
    return new Map(
      traced.flatMap((one) => {
        const fault = faults.find((each) => each.id === one.fault)
        return fault ? [[one.n, { fault }] as const] : []
      }),
    )
  }
  /** A chat's page, its landed plans as they stand now; with no read models their lines stay lines. */
  const pageWithCards = async (done: ThreadPage, request: Request): Promise<Response> => {
    const screen = screenMode(request) === 'poll'
    const acts = [...done.own, ...done.messages.flatMap((m) => m.acts)]
    const refs = [...new Set(acts.flatMap((act) => landedPlan(act) ?? []))]
    const named = [...new Set(done.messages.flatMap((m) => m.card ?? []))]
    const factory = await threads?.factorySeat()
    if (!factory?.ok) return factory ? refused(factory.error) : unwired()
    // the page's parts are read beside each other: the plans are the slowest, and only the standing waits for them
    const planned =
      reads && refs.length > 0
        ? requestPart('thread.plan_cards', async () => {
            const held = await readHeldPlans(reads.sql, done.thread.thread)
            return planPage(JSON.stringify([...new Set([...refs, ...held])].toSorted()))
          })
        : Promise.resolve(undefined)
    const [plans, shown, work, stands, traces, figure] = await Promise.all([
      planned,
      reads && named.length > 0
        ? requestPart('thread.shown', () =>
            readShownCards(reads.sql, named, { minutesOf, keptPicture: reads.keptPicture }),
          )
        : new Map<string, ThreadShownView>(),
      requestPart('thread.work', () => workOf(done.thread.thread, screen)),
      requestPart('thread.standing', async () => standingNow(done.thread, (await planned)?.states)),
      requestPart('thread.traces', () => traceViews(done.messages)),
      requestPart('thread.figure', () => figureNow(done)),
    ])
    const cards = plans?.cards ?? new Map<string, ThreadPlanCard>()
    return page(done, work, figure, stands, factory.value, cards, traces, shown)
  }
  /** Stores a choice and answers the seat as it now stands. */
  const seated = async (number: number, done: Result<ThreadPage['seat'], ThreadError | PortError>) => {
    const factory = await threads?.factorySeat()
    if (!done.ok) return refused(done.error)
    if (!factory?.ok) return factory ? refused(factory.error) : unwired()
    return Response.json(
      ThreadSeatSetView.parse({ thread: number, seat: seatView({ ...done.value, factory: factory.value }) }),
    )
  }
  const choiceOf = ({ tier, effort }: { tier?: ChatTier | undefined; effort?: ChatEffort | undefined }) =>
    tier && effort ? { tier, effort } : null
  /** The chats' list, the view alone: each asker makes its own answer of it. Null: not wired. */
  const listRun = sharedRun(
    async (key: `${string}|${'poll' | 'fresh'}`): Promise<ThreadsView | null> => {
      if (!threads || !reads) return null
      const split = key.lastIndexOf('|')
      const { ended } = JSON.parse(key.slice(0, split)) as { ended?: number }
      const states = key.slice(split + 1) === 'poll' ? storedStates : planStates
      const [done, on] = await requestPart('threads.list', () => Promise.all([threads.list(), threads.products()]))
      if (!done.ok) throw new ListRefused(done.error)
      if (!on.ok) throw new ListRefused(on.error)
      const facts = await requestPart('threads.facts', () =>
        readChatFacts(
          reads.sql,
          done.value,
          async (refs) => new Map(await states(JSON.stringify(refs.toSorted()))),
          queueNow,
        ),
      )
      const chats = chatsOf({ now: now(), chats: facts, ended })
      const [seats, factory] = await Promise.all([
        threads.seats(chats.threads.map((chat) => chat.thread)),
        threads.factorySeat(),
      ])
      if (!seats.ok) throw new ListRefused(seats.error)
      if (!factory.ok) throw new ListRefused(factory.error)
      const held = new Map(seats.value.map((one) => [one.thread, one]))
      const listed = chats.threads.map((chat) => {
        const { chosen = null, session = null } = held.get(chat.thread) ?? {}
        return { ...chat, seat: seatView({ chosen, session, factory: factory.value }) }
      })
      return ThreadsView.parse({ ...chats, threads: listed, ...on.value })
    },
    { keepMs: LIST_FRESH_MS, staleMs: LIST_STALE_MS, keeps: polled.keeps, movedBy: KEPT_READS.threads },
  )
  return new Elysia({ prefix: '/v1' })
    .get(
      '/threads',
      async ({ query, request }) => {
        try {
          const view = await listRun(`${JSON.stringify({ ended: query.ended })}|${pollMode(request)}`)
          return view ? Response.json(view) : unwired()
        } catch (error) {
          if (error instanceof ListRefused) return refused(error.refusal)
          throw error
        }
      },
      {
        query: ThreadListQuery,
        response: { 200: ThreadsView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.list',
          summary:
            'the chats by product, each with its state, one line and progress; --ended <days> adds the ended ones',
        },
      },
    )
    .get(
      '/threads/tiers',
      async () => {
        if (!threads) return unwired()
        const done = await threads.tiers()
        return done.ok ? Response.json(ThreadTiersView.parse(done.value)) : refused(done.error)
      },
      {
        response: { 200: ThreadTiersView, ...errorResponses(503) },
        detail: {
          operationId: 'thread.tiers',
          summary:
            "the tiers and efforts a chat may be set to, the factory's own marked, and why one cannot be served now",
        },
      },
    )
    .put(
      '/threads/:thread/seat',
      async ({ params, body, request }) => {
        const refusal = foreign(request, params.thread)
        if (refusal) return refusal
        if (!threads) return unwired()
        return seated(params.thread, await threads.setSeat(params.thread, choiceOf(body)))
      },
      {
        params: ByNumber,
        body: ThreadSeatBody,
        response: { 200: ThreadSeatSetView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.seat',
          summary: 'set the tier and effort a chat answers with from his next message; --default gives it back',
        },
      },
    )
    .post(
      '/threads/:thread/probe-seat',
      async ({ params, body }) => {
        if (!threads) return unwired()
        return seated(params.thread, await threads.probeSeat(params.thread, choiceOf(body)))
      },
      {
        params: ByNumber,
        body: ThreadSeatBody,
        response: { 200: ThreadSeatSetView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.probe-seat', summary: 'set the tier and effort of a probe chat; no other chat' },
      },
    )
    .post(
      '/threads/:thread/read',
      async ({ params, body }) => (threads ? marked(await threads.markRead(params.thread, body.n)) : unwired()),
      {
        params: ByNumber,
        body: ThreadReadBody,
        response: { 200: ThreadMarkView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.read', summary: 'mark a chat read up to message n; never moves back' },
      },
    )
    .post(
      '/threads/:thread/unread',
      async ({ params }) => (threads ? marked(await threads.markUnread(params.thread)) : unwired()),
      {
        params: ByNumber,
        response: { 200: ThreadMarkView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.unread',
          'x-cli': { hidden: true },
          summary: 'mark a chat as new again; thread read takes it back',
        },
      },
    )
    .post(
      '/threads/:thread/retry',
      async ({ params }) => {
        if (!threads) return unwired()
        const done = await threads.retry(params.thread)
        return done.ok ? Response.json(ThreadRetryView.parse(done.value)) : refused(done.error)
      },
      {
        params: ByNumber,
        response: { 200: ThreadRetryView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.retry',
          summary: "Try again: the chat's waiting messages get new starts",
        },
      },
    )
    .post(
      '/threads/:thread/stop',
      async ({ params }) => {
        if (!threads) return unwired()
        const done = await threads.stop(params.thread)
        return done.ok ? Response.json(ThreadStopView.parse(done.value)) : refused(done.error)
      },
      {
        params: ByNumber,
        response: { 200: ThreadStopView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.stop',
          summary: "Stop: end the turn of the chat's agent; its open messages wait until he goes on",
        },
      },
    )
    .post(
      '/threads/:thread/probe-stop',
      async ({ params }) => {
        if (!threads) return unwired()
        const done = await threads.probeStop(params.thread)
        return done.ok ? Response.json(ThreadStopView.parse(done.value)) : refused(done.error)
      },
      {
        params: ByNumber,
        response: { 200: ThreadStopView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.probe-stop', summary: 'press Stop in a probe chat; no other chat' },
      },
    )
    .post(
      '/threads/:thread/pin',
      async ({ params }) => (threads ? marked(await threads.pin(params.thread, true)) : unwired()),
      {
        params: ByNumber,
        response: { 200: ThreadMarkView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.pin', summary: 'keep a chat in the rail' },
      },
    )
    .post(
      '/threads/:thread/unpin',
      async ({ params }) => (threads ? marked(await threads.pin(params.thread, false)) : unwired()),
      {
        params: ByNumber,
        response: { 200: ThreadMarkView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.unpin', summary: 'take a chat off the pinned ones' },
      },
    )
    .post(
      '/threads/:thread/put-away',
      async ({ params }) => (threads ? marked(await threads.putAway(params.thread, true)) : unwired()),
      {
        params: ByNumber,
        response: { 200: ThreadMarkView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.put-away', summary: 'take an ended chat out of the rail' },
      },
    )
    .post(
      '/threads/:thread/put-back',
      async ({ params }) => (threads ? marked(await threads.putAway(params.thread, false)) : unwired()),
      {
        params: ByNumber,
        response: { 200: ThreadMarkView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.put-back', summary: 'bring an ended chat back into the rail' },
      },
    )
    .post(
      '/threads',
      async ({ body, request }) => {
        if (!threads) return unwired()
        if ((body.tier === undefined) !== (body.effort === undefined))
          return failure(422, 'give the tier and the effort together, or neither', 'invalid_request')
        const done = await threads.create({
          id: body.id,
          text: body.text,
          product: body.product ?? null,
          products: body.products ?? [],
          ...(body.newProduct === undefined ? {} : { newProduct: body.newProduct }),
          ...(body.files === undefined ? {} : { files: body.files }),
          ...(body.about === undefined ? {} : { about: body.about }),
          ...(body.tier && body.effort ? { seat: { tier: body.tier, effort: body.effort } } : {}),
          author: messageAuthor(request),
          ...viaHermes(request),
        })
        return done.ok ? pageWithCards(done.value, request) : refused(done.error)
      },
      {
        body: ThreadNewBody,
        response: { 200: ThreadView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.new',
          summary: 'begin a chat with its first message; the same --id again answers the same chat',
        },
      },
    )
    .post(
      '/threads/open',
      async ({ request, body }) => {
        if (!threads) return unwired()
        const done = await threads.open({
          ...body,
          plans: body.plans ?? [],
          agent: callerOf(request) === 'thread',
          titleBy: titleByOf(request),
        })
        return done.ok ? pageWithCards(done.value, request) : refused(done.error)
      },
      {
        body: ThreadOpenBody,
        response: { 200: ThreadView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.open',
          summary: 'open a chat with a title, notes and plans and no message; its first message starts the agent',
        },
      },
    )
    .post(
      '/threads/files',
      async ({ body }) => {
        if (!threads) return unwired()
        const done = await threads.keepFile(body.data)
        return done.ok ? Response.json(ThreadFileView.parse(done.value)) : refused(done.error)
      },
      {
        body: ThreadFileBody,
        response: { 200: ThreadFileView, ...errorResponses(422, 503) },
        detail: { operationId: 'thread.file-put', 'x-cli': { hidden: true } },
      },
    )
    .get(
      '/threads/files/:sha',
      async ({ params }) => {
        if (!threads) return unwired()
        const found = ThreadFileSha.safeParse(params.sha).success ? await threads.file(params.sha) : null
        if (!found) return failure(404, 'no picture', 'not_found')
        return new Response(Uint8Array.from(found.bytes), {
          // the address is the content's hash, so it never answers anything else
          headers: {
            'content-type': `image/${pictureTypeOfName(found.name)}`,
            'x-content-type-options': 'nosniff',
            'cache-control': 'private, max-age=31536000, immutable',
          },
        })
      },
      {
        params: z.object({ sha: z.string() }),
        response: errorResponses(404, 503),
        detail: { operationId: 'thread.file', 'x-cli': { hidden: true } },
      },
    )
    .post(
      '/threads/say',
      async ({ body, request }) => {
        if (!threads) return unwired()
        const told = callerOf(request) === 'iris' ? await toldByIris(body, request, words) : toldOf(body, request)
        if (told instanceof Response) return told
        if (typeof told === 'string') return failure(422, told, 'invalid_request')
        const done = await threads.said(told)
        if (!done.ok) return refused(done.error)
        const { thread, title, opened } = done.value
        const url = consoleUrl && `${consoleUrl.replace(/\/+$/, '')}/chats/${thread}`
        const sentence = `${opened ? 'Opened' : 'Put into'} chat ${thread} "${title}".`
        return Response.json(ThreadOwnerSaidView.parse({ ...done.value, ...(url ? { url } : {}), sentence }))
      },
      {
        body: ThreadOwnerSayBody,
        response: { 200: ThreadOwnerSaidView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.tell',
          // the Iris server's field: no CLI caller holds its token
          'x-cli': { omit: ['memo'] },
          summary:
            'put his sentence into the chat it belongs to (the one that holds the plan, else the last talked, else a new one); Hermes naming his spoken memo may leave out --text, --id and --to; the same --id again is one message',
        },
      },
    )
    .post(
      '/threads/say/undo',
      async ({ body, request }) => {
        if (!threads) return unwired()
        const done = await threads.unsay(body.id, messageAuthor(request), callerOf(request) === 'hermes')
        return done.ok ? Response.json(ThreadUnsaidView.parse(done.value)) : refused(done.error)
      },
      {
        body: ThreadUnsayBody,
        response: { 200: ThreadUnsaidView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.unsay', summary: 'take a told sentence back while the agent has not taken it' },
      },
    )
    .post(
      '/threads/probe',
      async ({ body }) => {
        if (!threads) return unwired()
        const done = await askProbe(threads, body)
        return done.ok ? Response.json(ThreadProbeView.parse(done.value)) : refused(done.error)
      },
      {
        body: ThreadProbeBody,
        response: { 200: ThreadProbeView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.probe',
          summary: "say one fixed text of a probe in a probe chat: what 'thread doctor' sends",
        },
      },
    )
    .post(
      '/threads/:thread/probe-end',
      async ({ params }) => {
        if (!threads) return unwired()
        const done = await threads.end(params.thread, { agent: false, probe: true })
        if (!done.ok) return refused(done.error)
        const takes = probeTakes.get(params.thread) ?? []
        return Response.json(ThreadProbeEndedView.parse({ thread: params.thread, takes }))
      },
      {
        params: ByNumber,
        response: { 200: ThreadProbeEndedView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.probe-end', summary: 'end a probe chat and its agent; no other chat' },
      },
    )
    .get(
      '/threads/:thread',
      async ({ params, query, request }) => {
        if (!threads) return unwired()
        const done = await requestPart('thread.read', () => threads.read(params.thread, query))
        return done.ok ? pageWithCards(done.value, request) : refused(done.error)
      },
      {
        params: ByNumber,
        query: ThreadQuery,
        response: { 200: ThreadView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.show',
          summary: 'a chat, its messages oldest first, each with its state',
        },
      },
    )
    .post(
      '/threads/:thread/messages',
      async ({ params, body, request }) => {
        if (!threads) return unwired()
        const done = await threads.send(params.thread, {
          id: body.id,
          text: body.text,
          ...(body.plan === undefined ? {} : { plan: body.plan }),
          ...(body.answers === undefined ? {} : { answers: body.answers }),
          ...(body.files === undefined ? {} : { files: body.files }),
          ...(body.about === undefined ? {} : { about: body.about }),
          ...(body.points === undefined ? {} : { points: body.points }),
          author: messageAuthor(request),
          ...viaHermes(request),
        })
        return done.ok ? Response.json(ThreadMessageView.parse(view(done.value))) : refused(done.error)
      },
      {
        params: ByNumber,
        body: ThreadSendBody,
        response: { 200: ThreadMessageView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.send',
          summary: 'store a message in a chat; the same --id again answers the stored one',
        },
      },
    )
    .post(
      '/threads/:thread/take',
      async ({ params, request }) => {
        const refusal = foreign(request, params.thread)
        if (refusal) return refusal
        if (!threads) return unwired()
        const done = await threads.take(params.thread, { agent: callerOf(request) === 'thread' })
        if (!done.ok) return refused(done.error)
        const { messages, left, wrong, state, ask } = done.value
        const take = ThreadTakeView.parse({
          thread: params.thread,
          state,
          ask,
          messages: messages.map((m) => ({ ...view(m), again: m.again })),
          left,
          wrong,
        })
        if (messages.some((m) => m.author === 'probe')) {
          const tokens = Math.round(threadTakeText(take, 'probe').length / CHARS_PER_TOKEN)
          const before = probeTakes.get(params.thread) ?? []
          probeTakes.set(params.thread, [...before, { messages: messages.map((m) => m.n), tokens }])
        }
        return Response.json(take)
      },
      {
        params: ByNumber,
        response: { 200: ThreadTakeView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.take',
          summary: "take the unanswered messages of a chat, oldest first: the agent's receipt",
        },
      },
    )
    .get(
      '/threads/:thread/notes',
      async ({ params, request }) => {
        if (!threads) return unwired()
        const done = await threads.notes(params.thread, {
          agent: callerOf(request) === 'thread' && threadOf(request) === params.thread,
        })
        if (!done.ok) return refused(done.error)
        const { at, ...notes } = done.value
        return Response.json(
          ThreadNotesView.parse({ ...notes, thread: params.thread, at: at.toISOString(), note: null }),
        )
      },
      {
        params: ByNumber,
        response: { 200: ThreadNotesView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.notes',
          summary: "a chat's page of notes; --write takes the whole page on stdin",
        },
      },
    )
    .get(
      '/threads/:thread/notes/versions',
      async ({ params }) => {
        if (!threads) return unwired()
        const done = await threads.noteVersions(params.thread)
        if (!done.ok) return refused(done.error)
        const versions = done.value.map(({ at, ...version }) => ({ ...version, at: at.toISOString() }))
        return Response.json(ThreadNoteVersionsView.parse({ thread: params.thread, versions }))
      },
      {
        params: ByNumber,
        response: { 200: ThreadNoteVersionsView, ...errorResponses(404, 409, 422, 503) },
        detail: { hide: true, operationId: 'thread.note-versions' },
      },
    )
    .get(
      '/threads/:thread/renewals/:id',
      async ({ params }) => {
        if (!threads) return unwired()
        const done = await threads.told(params.thread, params.id)
        return done.ok ? Response.json(ThreadToldView.parse({ ...params, ...done.value })) : refused(done.error)
      },
      {
        params: ByRenewal,
        response: { 200: ThreadToldView, ...errorResponses(404, 409, 422, 503) },
        detail: { hide: true, operationId: 'thread.told' },
      },
    )
    .put(
      '/threads/:thread/notes',
      async ({ params, body, request }) => {
        const refusal = foreign(request, params.thread)
        if (refusal) return refusal
        if (!threads) return unwired()
        const done = await threads.writeNotes(params.thread, {
          text: body.text,
          ...(body.base === undefined ? {} : { base: body.base }),
          author: noteAuthor(request),
        })
        if (!done.ok) return refused(done.error)
        const { at, ...notes } = done.value
        return Response.json(ThreadNotesView.parse({ ...notes, thread: params.thread, at: at.toISOString() }))
      },
      {
        params: ByNumber,
        body: ThreadNotesBody,
        response: { 200: ThreadNotesView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.write-notes',
          summary: "write a chat's page of notes: the whole page, at most 8000 characters",
        },
      },
    )
    .post(
      '/threads/:thread/name',
      async ({ params, body, request }) => {
        const refusal = foreign(request, params.thread)
        if (refusal) return refusal
        if (!threads) return unwired()
        const done = await threads.name(params.thread, body.title, {
          agent: callerOf(request) === 'thread',
          titleBy: titleByOf(request),
        })
        return done.ok ? Response.json(ThreadNamedView.parse(done.value)) : refused(done.error)
      },
      {
        params: ByNumber,
        body: ThreadNameBody,
        response: { 200: ThreadNamedView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.name',
          summary: 'give a chat its title: its agent at most 32 characters, anyone else at most 60',
        },
      },
    )
    .post(
      '/threads/:thread/rhythm',
      async ({ params, body, request }) => {
        const refusal = foreign(request, params.thread)
        if (refusal) return refusal
        // his screen ends a clock and never sets one: a look starts an agent (`docs/operations.md` "The Console listener")
        if (callerOf(request) === 'console' && !body.off)
          return failure(403, 'the Console takes a rhythm away and sets none', 'forbidden')
        if (!threads) return unwired()
        const { do: what, every, until, from, to, off } = body
        const done = await threads.rhythm(params.thread, { every, until, from, to, what, off })
        if (!done.ok) return refused(done.error)
        const { thread, rhythm } = done.value
        return Response.json(ThreadRhythmView.parse({ thread, rhythm: rhythmView(rhythm) }))
      },
      {
        params: ByNumber,
        body: ThreadRhythmBody,
        response: { 200: ThreadRhythmView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.rhythm',
          summary: "set a chat's clock: a look every interval until an end date; off takes it away",
        },
      },
    )
    .post(
      '/threads/:thread/landed',
      async ({ params, body, request }) => {
        const refusal =
          callerOf(request) === 'thread'
            ? foreign(request, params.thread)
            : failure(403, "a landing is the chat's agent's own to tell", 'forbidden')
        if (refusal) return refusal
        if (!threads) return unwired()
        const done = await threads.landed(params.thread, body)
        return done.ok ? Response.json(ThreadLandedView.parse(done.value)) : refused(done.error)
      },
      {
        params: ByNumber,
        body: ThreadLandedBody,
        response: { 200: ThreadLandedView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.landed',
          summary: 'tell the chat a plan its agent landed; the same commit again is the same act',
        },
      },
    )
    .post(
      '/threads/:thread/show',
      async ({ params, body, request }) =>
        onChat({ request, thread: params.thread }, threads, ThreadPutView, (chats) => chats.show(params.thread, body)),
      {
        params: ByNumber,
        body: ThreadPutBody,
        response: { 200: ThreadPutView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.put',
          summary: "put a picture, a document or a shipped Issue in a chat (what 'thread show <thing>' sends)",
        },
      },
    )
    .post(
      '/threads/:thread/say',
      async ({ params, body, request }) => {
        const refusal = foreign(request, params.thread)
        if (refusal) return refusal
        if (!threads) return unwired()
        const done = await threads.say(params.thread, body)
        if (!done.ok) return refused(done.error)
        const { message, stored } = done.value
        return Response.json(ThreadSaidView.parse({ message: view(message), stored }))
      },
      {
        params: ByNumber,
        body: ThreadSayBody,
        response: { 200: ThreadSaidView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.say',
          summary: 'say a question or news in a chat; a question with --to closes that message',
        },
      },
    )
    .post(
      '/threads/:thread/end',
      async ({ params, body, request }) => {
        const { out, waits, yours } = body
        const lines =
          out !== undefined && waits !== undefined && yours !== undefined ? { out, waits, yours } : undefined
        return onChat({ request, thread: params.thread }, threads, ThreadEndedView, (chats) =>
          chats.end(params.thread, { lines, agent: callerOf(request) === 'thread' }),
        )
      },
      {
        params: ByNumber,
        body: ThreadEndBody,
        response: { 200: ThreadEndedView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.end', summary: 'close a chat with three lines; a message opens it again' },
      },
    )
    .post(
      '/threads/:thread/reopen',
      async ({ params, request }) =>
        onChat({ request, thread: params.thread }, threads, ThreadReopenedView, (chats) => chats.reopen(params.thread)),
      {
        params: ByNumber,
        response: { 200: ThreadReopenedView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.reopen', summary: 'take an end back; no agent is started' },
      },
    )
    .post(
      '/threads/:thread/split',
      async ({ params, body, request }) =>
        onChat({ request, thread: params.thread }, threads, ThreadSplitView, (chats) =>
          chats.split(params.thread, body),
        ),
      {
        params: ByNumber,
        body: ThreadSplitBody,
        response: { 200: ThreadSplitView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.split',
          summary: 'a new chat from message n with the notes; from a talk, with all said up to its answer',
        },
      },
    )
    .get(
      '/threads/search',
      async ({ query }) => {
        if (!threads) return unwired()
        const done = await threads.find(query.q)
        if (!done.ok) return refused(done.error)
        return Response.json(
          ThreadFindView.parse({
            results: done.value.map(({ thread, title, product, endedAt, where, n, passage, at }) => ({
              thread,
              title,
              product,
              ended: endedAt !== null,
              where,
              n,
              passage,
              at: at.toISOString(),
            })),
          }),
        )
      },
      {
        query: ThreadFindQuery,
        response: { 200: ThreadFindView, ...errorResponses(422, 503) },
        detail: {
          operationId: 'thread.find',
          summary: 'the chats that hold these words: title first, then his words, then the agent’s',
          'x-cli': { args: ['q'] },
        },
      },
    )
    .post(
      '/threads/:thread/join',
      async ({ params, body, request }) =>
        onChat({ request, thread: params.thread }, threads, ThreadJoinedView, (chats) =>
          chats.join(params.thread, body),
        ),
      {
        params: ByNumber,
        body: ThreadJoinBody,
        response: { 200: ThreadJoinedView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.join', summary: 'go on in another chat: plans, rhythm and open messages move' },
      },
    )
    .post(
      '/threads/:thread/undo',
      async ({ params, request }) =>
        onChat({ request, thread: params.thread }, threads, ThreadUndoView, (chats) => chats.undo(params.thread)),
      {
        params: ByNumber,
        response: { 200: ThreadUndoView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.undo',
          summary: 'within the hour: put a joined chat back, or a split one back where it came from',
        },
      },
    )
    .post(
      '/threads/:thread/move',
      async ({ params, body, request }) =>
        onChat({ request, thread: params.thread }, threads, ThreadMovedView, (chats) =>
          chats.move(params.thread, body),
        ),
      {
        params: ByNumber,
        body: ThreadMoveBody,
        response: { 200: ThreadMovedView, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'thread.move', summary: 'give a chat another home product' },
      },
    )
    .post(
      '/threads/:thread/pass',
      async ({ params, body, request }) =>
        onChat({ request, thread: params.thread }, threads, ThreadPassedView, (chats) =>
          chats.pass(params.thread, { n: body.n, to: body.to, fresh: body.new }),
        ),
      {
        params: ByNumber,
        body: ThreadPassBody,
        response: { 200: ThreadPassedView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.pass',
          summary: 'hand a message to another chat (--to) or to a new one (--new)',
        },
      },
    )
}
