/**
 * The owner's chats as a list (`GET /v1/threads`): where each stands, one line made from facts (never a cut answer, and
 * none an agent keeps up to date), and whether it belongs in the rail. `chatsOf` is pure over facts; `readChatFacts` reads them in a fixed number of queries, however
 * many chats there are. Which chats are on is `app/threads.ts`'s to say: a chat it leaves out is never read here.
 */
import {
  CHATS_SHOWN_MAX,
  CHAT_HEAD_MAX,
  CHAT_SENTENCE_MAX,
  ENDED_CHAT_DAYS,
  isTalk,
  NOTHING_NEW,
  RHYTHM_IDS,
  type ChatState,
  type PlanNow,
  type PlanEnd,
  type PlanStep,
  REASON_COUNT_WORDS,
  reasonOf,
  type ThreadListItemView,
  type ThreadPlanCard,
  type ThreadsView,
  type ThreadWorkCounts,
  holdKindOf,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { END_IDS, ENDED_BY_HIM } from '../kernel/end-ids.ts'
import { RETIRED_IDS } from '../kernel/retired-ids.ts'
import type { Thread } from '../domains/threads/thread.ts'
import { isStalled, readChatWork, type WorkEntry, workCounts } from './chat-work.ts'
import type { QueueReasons } from './flow.ts'
import { type HorizonOptions, readPlans, type SlateOf } from './horizon.ts'
import { readGroupCounts } from './plan-group.ts'
import { requestPart } from '../kernel/telemetry.ts'
import { readChainRead, readPlanGraphShared } from './plan-graph.ts'
import { readPlanRoadmap } from './plan-roadmap.ts'
import { readPlanRows } from './plan-rows.ts'
import { cut, openingOf } from './plain.ts'
import { loadProjects } from './project-page.ts'
import { storedPlanName } from './short-name.ts'

const DAY_MS = 86_400_000

/** A plan a chat holds, as far as the list reads it. */
export interface ChatPlan {
  /** `<project>/<plan>` */
  ref: string
  since: Date
  name: string
  built: number
  total: number
  steps: PlanStep[]
  atOnce: number
  end: PlanEnd | null
  ifStarted?: PlanEnd | undefined
  notLookedAt?: string | undefined
  /** null for a plan with no open row */
  now: Pick<PlanNow, 'state' | 'sentence' | 'since' | 'holder' | 'until'> | null
}

export type PlanFigures = Omit<ChatPlan, 'since' | 'ref'>

interface Said {
  text: string
  at: Date
}

/** How much of the waiting work one reason holds, in the reason table's word; `until`: when the first timed one ends. */
export interface WorkWait {
  word: string
  count: number
  until: Date | null
}

/** Said for a queued change while the queue cannot be read: no word of the table would be known to be true. */
const UNREAD = 'reason unread'

/** A change's word of the reason table; one not filed, or queued with nothing holding it, is not started. */
function wordOf({ issue }: WorkEntry, queue: QueueReasons | null): string {
  if (issue?.state === 'queued' && queue === null) return UNREAD
  const queueKind = issue?.state === 'queued' ? (holdKindOf(queue?.get(issue.id)) ?? undefined) : undefined
  const reason =
    issue?.state === 'waiting'
      ? reasonOf({ state: 'waiting', waitReason: issue.wait_reason })
      : queueKind === undefined
        ? null
        : reasonOf({ state: 'queued', queueKind })
  return reason?.word ?? REASON_COUNT_WORDS.notStarted
}

/** The oldest thing of its work that asks him. */
function workAskOf(entries: readonly WorkEntry[]): Said | null {
  const asks = entries.flatMap((entry) =>
    entry.group === 'asks' && entry.question !== null && entry.issue?.since
      ? [{ text: entry.question, at: entry.issue.since }]
      : [],
  )
  return asks.toSorted((a, b) => a.at.getTime() - b.at.getTime())[0] ?? null
}

function workWaitOf(entries: readonly WorkEntry[], queue: QueueReasons | null): WorkWait | null {
  const waiting = entries.filter((entry) => entry.group === 'waits')
  if (waiting.length === 0) return null
  // a date he can read says the most, then whatever holds the most of them
  const byWord = [...Map.groupBy(waiting, (entry) => wordOf(entry, queue))].map(([word, same]) => {
    const ends = same.flatMap((entry) => entry.issue?.wait_until ?? [])
    return { word, count: same.length, until: ends.toSorted((a, b) => a.getTime() - b.getTime())[0] ?? null }
  })
  return byWord.toSorted((a, b) => Number(b.until !== null) - Number(a.until !== null) || b.count - a.count)[0] ?? null
}

/** What the record holds about one chat. */
export interface ChatFacts {
  chat: Thread
  endWhy: string | null
  /** the three lines of its ending; null: none were written */
  endWords: string | null
  pinned: boolean
  /** the newest question with no message of the owner after it */
  question: Said | null
  /** the oldest unanswered message the runner holds back */
  held: { why: string; at: Date } | null
  /** since when the oldest unanswered message waits */
  openSince: Date | null
  /** a message of his stands stopped: he pressed Stop and has not gone on */
  stopped?: boolean
  /** the live session, if any */
  session: { background: boolean; since: Date | null } | null
  /** when the newest answer or news he has not read was stored */
  unread: Date | null
  /** an answer, question or news newer than he has read */
  new: boolean
  /** the newest message of any kind */
  lastAt: Date | null
  /** the newest message of his */
  hisAt: Date | null
  /** when he last read it */
  openedAt: Date | null
  plans: ChatPlan[]
  /** what it ordered or holds, by where it stands */
  workCounts: ThreadWorkCounts
  /** the question of what it ordered that asks him longest */
  workAsk: Said | null
  /** how many changes it ordered are stalled */
  workStuck: number
  /** why what it ordered waits */
  workWait: WorkWait | null
}

/** A sentence of the list, cut at a word only past what the wire takes: the page cuts it by its width. */
const short = (text: string): string => cut(text, CHAT_SENTENCE_MAX, 0)

/** What the runner holds a message back for, in words; a reason it has no word for is said as written. */
const heldWords = (why: string): string => (why === 'draft' ? 'Waits: an unsent text is in its terminal' : why)

function lasted(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`
}

/** He pressed Stop, nothing else of his waits, and the helpers it started still run: that time is not the chat's work. */
const stoppedWithHelpers = (facts: ChatFacts): boolean =>
  facts.stopped === true && facts.openSince === null && facts.session?.background === true

const atWork = (facts: ChatFacts): boolean =>
  facts.session !== null && (facts.openSince !== null || facts.session.background) && !stoppedWithHelpers(facts)

const BUSY_PLAN: readonly string[] = ['building', 'waiting', 'proving']

/** The plan that speaks for the chat: one that waits for him, one being built, one that waits, else the one held last. */
function planOf(plans: readonly ChatPlan[]): ChatPlan | undefined {
  const newest = plans.filter((plan) => plan.now).toSorted((a, b) => b.since.getTime() - a.since.getTime())
  return (
    newest.find(planAsks) ??
    BUSY_PLAN.map((state) => newest.find((plan) => plan.now?.state === state)).find(Boolean) ??
    newest[0]
  )
}

const planAsks = (plan: ChatPlan | undefined): boolean => plan?.now?.state === 'waiting' && plan.now.holder === 'you'

function stateOfChat(facts: ChatFacts): { state: ChatState; since: Date } {
  const { chat, question, workAsk, held, workCounts: counts } = facts
  const quietSince = facts.lastAt ?? chat.madeAt
  if (chat.endedAt) return { state: 'ended', since: chat.endedAt }
  if (question) return { state: 'asks', since: question.at }
  if (workAsk) return { state: 'asks', since: workAsk.at }
  const plan = planOf(facts.plans)
  const planSince = plan?.now?.since ? new Date(plan.now.since) : (plan?.since ?? quietSince)
  // what asks him is a matter of Yours, counted with its work: a plan that names him and has none there asks nothing
  if (counts.asks > 0) return { state: 'asks', since: planAsks(plan) ? planSince : quietSince }
  if (held) return { state: 'stuck', since: held.at }
  if (atWork(facts)) return { state: 'works', since: facts.openSince ?? facts.session?.since ?? quietSince }
  if (counts.atWork > 0) return { state: 'works', since: quietSince }
  if (plan?.now && BUSY_PLAN.includes(plan.now.state)) return { state: 'waits', since: planSince }
  if (counts.waits > 0) return { state: 'waits', since: quietSince }
  if (facts.new) return { state: 'back', since: facts.unread ?? quietSince }
  return { state: 'quiet', since: quietSince }
}

/** A time as the line says it, in `zone` (left out: the host's): today `14:05`, else `29 Dec`. */
function whenWords(at: Date, now: Date, zone: string | undefined): string {
  const day = (of: Date) => of.toLocaleDateString('en-GB', { timeZone: zone, day: 'numeric', month: 'short' })
  return day(at) === day(now)
    ? at.toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' })
    : day(at)
}

/** `7 wait: not started`, `30 wait, 2 on a timer until 14:05`. */
function waitWords(waits: number, wait: WorkWait | null, now: Date, zone: string | undefined): string {
  const head = `${waits} ${waits === 1 ? 'waits' : 'wait'}`
  if (!wait) return head
  const words = wait.until ? `${wait.word} until ${whenWords(wait.until, now, zone)}` : wait.word
  return wait.count === waits ? `${head}: ${words}` : `${head}, ${wait.count} ${words}`
}

/**
 * The line, made from facts, the first that fits: the open question; what is at work and waits; what is done and for
 * him; what it waits for and until when; else when he last wrote. No answer of the agent is ever cut into it.
 */
function sentenceOf(
  facts: ChatFacts,
  { state, since }: { state: ChatState; since: Date },
  now: Date,
  zone: string | undefined,
): string {
  // an ended chat says what came out; a joined one has no lines and says where it went on
  const ended = state === 'ended' ? (/^Out: (.*)$/m.exec(facts.endWords ?? '')?.[1] ?? facts.endWhy) : null
  if (ended) return short(ended.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'))
  const { question, workAsk, held, workCounts: counts, workWait } = facts
  const open = state === 'ended' ? null : (question ?? workAsk)
  if (open) return short(openingOf(open.text))
  if (held && state === 'stuck') return short(heldWords(held.why))
  const plan = planOf(facts.plans)
  const planLine = plan?.now?.sentence
  if (state === 'asks' && planAsks(plan) && planLine) return short(planLine)
  if (counts.atWork > 0 && state === 'works')
    return counts.waits > 0
      ? `${counts.atWork} at work, ${waitWords(counts.waits, null, now, zone)}`
      : `${counts.atWork} at work`
  if (state === 'works') return `Working for ${lasted(now.getTime() - since.getTime())}`
  if (stoppedWithHelpers(facts)) return 'Stopped. Its helpers finish.'
  if (facts.stopped) return 'You stopped this'
  if (counts.done > 0 && (counts.asks > 0 || (state !== 'waits' && state !== 'ended')))
    return counts.asks > 0 ? `${counts.done} done, ${counts.asks} for you` : `${counts.done} done`
  if (counts.asks > 0) return `${counts.asks} for you`
  // a date the plan waits for says more than the queue its other steps stand in
  if (state === 'waits' && planLine && (plan?.now?.until || counts.waits === 0)) return short(planLine)
  if (state === 'waits') return short(waitWords(counts.waits, workWait, now, zone))
  if (facts.hisAt) return `You wrote ${whenWords(facts.hisAt, now, zone)}`
  return facts.lastAt === null ? 'Nothing said yet' : 'You have not written here'
}

/** Where one chat stands: its state, its line, since when. */
export function standingOf(
  facts: ChatFacts,
  now: Date,
  zone?: string,
): { state: ChatState; sentence: string; since: string } {
  const stands = stateOfChat(facts)
  return { state: stands.state, sentence: sentenceOf(facts, stands, now, zone), since: stands.since.toISOString() }
}

const HEAD_WORDS: Record<ChatState, string> = {
  asks: 'It asks you',
  stuck: 'Stuck',
  works: 'Working',
  waits: 'Waiting',
  back: 'Something new for you',
  quiet: 'Nothing is open',
  ended: 'Ended',
}

/** How far what it holds has come, in the changes its side counts (a step with no Issue is one); null: it holds none. */
function progressOf({ workCounts: counts }: ChatFacts): string | null {
  const changes = counts.asks + counts.atWork + counts.waits + counts.done
  if (changes === 0) return null
  return `${counts.done} of ${changes} ${changes === 1 ? 'change is' : 'changes are'} done`
}

/** The head of a chat: where it stands as a sentence, and one line of facts under it. */
export function headOf(
  facts: ChatFacts,
  stands: { state: ChatState; sentence: string },
  now: Date,
  zone?: string,
): { head: string; headFacts: string; headWrong?: string } {
  const progress = progressOf(facts)
  const { asks } = facts.workCounts
  const stuck = facts.workStuck
  const wrong =
    stuck > 0
      ? `${stuck === 1 ? 'one is' : `${stuck} are`} stuck`
      : asks > 0
        ? `${asks === 1 ? 'one waits' : `${asks} wait`} for you`
        : null
  const answering = stands.state === 'works' && atWork(facts) && facts.hisAt
  return {
    head: progress ?? HEAD_WORDS[stands.state],
    ...(progress === null || wrong === null ? {} : { headWrong: wrong }),
    headFacts: answering
      ? `Working on your words of ${whenWords(answering, now, zone)}.`
      : cut(stands.sentence, CHAT_HEAD_MAX, 0),
  }
}

/** Products first, then new products by name, then those over several. */
const rankOfPlace = (chat: Thread): number => (chat.product === null ? (chat.newProduct === null ? 2 : 1) : 0)

/** The first talk leads the list and the rail until it ends. */
const isFirst = (chat: Pick<Thread, 'standing'>, ended: boolean): boolean => chat.standing && !ended

/** By product, and inside one the newest made first: a chat never moves. */
const inPlace = (a: Thread, b: Thread): number =>
  Number(isFirst(b, b.endedAt !== null)) - Number(isFirst(a, a.endedAt !== null)) ||
  rankOfPlace(a) - rankOfPlace(b) ||
  (a.product ?? a.newProduct ?? '').localeCompare(b.product ?? b.newProduct ?? '', 'en') ||
  b.thread - a.thread

interface Listed {
  item: Omit<ThreadListItemView, 'shown' | 'seat'>
  facts: ChatFacts
}

/** When he last opened or wrote in a chat; 0: never. */
const touchedAt = ({ openedAt, hisAt }: ChatFacts): number => Math.max(openedAt?.getTime() ?? 0, hisAt?.getTime() ?? 0)

/**
 * Which chats the rail shows: what needs him or is new, then what is at work, then the pinned, then what waits, then what
 * he opened or wrote in within 24 hours; at most fifteen, in that order. An ended chat stands only while it holds
 * something new. The first talk is one of them until it ends.
 */
function railOf(listed: readonly Listed[], now: Date): ReadonlySet<number> {
  const recentFrom = now.getTime() - DAY_MS
  const rankOf = ({ item, facts }: Listed): number | null => {
    if (isFirst(item, item.state === 'ended')) return -1
    if (item.new || item.state === 'asks' || item.state === 'stuck') return 0
    if (item.state === 'ended') return null
    if (item.state === 'works') return 1
    if (item.pinned) return 2
    if (item.state === 'waits') return 3
    return touchedAt(facts) > recentFrom ? 4 : null
  }
  const ranked = listed.flatMap((one) => {
    const rank = rankOf(one)
    // among the recent ones the fifteen keep those he was at last
    const at = rank === 4 ? touchedAt(one.facts) : (one.facts.lastAt ?? one.facts.chat.madeAt).getTime()
    return rank === null ? [] : [{ thread: one.item.thread, rank, at }]
  })
  ranked.sort((a, b) => a.rank - b.rank || b.at - a.at || b.thread - a.thread)
  return new Set(ranked.slice(0, CHATS_SHOWN_MAX).map((one) => one.thread))
}

/** The list of the chats given; an ended one with nothing new is in it only when it ended in the last `ended` days. */
export function chatsOf(input: {
  now: Date
  chats: readonly ChatFacts[]
  ended?: number | undefined
  /** the zone the times in a line are written in; the host's */
  zone?: string | undefined
}): Pick<ThreadsView, 'rest' | 'talks'> & { threads: Omit<ThreadListItemView, 'seat'>[] } {
  const { now, ended, zone } = input
  const endedFrom = ended === undefined ? null : now.getTime() - ended * DAY_MS
  const listed = input.chats
    .filter(
      ({ chat, new: unseen }) =>
        chat.endedAt === null || unseen || (endedFrom !== null && chat.endedAt.getTime() >= endedFrom),
    )
    .toSorted((a, b) => inPlace(a.chat, b.chat))
    .map((facts): Listed => {
      return {
        facts,
        item: {
          ...facts.chat,
          madeAt: facts.chat.madeAt.toISOString(),
          endedAt: facts.chat.endedAt?.toISOString() ?? null,
          ...standingOf(facts, now, zone),
          built: facts.plans.reduce((sum, plan) => sum + plan.built, 0),
          total: facts.plans.reduce((sum, plan) => sum + plan.total, 0),
          plans: facts.plans.map(({ ref, name, built, total, steps, atOnce, notLookedAt, end, ifStarted }) => ({
            plan: ref,
            name,
            built,
            total,
            steps,
            atOnce,
            end,
            ...(ifStarted ? { ifStarted } : {}),
            ...(notLookedAt ? { notLookedAt } : {}),
          })),
          workCounts: facts.workCounts,
          new: facts.new,
          pinned: facts.pinned,
          endWhy: facts.endWhy,
          openedAt: facts.openedAt?.toISOString() ?? null,
          hisAt: facts.hisAt?.toISOString() ?? null,
        },
      }
    })
  const shown = railOf(listed, now)
  const threads = listed.map(({ item }) => ({ ...item, shown: shown.has(item.thread) }))
  const rest = new Map<string | null, number>()
  for (const item of threads)
    if (!item.shown && item.state !== 'ended') rest.set(item.product, (rest.get(item.product) ?? 0) + 1)
  // the page of "Just talk" reads with `ENDED_CHAT_DAYS`, the rail without: it counts from here what it has no row for
  const talks = input.chats.filter(
    ({ chat, new: unseen }) =>
      isTalk(chat) &&
      (chat.endedAt === null || unseen || now.getTime() - chat.endedAt.getTime() <= ENDED_CHAT_DAYS * DAY_MS),
  ).length
  return { threads, talks, rest: [...rest].map(([product, chats]) => ({ product, chats })) }
}

const At = z.date().nullable()
const FactRow = z.object({
  thread: z.number().int(),
  end_why: z.string().nullable(),
  end_words: z.string().nullable(),
  pinned: z.boolean(),
  question: z.string().nullable(),
  question_at: At,
  held_why: z.string().nullable(),
  held_at: At,
  open_since: At,
  stopped: z.boolean(),
  live: z.boolean(),
  background: z.boolean().nullable(),
  session_since: At,
  unread_at: At,
  is_new: z.boolean(),
  last_at: At,
  his_at: At,
  read_at: At,
})
const PlanNameRow = z.object({
  id: z.string(),
  plan: z.string(),
  name: z.string().nullable(),
  title: z.string().nullable(),
  outcome: z.string().nullable(),
  not_looked_at: z.string().nullable(),
})
const PlanHeld = z.object({ thread: z.number().int(), project: z.string(), plan: z.string(), since: z.date() })

const said = (text: string | null, at: Date | null): Said | null => (text === null || at === null ? null : { text, at })
const refOf = (row: z.infer<typeof PlanHeld>): string => `${row.project}/${row.plan}`

/** The plans a chat holds now, as `<project>/<plan>`. */
export async function readHeldPlans(sql: SQL, thread: number): Promise<string[]> {
  const rows: unknown[] = await sql`
    SELECT thread, project, plan, since FROM factory.thread_plans WHERE until IS NULL AND thread = ${thread}`
  return rows.map((raw) => refOf(PlanHeld.parse(raw)))
}

/** The plans given as the list reads them; one of a work project is in none. */
export async function readChatPlanStates(
  sql: SQL,
  refs: readonly string[],
  options: HorizonOptions & { slate: SlateOf },
): Promise<ReadonlyMap<string, PlanFigures>> {
  return (await planFigures(sql, refs, options)).found
}

/** The plans given as the list and as their cards in a chat read them, off one reading. */
export async function readChatPlans(
  sql: SQL,
  refs: readonly string[],
  options: HorizonOptions & { slate: SlateOf },
): Promise<{ states: Map<string, PlanFigures>; cards: Map<string, ThreadPlanCard> }> {
  const { roadmap, found, named } = await planFigures(sql, refs, options)
  const entries = new Map(roadmap.entries.map((entry) => [entry.plan, entry]))
  const cards = new Map(
    refs.flatMap((ref) => {
      const figures = found.get(ref)
      if (!figures) return []
      const entry = entries.get(ref)
      const { now, ...shown } = figures
      const card: ThreadPlanCard = {
        ...shown,
        outcome: entry ? entry.outcome : (named.get(ref)?.outcome ?? null),
        now: now?.sentence ?? null,
        atWork: figures.steps.filter((step) => step.kind === 'at_work').length,
      }
      return [[ref, card] as const]
    }),
  )
  return { states: found, cards }
}

async function planFigures(sql: SQL, refs: readonly string[], options: HorizonOptions & { slate: SlateOf }) {
  const chain = await requestPart('roadmap.chain', () => readChainRead(sql, options))
  // the roadmap's entries and the count of the plans with none are off one reading: a second one is the costliest work twice
  const plans = await requestPart('roadmap.plans', () => readPlans(sql, { ...options, chain: chain.chain }))
  const shared = await requestPart('roadmap.shared', () =>
    readPlanGraphShared(sql, { ...options, groups: { order: [], of: () => 'Other' }, redact: true }, chain),
  )
  const roadmap = await readPlanRoadmap(sql, {
    ...options,
    only: new Set(refs),
    entriesOnly: true,
    shared,
    plansRead: plans,
  })
  const found = new Map<string, PlanFigures>(
    roadmap.entries.map((entry) => [
      entry.plan,
      {
        name: entry.name,
        built: entry.built,
        total: entry.buildTotal,
        steps: entry.steps,
        atOnce: entry.atOnce,
        ...(entry.notLookedAt ? { notLookedAt: entry.notLookedAt } : {}),
        ...(entry.ifStarted ? { ifStarted: entry.ifStarted } : {}),
        now: entry.now,
        end: entry.end,
      },
    ]),
  )
  // a plan with no open row has no entry: its rows are counted as the roadmap counts a group's
  const over = refs.filter((ref) => !found.has(ref))
  if (over.length === 0) return { roadmap, found, named: new Map<string, z.infer<typeof PlanNameRow>>() }
  const [projects, stored] = await Promise.all([
    loadProjects(sql),
    sql`SELECT id, plan, name, title, outcome, not_looked_at FROM factory.plans WHERE id IN ${sql([...over])}` as Promise<
      unknown[]
    >,
  ])
  const named = new Map(stored.map((row) => PlanNameRow.parse(row)).map((row) => [row.id, row]))
  const counted = new Set(plans.counted.map((issue) => `${issue.id}>${issue.plan}`))
  const rows = await readPlanRows(sql, {
    shared,
    plans: over,
    issues: plans.read.issues.map((issue) => ({
      id: issue.id,
      plan: issue.plan,
      open: counted.has(`${issue.id}>${issue.plan}`),
    })),
  })
  const counts = await readGroupCounts(sql, { plans: over, issues: rows.issues, shared, projects })
  const work = new Set(projects.filter((project) => project.work).map((project) => project.name))
  for (const [ref, { built, total, steps }] of counts) {
    if (work.has(ref.slice(0, ref.indexOf('/')))) continue
    const plan = named.get(ref)
    found.set(ref, {
      name: storedPlanName(ref, plan),
      built,
      total,
      steps,
      atOnce: 0,
      end: null,
      ...(plan?.not_looked_at ? { notLookedAt: plan.not_looked_at } : {}),
      now: null,
    })
  }
  return { roadmap, found, named }
}

/** Whether a message `m` is drawn at all: a stored line about the queue or the pace is not. */
export const keptMessage = (sql: SQL) => {
  const [cure, lend, pace] = RETIRED_IDS
  return sql`NOT starts_with(m.id, ${cure}::text) AND NOT starts_with(m.id, ${lend}::text) AND NOT starts_with(m.id, ${pace}::text)`
}

/**
 * Whether a message `m` counts as something of the chat's to read: not a folded "Nothing new" look, and no line or
 * answer of the server's ask to close.
 */
export const shownMessage = (
  sql: SQL,
) => sql`${keptMessage(sql)} AND NOT (m.kind = 'answer' AND starts_with(lower(m.text), lower(${NOTHING_NEW}::text)) AND EXISTS (
    SELECT 1 FROM factory.thread_messages r WHERE r.n = m.to_n AND starts_with(r.id, ${RHYTHM_IDS}::text)))
    AND NOT starts_with(m.id, ${END_IDS}::text)
    AND NOT EXISTS (SELECT 1 FROM factory.thread_messages r WHERE r.n = m.to_n AND starts_with(r.id, ${END_IDS}::text))`

/** The newest question of the chat `t` with no message of the owner after it: what "Asks you" and Yours both read. */
export const openQuestion = (sql: SQL) => sql`
  SELECT m.n, m.text, m.options, m.stored_at FROM factory.thread_messages m
  WHERE m.thread = t.thread AND m.kind = 'question' AND NOT EXISTS (
    SELECT 1 FROM factory.thread_messages r
    WHERE r.thread = t.thread AND r.n > m.n AND r.author = 'owner' AND r.kind IN ('message', 'marks', 'comment')
      AND (r.answers_n IS NULL OR r.answers_n = m.n))
  ORDER BY m.n DESC LIMIT 1`

/** The facts of the chats given. `planStates` is asked only when one of them holds a plan. */
export async function readChatFacts(
  sql: SQL,
  chats: readonly Thread[],
  planStates: (refs: readonly string[]) => Promise<ReadonlyMap<string, PlanFigures>>,
  /** why each queued change stays queued; asked only when a chat has one */
  queueReasons?: () => Promise<QueueReasons | null>,
): Promise<ChatFacts[]> {
  if (chats.length === 0) return []
  const ids = chats.map((chat) => chat.thread)
  // an answer to a rhythm's look that says there is nothing new is folded: no dot, no line in the list
  const shown = shownMessage(sql)
  const [factRows, planRows] = (await Promise.all([
    sql`
      SELECT t.thread, t.end_why, t.end_words, t.pinned_at IS NOT NULL AS pinned, t.read_at,
        q.text AS question, q.stored_at AS question_at,
        h.held_why, h.stored_at AS held_at,
        (SELECT min(COALESCE(m.taken_at, m.stored_at)) FROM factory.thread_messages m
          WHERE m.thread = t.thread AND m.kind IN ('message', 'marks', 'comment') AND m.answered_at IS NULL
            AND (m.stopped_at IS NULL OR m.gone_on_at IS NOT NULL)) AS open_since,
        EXISTS (SELECT 1 FROM factory.thread_messages m
          WHERE m.thread = t.thread AND m.answered_at IS NULL AND m.stopped_at IS NOT NULL
            AND m.gone_on_at IS NULL) AS stopped,
        s.id IS NOT NULL AS live, s.background, COALESCE(s.last_hook_at, s.started_at) AS session_since,
        u.stored_at AS unread_at,
        EXISTS (SELECT 1 FROM factory.thread_messages m
          WHERE m.thread = t.thread AND m.n > t.read_n AND m.kind IN ('answer', 'question', 'news') AND ${shown})
          -- a chat that ended by itself and he has not opened since: its ending is news, the lines of an open chat are not
          OR (t.ended_at IS NOT NULL AND t.end_why IS DISTINCT FROM ${ENDED_BY_HIM}::text AND EXISTS (
            SELECT 1 FROM factory.thread_messages m WHERE m.thread = t.thread AND m.n > t.read_n
              AND starts_with(m.id, ${END_IDS}::text || t.thread || ':lines:') AND m.stored_at >= t.ended_at)) AS is_new,
        (SELECT m.stored_at FROM factory.thread_messages m
          WHERE m.thread = t.thread AND m.kind <> 'note' AND ${keptMessage(sql)} ORDER BY m.n DESC LIMIT 1) AS last_at,
        (SELECT m.stored_at FROM factory.thread_messages m
          WHERE m.thread = t.thread AND m.author = 'owner' ORDER BY m.n DESC LIMIT 1) AS his_at
      FROM factory.threads t
      LEFT JOIN factory.thread_sessions s ON s.thread = t.thread AND s.ended_at IS NULL
      LEFT JOIN LATERAL (${openQuestion(sql)}) q ON true
      LEFT JOIN LATERAL (
        SELECT m.held_why, m.stored_at FROM factory.thread_messages m
        WHERE m.thread = t.thread AND m.held_why IS NOT NULL AND m.answered_at IS NULL
          AND m.kind IN ('message', 'marks', 'comment')
        ORDER BY m.n LIMIT 1
      ) h ON true
      LEFT JOIN LATERAL (
        SELECT m.stored_at FROM factory.thread_messages m
        WHERE m.thread = t.thread AND m.n > t.read_n AND m.kind IN ('answer', 'news') AND ${shown}
        ORDER BY m.n DESC LIMIT 1
      ) u ON true
      WHERE t.thread IN ${sql(ids)}`,
    sql`
      SELECT thread, project, plan, since FROM factory.thread_plans
      WHERE until IS NULL AND thread IN ${sql(ids)} ORDER BY id`,
  ])) as [unknown[], unknown[]]
  const held = planRows.map((raw) => PlanHeld.parse(raw))
  const work = await readChatWork(sql, ids)
  const states = held.length === 0 ? new Map<string, PlanFigures>() : await planStates([...new Set(held.map(refOf))])
  const queued = [...work.values()].some((entries) => entries.some((entry) => entry.issue?.state === 'queued'))
  const queue = queued ? ((await queueReasons?.()) ?? null) : null
  const rows = new Map(factRows.map((raw) => FactRow.parse(raw)).map((row) => [row.thread, row] as const))
  return chats.flatMap((chat) => {
    const row = rows.get(chat.thread)
    if (!row) return []
    const plans = held.flatMap((one): ChatPlan[] => {
      const figures = one.thread === chat.thread ? states.get(refOf(one)) : undefined
      return figures ? [{ ...figures, ref: refOf(one), since: one.since }] : []
    })
    return [
      {
        chat,
        endWhy: row.end_why,
        endWords: row.end_words,
        pinned: row.pinned,
        question: said(row.question, row.question_at),
        held: row.held_why !== null && row.held_at ? { why: row.held_why, at: row.held_at } : null,
        openSince: row.open_since,
        stopped: row.stopped,
        session: row.live ? { background: row.background ?? false, since: row.session_since } : null,
        unread: row.unread_at,
        new: row.is_new,
        lastAt: row.last_at,
        hisAt: row.his_at,
        openedAt: row.read_at,
        plans,
        workCounts: workCounts(work.get(chat.thread) ?? []),
        workAsk: workAskOf(work.get(chat.thread) ?? []),
        workWait: workWaitOf(work.get(chat.thread) ?? [], queue),
        workStuck: (work.get(chat.thread) ?? []).filter(isStalled).length,
      },
    ]
  })
}
