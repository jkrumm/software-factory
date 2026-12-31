import { WAITING_WORDS } from './mark.ts'
import {
  type ArtifactList,
  PLAN_SHIPPED_OUTCOMES,
  pulseStateOf,
  REPLY_NOTE_IDS,
  ThreadAbout,
  type PlanGraphModel,
  type PlanGraphNode,
  type PlanNow,
  type PlanEnd,
  type PlanRoadmapModel,
  type PlanStep,
  ChatEffort,
  ChatTier,
  ThreadPoints,
  ThreadPoint,
  type ThreadActView,
  type ThreadView,
  NOTHING_NEW,
  RHYTHM_IDS,
  NOW_WORDS,
  STATE_LABELS,
  ACT_WORDS,
  doneCount,
} from '@software-factory/contract'
import { persisted } from 'basalt-ui'
import { useSyncExternalStore } from 'react'
import * as z from 'zod'
import type { SideChoice } from './chat-work.ts'
import { ApiError } from './api.ts'
import type { DraftPoint } from './points.ts'
import { format } from './format.ts'
import { endWords, endDay } from './plan-roadmap.ts'

type Message = ThreadView['messages'][number]

/** A message written here and not stored yet, kept on the device under the id it is sent with, so a reload sends it again. */
const Pending = z.object({
  id: z.string(),
  text: z.string(),
  at: z.number(),
  /** of a tapped answer: the number of the question */
  answers: z.number().optional(),
  /** the pictures of the message, uploaded already */
  files: z.array(z.string()).optional(),
  /** the plan the message is about */
  plan: z.string().optional(),
  /** what it is about */
  about: z.array(ThreadAbout).optional(),
  /** the places of a picture it points at */
  points: ThreadPoints.optional(),
  /** of a new chat: what it is for */
  product: z.string().nullable().optional(),
  products: z.array(z.string()).optional(),
  newProduct: z.string().optional(),
  /** of a new chat: what answers it; left out, the factory's own choice */
  tier: ChatTier.optional(),
  effort: ChatEffort.optional(),
})
export type Pending = z.infer<typeof Pending>

/** A kept message of a chat as it is sent: every box that empties the outbox sends the whole of it. */
export const messageBody = ({ id, text, plan, answers, files, about, points }: Pending) => ({
  id,
  text,
  ...(plan === undefined ? {} : { plan }),
  ...(answers === undefined ? {} : { answers }),
  ...(files === undefined ? {} : { files }),
  ...(about === undefined ? {} : { about }),
  ...(points === undefined ? {} : { points }),
})

/** A chat's number, `new` for the box that begins one, or `new:<slug>` for what an act put for one product. */
export type Box = number | 'new' | `new:${string}`

/** The box an act writes a new chat into: its product's own, so no other product's page box shows it. */
export const newBoxOf = (product: string | null | undefined): Box => (product ? `new:${product}` : 'new')

/** The product a new chat's box belongs to; null for the shared one and for a chat. */
export const productOfBox = (box: Box): string | null =>
  typeof box === 'string' && box.startsWith('new:') ? box.slice('new:'.length) : null

/** What this device still has to send from a box, what is typed in it and not sent, and where he stands in the chat. */
export const outboxStore = (box: Box) =>
  persisted(`talk:outbox:${box}`, { version: 1, initial: [] as Pending[], schema: z.array(Pending) })
export const draftStore = (box: Box) => persisted(`talk:draft:${box}`, { version: 1, initial: '', schema: z.string() })
const NO_CHOICE: SideChoice = ''
/** Whether he opened or folded the side of a chat himself; empty: what moves decides. */
export const sideStore = (thread: number) =>
  persisted(`talk:side:${thread}`, { version: 1, initial: NO_CHOICE, schema: z.enum(['', 'open', 'strip']) })
const added = new Map<Box, number>()
const boxes = new Set<() => void>()
/** Puts words into a box after what he has written there; a box on the screen takes them up. */
export function addToDraft(box: Box, text: string): void {
  const draft = draftStore(box)
  const written = draft.get().trimEnd()
  draft.set(written === '' ? text : `${written}\n\n${text}`)
  added.set(box, (added.get(box) ?? 0) + 1)
  for (const tell of boxes) tell()
}
/** How often words were put into the box from outside: a writing box reads its text at mount, so this is its key. */
export const useDraftAdded = (box: Box): number =>
  useSyncExternalStore(
    (tell) => {
      boxes.add(tell)
      return () => boxes.delete(tell)
    },
    () => added.get(box) ?? 0,
  )

/**
 * A picture in a box that is not sent: `data` until the factory has it, then its `sha`. `why` says why it was not taken,
 * or that the factory no longer has it. It stays with the draft, so a reload keeps it.
 */
const Picture = z.object({
  id: z.string(),
  sha: z.string().nullable(),
  data: z.string().nullable(),
  why: z.string().nullable(),
})
export type Picture = z.infer<typeof Picture>

export const pictureStore = (box: Box) =>
  persisted(`talk:pictures:${box}`, { version: 1, initial: [] as Picture[], schema: z.array(Picture) })
/** The points set on one picture and not sent, under its sha256: a newer picture starts with none. */
export const pointStore = (thread: number, sha: string) =>
  persisted(`talk:points:${thread}:${sha}`, {
    version: 1,
    initial: [] as DraftPoint[],
    schema: z.array(ThreadPoint.omit({ n: true }).extend({ text: z.string() })),
  })
export const placeStore = (thread: number) =>
  persisted(`talk:place:${thread}`, {
    version: 1,
    initial: null as KeptPlace | null,
    schema: z.object({ id: z.string(), offset: z.number(), n: z.number().optional() }).nullable(),
  })

/**
 * What this visit of a chat found new: the last message he had read and the newest there was, taken from the visit's
 * first fetched answer. `stood`: the line was drawn once. Kept until he leaves; a reload keeps it, a closed tab does not.
 */
export const visitStore = (thread: number) =>
  persisted(`talk-visit:${thread}`, {
    version: 1,
    initial: null as Visit | null,
    schema: z.object({ readN: z.number(), upto: z.number(), stood: z.boolean() }).nullable(),
    storage: sessionStorage,
  })
export type Visit = { readN: number; upto: number; stood: boolean }

/**
 * Run once per page load. A full load that is no reload left the chat without an unmount, so its mark would stand on
 * the next visit: all marks of the tab go.
 */
export function endLeftVisits(): void {
  const [load] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
  if (load?.type === 'reload') return
  // clearOwner reaches the storage of the stores defined so far, so one is defined first
  visitStore(0)
  persisted.clearOwner('talk-visit')
}

/** Where he reads a chat, and the number of the message there or before it: what a read has to reach back to. */
export type KeptPlace = { id: string; offset: number; n?: number | undefined }

const messageOf = (item: TalkItem | undefined): number | undefined =>
  item?.kind === 'message' ? item.message.n : item?.kind === 'comments' ? item.messages[0]?.n : undefined

/**
 * The place as it is kept: with the number of its line's message, or of the nearest one before it. A line above every
 * message held takes one less than the first after it: the read back then goes one page further, to where the line stands.
 */
export function placeIn(items: readonly TalkItem[], place: { id: string; offset: number } | null): KeptPlace | null {
  if (!place) return null
  const at = items.findIndex((item) => item.id === place.id)
  if (at < 0) return place
  const before = items.slice(0, at + 1).map(messageOf)
  const n = before.findLast((one) => one !== undefined)
  if (n !== undefined) return { ...place, n }
  const after = items
    .slice(at + 1)
    .map(messageOf)
    .find((one) => one !== undefined)
  return after === undefined ? place : { ...place, n: after - 1 }
}

/**
 * The first message of the talk, as it is drawn, that the agent said since he last read it: an answer, a question or
 * news. None in a chat he never read, nor for what arrived during the visit.
 */
export function firstNew(items: readonly TalkItem[], { readN, upto }: Visit): Message | null {
  if (readN === 0) return null
  const drawn = items.flatMap((item) =>
    item.kind === 'message'
      ? [item.message, ...item.replies]
      : item.kind === 'comments'
        ? [...item.messages, ...item.notes]
        : [],
  )
  const fresh = drawn.find(
    (m) => m.n > readN && m.n <= upto && m.author !== 'owner' && ['answer', 'question', 'news'].includes(m.kind),
  )
  return fresh ?? null
}

/** A message's mark in the talk, for the line of what is new. */
export const messageAnchor = (n: number): string => `message:${n}`

/** A refusal of a send that the same send again would get too; null for a failure that passes. */
export function refusalOf(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status >= 500 || error.status === 408 || error.status === 429) return null
  if (error.status === 401) return 'Write from another device: on the mini the factory cannot tell you from a program.'
  return `Not sent: ${error.detail ?? `the server answered ${error.status}`}.`
}

const clock = (at: string | number): string => format.time(new Date(at), { hour: '2-digit', minute: '2-digit' })

/**
 * Where a message to the agent stands, in one line; null for what the agent or the factory said, while the agent works on
 * it (the line over the box says that) and once it is answered (the answer says that).
 */
export function stateWords(message: Message): string | null {
  if (message.state === null || message.state === 'reading' || message.state === 'answered') return null
  if (message.state === 'stopped') return 'You stopped this'
  return 'Received'
}

/** Why the agent has not been handed the message, in words. */
export function heldWords(why: string): string {
  if (why === 'draft')
    return 'An unsent text is in the terminal of its agent. Yours goes in once that is sent or removed.'
  if (why.startsWith('no account')) {
    // the server's own time text: `14:30`, or with the date when it is another day
    const until = /^no account until (.+)$/.exec(why)?.[1]
    return until === undefined ? 'No account is free. It goes on once one is.' : `Goes on at ${until}`
  }
  if (why.startsWith('stuck: ')) return `Stuck: ${why.slice('stuck: '.length)}`
  return why.charAt(0).toUpperCase() + why.slice(1)
}

export const isStuck = (why: string | null): boolean => why?.startsWith('stuck: ') ?? false

export interface ActLine {
  words: string
  name: string
  /** where the line leads: an Issue, a project's plans, or nowhere */
  link: { to: 'issue'; number: string } | { to: 'plan'; plan: string } | { to: 'document'; id: string } | null
  state: string | null
}

export function actLine({ act, target, title, state }: ThreadActView): ActLine {
  const words = ACT_WORDS[act] ?? act.replace('.', ' ')
  const issue = /^(?:issue_)?(\d+)$/.exec(target)?.[1]
  if ((act.startsWith('issue.') || act.startsWith('queue.next')) && issue !== undefined)
    return { words, name: title ?? `#${issue}`, link: { to: 'issue', number: issue }, state }
  if ((act === 'artifact.new' || act === 'artifact.revise') && target.startsWith('artifact_'))
    return { words, name: title ?? target, link: { to: 'document', id: target }, state }
  // a landing's target is `<project>/<plan>@<commit>`
  const plan = act.startsWith('plan.') && target.includes('/') ? (target.split('@')[0] ?? target) : null
  return { words, name: title ?? target, link: plan ? { to: 'plan', plan } : null, state }
}

export const actKey = (act: ThreadActView): string => `${act.act}:${act.target}:${act.at}`

const LANDED = 'plan.landed'
const planOf = (act: ThreadActView): string | null =>
  act.act === LANDED && typeof act.detail.plan === 'string' ? act.detail.plan : null

const countOf = (value: unknown): number => (typeof value === 'number' ? value : 0)

const stepsWords = (n: number): string => (n === 1 ? '1 step' : `${n} steps`)

/** A later landing of a plan in one line: "2 steps added, 1 dropped". */
export function landedWords(detail: ThreadActView['detail']): string {
  const parts = (['added', 'changed', 'dropped'] as const).flatMap((key) => {
    const n = countOf(detail[key])
    return n > 0 ? [{ n, key }] : []
  })
  if (parts.length === 0) return 'Landed again'
  return parts.map(({ n, key }, index) => `${index === 0 ? stepsWords(n) : n} ${key}`).join(', ')
}

/** The steps and the dollars as they were landed: "12 steps, about 8 dollars". */
export function asLandedWords(detail: ThreadActView['detail']): string {
  const steps = stepsWords(countOf(detail.added) + countOf(detail.changed))
  return typeof detail.dollars === 'number' ? `${steps}, about ${Math.round(detail.dollars)} dollars` : steps
}

/** Whether a plan is done, held by him, or neither. */
export type PlanStand = 'finished' | 'proposed' | 'stopped' | 'closed' | 'later' | 'running'

export function planStand(plan: { built: number; total: number; atWork: number }, state: string | null): PlanStand {
  if (plan.total > 0 && plan.built >= plan.total) return 'finished'
  // held before a step began: it waits for his start
  if (state === 'paused') return plan.built === 0 && plan.atWork === 0 ? 'proposed' : 'stopped'
  return state === 'closed' || state === 'later' ? state : 'running'
}

/** The line under a card's outcome: why nothing of the plan moves, or what a stop left running. The head says the rest. */
export function planWords({ atWork, now }: { atWork: number; now: string | null }, stand: PlanStand): string | null {
  if (stand === 'finished' || stand === 'proposed') return null
  if (stand === 'stopped')
    return atWork > 0
      ? `Stopped. Agents at work finish what they have: ${stepsWords(atWork)}`
      : 'Stopped. No step is at work'
  if (stand !== 'running') return now ?? 'Nothing of it starts now'
  return atWork > 0 ? null : now
}

const LEGEND_WORDS = {
  stuck: 'stuck',
  at_work: NOW_WORDS.atWork.word,
  can_start: WAITING_WORDS.ready,
  cannot_yet: WAITING_WORDS.blocked,
} as const

export type LegendKind = keyof typeof LEGEND_WORDS

/** The key under a plan's marks: the open steps by kind, in the order the marks stand. The count line says the shipped. */
export function legendOf(steps: readonly { kind: string }[]): { kind: LegendKind; words: string }[] {
  return (Object.keys(LEGEND_WORDS) as LegendKind[]).flatMap((kind) => {
    const count = steps.filter((step) => step.kind === kind).length
    return count === 0 ? [] : [{ kind, words: `${count} ${LEGEND_WORDS[kind]}` }]
  })
}

/** How long it runs and how wide, as far as the read knows either. */
export function takesWords(hoursLeft: number | null, atOnce: number): string | null {
  const hours =
    hoursLeft === null
      ? null
      : hoursLeft < 1
        ? 'Under an hour'
        : `About ${Math.round(hoursLeft)} ${Math.round(hoursLeft) === 1 ? 'hour' : 'hours'}`
  const agents = atOnce > 0 ? `up to ${atOnce} ${atOnce === 1 ? 'agent' : 'agents'} at once` : null
  const words = [hours, agents].filter(Boolean).join(', ')
  return words === '' ? null : words.charAt(0).toUpperCase() + words.slice(1)
}

/** The line over the box while the chat waits for what it ordered; null where no agent is at work for it. */
export function waitingWords(
  chat: { workCounts: { atWork: number }; work: readonly { group: string; since: string | null }[] },
  now: number,
): string | null {
  const count = chat.workCounts.atWork
  if (count === 0) return null
  const since = chat.work.flatMap((one) => (one.group === 'atWork' && one.since ? [Date.parse(one.since)] : []))
  const agents = `${count} ${count === 1 ? 'agent' : 'agents'} ${NOW_WORDS.atWork.word.toLowerCase()}`
  if (since.length === 0) return agents
  const minutes = Math.max(1, Math.round((now - Math.min(...since)) / 60_000))
  return `${agents}, longest ${minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`}`
}

/** Where an Issue stands, in his words; a wait that is `paused` is his own Stop. */
export function issueWords(state: string, wait: string | null): string {
  if (state === 'settling' || state === 'queued') return STATE_LABELS.queued
  if (state === 'watching') return STATE_LABELS.proving
  if (state === 'closed') return 'Closed'
  return wait === 'paused' ? 'Paused by you' : STATE_LABELS.atWork
}

/** What the orders of a turn came to, "3 changes ordered"; null where it has none. */
export function orderWords(acts: readonly ThreadActView[]): string | null {
  const changes = acts.filter((act) => act.act === 'issue.new').length
  const steps = acts.reduce((sum, act) => sum + (act.act === LANDED ? countOf(act.detail.added) : 0), 0)
  const others = acts.filter(
    (act) => act.act !== 'issue.new' && !(act.act === LANDED && countOf(act.detail.added)),
  ).length
  const counted = [
    changes > 0 ? `${changes} ${changes === 1 ? 'change' : 'changes'}` : null,
    steps > 0 ? stepsWords(steps) : null,
  ].filter(Boolean)
  const ordered = counted.length > 0 ? `${counted.join(' and ')} ordered` : null
  const more = others > 0 ? `${others} ${ordered ? 'other ' : ''}${others === 1 ? 'act' : 'acts'}` : null
  return [ordered, more].filter(Boolean).join(', ') || null
}

/** What stands under a turn: an act as a line, a plan as its card (once, at its first landing) or a filed Issue as its card. */
export type Under =
  | { kind: 'line'; act: ThreadActView }
  | { kind: 'plan'; act: ThreadActView; plan: string; later: string[] }
  | { kind: 'issue'; act: ThreadActView; number: string }

/** What a result is looked up by: a card's Issue or plan. */
export type LookFor = { kind: 'line' } | { kind: 'issue'; number: string } | { kind: 'plan'; plan: string }

/**
 * How each act is drawn, by its key. A plan's card stands where it first landed; a later landing is one line under that
 * card and nothing where it happened (`null`). A landing nothing reads stays a line.
 */
export function underOf(
  messages: readonly Message[],
  own: readonly ThreadActView[],
): ReadonlyMap<string, Under | null> {
  const acts = [...messages.flatMap((m) => m.acts), ...own].toSorted((a, b) => a.at.localeCompare(b.at))
  const cards = new Map<string, Extract<Under, { kind: 'plan' }>>()
  const under = new Map<string, Under | null>()
  for (const act of acts) {
    const plan = planOf(act)
    const issue = act.act === 'issue.new' ? /^(?:issue_)?(\d+)$/.exec(act.target)?.[1] : undefined
    const card = plan === null ? undefined : cards.get(plan)
    if (card) {
      card.later.push(landedWords(act.detail))
      under.set(actKey(act), null)
    } else if (plan !== null && act.plan) {
      const made: Extract<Under, { kind: 'plan' }> = { kind: 'plan', act, plan, later: [] }
      cards.set(plan, made)
      under.set(actKey(act), made)
    } else if (issue !== undefined && act.state !== null) {
      under.set(actKey(act), { kind: 'issue', act, number: issue })
    } else under.set(actKey(act), { kind: 'line', act })
  }
  return under
}

/** What a card is about: the plan it landed or the Issue it filed; null for an act that is a line. */
const cardOf = (act: ThreadActView): string | null => planOf(act) ?? (act.act === 'issue.new' ? act.target : null)

/** The held cards say what the page just read says of their plan or Issue, on an older page too. */
function withRead(held: ThreadView, page: ThreadView): Pick<ThreadView, 'messages' | 'own'> {
  const read = new Map(
    [...page.messages.flatMap((m) => m.acts), ...page.own].flatMap((act) => {
      const card = cardOf(act)
      const { plan, state, wait, stops, title } = act
      return card === null ? [] : [[card, { ...(plan ? { plan } : {}), state, wait, stops, title }] as const]
    }),
  )
  const now = (act: ThreadActView): ThreadActView => ({ ...act, ...read.get(cardOf(act) ?? '') })
  return { messages: held.messages.map((m) => ({ ...m, acts: m.acts.map(now) })), own: held.own.map(now) }
}

/**
 * A newer page put into the one held: its messages replace theirs, the older ones stay. `older` is the page before the
 * oldest held, whose `more` is the one that counts.
 */
export function mergeThread(held: ThreadView, page: ThreadView, older = false): ThreadView {
  // at the join its open messages left it: what is held of them would stand there for ever
  const joined = page.ended?.joinedInto ?? null
  if (!older && joined !== null && held.ended?.joinedInto !== joined) return page
  // more arrived than a page holds since the last read: what is held no longer joins up, so it is read again by scrolling
  if (!older && page.more && !page.messages.some((m) => held.messages.some((one) => one.n === m.n))) return page
  // the newest page is all there is from its first message on: one it no longer has was taken back
  const from = page.messages[0]?.n ?? 0
  const kept = older ? held.messages : held.messages.filter((m) => m.n < from)
  const messages = new Map(kept.map((m) => [m.n, m]))
  for (const m of page.messages) messages.set(m.n, m)
  const own = new Map([...held.own, ...page.own].map((act) => [actKey(act), act]))
  const renewals = new Map([...held.renewals, ...page.renewals].map((one) => [one.id, one]))
  const newest = older ? held : page
  const merged = {
    ...newest,
    renewals: [...renewals.values()].toSorted((a, b) => a.id - b.id),
    messages: [...messages.values()].toSorted((a, b) => a.n - b.n),
    own: [...own.values()].toSorted((a, b) => a.at.localeCompare(b.at)),
    more: older ? page.more : held.more,
  }
  return { ...merged, ...withRead(merged, page) }
}

/** The closing lines an ending writes (`Out:`, `Waits:`, `Yours:`), and the factory's ask for them. */
const isLines = (m: Message): boolean => m.id.startsWith('end:') && m.id.includes(':lines:')
const isEndAsk = (m: Message): boolean => m.id.startsWith('end:') && !isLines(m)

export type TalkItem = { id: string; from: 'user' | 'assistant'; at: number } &
  /** `rows`: of the closing lines of an earlier ending, what they still say */
  (
    | { kind: 'message'; message: Message; replies: Message[]; rows: EndingRowOf[] | null }
    /** acts of the agent's own idea that follow each other */
    | { kind: 'act'; acts: ThreadActView[] }
    | { kind: 'pending'; pending: Pending }
    | ThinLine
    /**
     * His comments on one document, sent one after the other: one line. None has anything of its own under it; the
     * notes folded away with them are kept, so a jump to any of these messages finds the line.
     */
    | { kind: 'comments'; document: CommentedDocument; messages: Message[]; notes: Message[] }
    /** `rows`: what its closing lines still say; empty: there is no news */
    | { kind: 'ending'; ended: Ended; rows: EndingRowOf[] }
  )

type Ended = NonNullable<ThreadView['ended']>

export type EndingKey = 'out' | 'waits' | 'yours'
/** The agent's Markdown as one plain line: links keep their words, the marks go. */
export const plainLine = (text: string): string =>
  text
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/[`*]|^\s*(#+|>|-)\s+/gm, '')
    .replaceAll(/\s+/g, ' ')
    .trim()

const ASKS = /\?["'”’)\]]*$/
const sentencesOf = new Intl.Segmenter('en', { granularity: 'sentence' })

/** Every sentence of the agent's Markdown, plain; a line or a list item ends one, with or without a mark. */
const sentences = (lines: readonly string[]): string[] =>
  lines.flatMap((line) =>
    [...sentencesOf.segment(plainLine(line.replace(/^\s*\d+[.)]\s+/, '')))]
      .map(({ segment }) => segment.trim())
      .filter((sentence) => sentence !== ''),
  )

/**
 * What a question's card says: the sentence it asks, and all the rest as why. A text that ends asking asks its closing
 * questions; else the first sentence that asks, else the first sentence.
 */
export function questionParts(text: string): { question: string; why: string | undefined } {
  const all = sentences(text.trim().split('\n'))
  const closes = ASKS.test(all.at(-1) ?? '')
  const from = closes
    ? all.findLastIndex((sentence) => !ASKS.test(sentence)) + 1
    : Math.max(
        0,
        all.findIndex((sentence) => ASKS.test(sentence)),
      )
  const to = closes ? all.length : from + 1
  const why = all.toSpliced(from, to - from).join(' ')
  return { question: all.slice(from, to).join(' '), why: why === '' ? undefined : why }
}

/** Where a result of an ending opens. */
export type EndingLink = { to: 'issue' | 'artifact' | 'plan'; id: string }
/** A part of a line: words, or a link into the Console. */
export type EndingPart = { text: string; link: EndingLink | null }
export type EndingRowOf = { key: EndingKey; value: string }

const ENDING_LINE = /^(Out|Waits|Yours): (.*)$/

/** A line that says nothing: what an agent was asked to write where it has none. */
const isNothing = (value: string): boolean => /^(?:nothing|none|-)?\.?$/i.test(value.trim())

/**
 * The lines of an ending that say something, under their keys; null for a text that is not of that shape. A line cut
 * off an answer (chats that ended before the lines stopped copying it) says nothing new and is left out.
 */
export function endingLines(text: string, answers: readonly string[] = []): EndingRowOf[] | null {
  const found = text.split('\n').map((line) => ENDING_LINE.exec(line))
  if (found.some((line) => line === null)) return null
  const flat = (words: string): string => words.replace(/\s+/g, ' ').trim()
  const copies = (value: string): boolean =>
    value.endsWith('…') && answers.some((answer) => flat(answer).startsWith(value.slice(0, -1)))
  return found.flatMap((line) => {
    const [, name = '', value = ''] = line ?? []
    if (isNothing(value) || copies(value)) return []
    return [{ key: name.toLowerCase() as EndingKey, value }]
  })
}

// `/projects/x/plan` is what an ending stored before a plan had a page of its own
const LINKED =
  /(\[[^\]]*\]\((?:\/issues\/[^)\s]+|\/artifacts\/[^)\s]+|\/projects\/[^)\s]+\/plan|\/products\/[^)\s/]+\/plans\/[^)\s]+)\))/
const PARTS = /^\[([^\]]*)\]\(\/(issues|artifacts|projects|products)\/([^)\s/]+)(?:\/plans\/([^)\s]+))?/
const KINDS = { issues: 'issue', artifacts: 'artifact', projects: 'plan', products: 'plan' } as const

/** A line's words without Markdown's signs, its links into the Console kept apart. */
export function endingParts(value: string): EndingPart[] {
  // `plainLine`, keeping the space that stood between a part and the link beside it
  const words = (text: string): string => {
    const inner = plainLine(text)
    if (inner === '') return /\s/.test(text) ? ' ' : ''
    return `${/^\s/.test(text) ? ' ' : ''}${inner}${/\s$/.test(text) ? ' ' : ''}`
  }
  return value.split(LINKED).flatMap((piece, index): EndingPart[] => {
    if (piece === '') return []
    const found = index % 2 === 1 ? PARTS.exec(piece) : null
    if (!found) return [{ text: words(piece), link: null }]
    const [, title = '', path = '', name = '', folder] = found
    const id = folder === undefined ? name : `${name}/${folder}`
    return [{ text: words(title), link: { to: KINDS[path as keyof typeof KINDS], id } }]
  })
}

/** The lines of the factory's messages that name an Issue: by its title, or, on an open item of a plan's card, not at all. */
const NAMED_ISSUE = [
  /^(?<before>- (?:(?:done|taken back|not done): )?)(?<title>.+) \((?<issue>issue_\d+)\)(?<after>)$/,
  /^(?<before>- still open beside it: )(?<issue>issue_\d+) (?<title>.+)(?<after>)$/,
  /^(?<before>- open \w+ of )(?<issue>issue_\d+)(?<after>: .*)$/,
]

/** What the agent was told, whole, with each Issue's name as its link in place of its id. */
export function toldParts(text: string): EndingPart[] {
  return text.split('\n').flatMap((line, index): EndingPart[] => {
    const head = index === 0 ? '' : '\n'
    const found = NAMED_ISSUE.map((pattern) => pattern.exec(line)).find((one) => one !== null)?.groups
    if (!found) return [{ text: `${head}${line}`, link: null }]
    const { before = '', title = 'this Issue', issue = '', after = '' } = found
    return [
      { text: `${head}${before}`, link: null },
      { text: title, link: { to: 'issue', id: issue.replace('issue_', '') } },
      { text: after, link: null },
    ]
  })
}

type Renewal = ThreadView['renewals'][number]

/** A line between the messages: a change of agent, a tidied memory, or the empty looks of a rhythm as one. */
export type ThinLine =
  | { kind: 'fresh'; renewal: Renewal }
  | { kind: 'tidied' }
  | { kind: 'looks'; count: number; last: number }

const EVERY_UNIT: Record<string, string> = { m: 'minutes', h: 'hours', d: 'days' }
const ONE_UNIT: Record<string, string> = { m: 'minute', h: 'hour', d: 'day' }

/** `1h` as "every hour", `30m` as "every 30 minutes". */
export function everyWords(every: string): string {
  const [, n = '', unit = ''] = /^(\d+)([mhd])$/.exec(every) ?? []
  return n === '1' ? `every ${ONE_UNIT[unit]}` : `every ${n} ${EVERY_UNIT[unit]}`
}

/** What the line of a fresh agent says after its name; null where why the one before ended tells him nothing. */
export const freshReason = ({ why, reason }: Renewal): string | null =>
  why === 'quiet' || why === 'fresh' ? null : reason

/** A look of a rhythm that found nothing: the look and its one answer, with nothing done along the way. */
function isEmptyLook(item: TalkItem): boolean {
  if (item.kind !== 'message') return false
  const { message, replies } = item
  const [answer, ...more] = replies
  return (
    message.id.startsWith(RHYTHM_IDS) &&
    !message.id.includes(':end:') &&
    message.acts.length === 0 &&
    more.length === 0 &&
    answer?.kind === 'answer' &&
    answer.acts.length === 0 &&
    answer.text.toLowerCase().startsWith(NOTHING_NEW.toLowerCase())
  )
}

/** What may stand inside a run of empty looks without ending it: a tidied memory, a change of agent that says nothing. */
const inRun = (item: TalkItem): boolean =>
  item.kind === 'tidied' || (item.kind === 'fresh' && freshReason(item.renewal) === null)

/** Every line but that of the agent a look started, which is named by none of its own. */
const saysWhy = (item: TalkItem): boolean => item.kind !== 'fresh' || item.renewal.why !== 'fresh'

/** The empty looks in a row as one line. A look of an hour or longer starts a fresh agent: that line is part of the run. */
function folded(items: readonly TalkItem[]): TalkItem[] {
  const out: TalkItem[] = []
  let looks: TalkItem[] = []
  /** what came after the newest look, or before the first */
  let between: TalkItem[] = []
  const close = () => {
    const [first] = looks
    const last = looks.at(-1)
    if (first && last)
      out.push({
        id: `looks:${first.id}`,
        from: 'assistant',
        at: first.at,
        kind: 'looks',
        count: looks.length,
        last: last.at,
      })
    // a look is stored before the agent it starts: what follows the last one is still the run's
    out.push(...(first ? between.filter(saysWhy) : between))
    looks = []
    between = []
  }
  for (const item of items) {
    if (isEmptyLook(item)) {
      // the agent a look started is named by no line of its own
      if (looks.length === 0) out.push(...between.filter(saysWhy))
      looks.push(item)
      between = []
    } else if (inRun(item)) between.push(item)
    else {
      close()
      out.push(item)
    }
  }
  close()
  return out
}

export interface CommentedDocument {
  id: string
  title: string
  /** the newest revision his comments are on */
  revision: number
}

/** What the factory wrote under a comment of his (`commentText`); null for any other message. */
function commentedOn(message: Message): CommentedDocument | null {
  // a verdict with a note is its own message: what the agent says to it has no other place
  if (message.kind !== 'comment' || message.id.startsWith('verdict:')) return null
  // the factory's block comes after his words, so the last of each line is its own
  const last = (pattern: RegExp): RegExpExecArray | undefined => [...message.text.matchAll(pattern)].at(-1)
  const on = last(/^artifact: (artifact_[0-9A-Za-z-]+), revision (\d+)$/gm)
  const title = last(/^document: (.+)$/gm)?.[1]
  return on?.[1] === undefined || title === undefined ? null : { id: on[1], title, revision: Number(on[2]) }
}

/** A comment that went on elsewhere, or that the agent answered in the chat, is a message like any other. */
function foldable(item: TalkItem): CommentedDocument | null {
  if (item.kind !== 'message' || item.message.passed) return null
  // the note on a comment stands on the document; anything else said under it is only here
  return item.replies.every((reply) => reply.id.startsWith(REPLY_NOTE_IDS)) ? commentedOn(item.message) : null
}

/** Comments that follow one another on one document become one line. */
function foldComments(items: readonly TalkItem[]): TalkItem[] {
  const folded: TalkItem[] = []
  for (const item of items) {
    const document = foldable(item)
    if (item.kind !== 'message' || !document) {
      folded.push(item)
      continue
    }
    const before = folded.at(-1)
    if (before?.kind === 'comments' && before.document.id === document.id) {
      folded[folded.length - 1] = {
        ...before,
        document: { ...document, revision: Math.max(document.revision, before.document.revision) },
        messages: [...before.messages, item.message],
        notes: [...before.notes, ...item.replies],
      }
    } else
      folded.push({
        id: item.id,
        from: item.from,
        at: item.at,
        kind: 'comments',
        document,
        messages: [item.message],
        notes: item.replies,
      })
  }
  return folded
}

/**
 * The line of the comments on one document: what he sent, or what became of it. `latest` is the document's newest
 * revision; null while it is not read.
 */
export function commentsWords(
  { document, messages }: { document: CommentedDocument; messages: readonly Message[] },
  latest: number | null,
): string {
  const total = messages.length
  const answered = messages.filter((m) => m.state === 'answered').length
  const counted = total === 1 ? '1 comment' : `${total} comments`
  const revised = latest !== null && latest > document.revision ? `, revision ${latest}` : ''
  if (answered === total) return `${counted} answered${revised}`
  const on = `${counted} on ${document.title}`
  return answered === 0 ? on : `${on}, ${answered} answered${revised}`
}

/** How long after the first act of a line another one still joins it. */
const ACTS_MS = 10 * 60_000

/** Acts that follow each other with nothing of the talk between them are one line. */
function joinActs(items: readonly TalkItem[]): TalkItem[] {
  const joined: TalkItem[] = []
  for (const item of items) {
    const before = joined.at(-1)
    if (item.kind === 'act' && before?.kind === 'act' && item.at - before.at <= ACTS_MS)
      joined[joined.length - 1] = { ...before, acts: [...before.acts, ...item.acts] }
    else joined.push(item)
  }
  return joined
}

/** How long after the closing lines the answer of the same turn may still come. */
const TURN_MS = 2 * 60_000

/**
 * The conversation in the order it is read: what was said, with news and then the answer under the message they name,
 * the closing lines of an earlier ending after the answers of their turn, the acts of the agent's own idea at their time,
 * then how an ended chat ended, and what is still being sent at the end.
 */
export function talkItems(
  messages: readonly Message[],
  own: readonly ThreadActView[],
  pending: readonly Pending[],
  {
    renewals = [],
    tidied = [],
    ended,
  }: { renewals?: readonly Renewal[]; tidied?: readonly number[]; ended?: (Ended & { at: string }) | undefined } = {},
): TalkItem[] {
  const asks = new Set(messages.filter(isEndAsk).map((m) => m.n))
  const underAsk = (m: Message): boolean => m.to !== null && asks.has(m.to)
  // the answer to an ask to close is not shown: only an answer that stands can stand for the same lines
  const answers = new Set(messages.filter((m) => m.kind === 'answer' && !underAsk(m)).map((m) => m.text))
  const lines = ended?.lines ?? null
  const rowsOf = (m: Message): EndingRowOf[] | null => (isLines(m) ? endingLines(m.text, [...answers]) : null)
  const empty = (m: Message): boolean => rowsOf(m)?.length === 0
  const kept = messages.filter(
    (m) => !isEndAsk(m) && !underAsk(m) && !empty(m) && !(isLines(m) && (answers.has(m.text) || m.text === lines)),
  )
  const shown = new Set(kept.map((m) => m.n))
  const under = (m: Message): boolean => m.to !== null && shown.has(m.to)
  const byN = new Map(kept.map((m) => [m.n, m]))
  // a reply to a reply (an answer to an edited comment) stands under the message its chain of `to` starts from
  const topOf = (m: Message, seen = new Set<number>()): number => {
    const parent = m.to === null ? undefined : byN.get(m.to)
    if (parent === undefined || seen.has(m.n)) return m.n
    seen.add(m.n)
    return topOf(parent, seen)
  }
  const replies = Map.groupBy(
    kept.filter(under).toSorted((a, b) => Number(a.kind === 'answer') - Number(b.kind === 'answer') || a.n - b.n),
    (m) => topOf(m),
  )
  const orderOf = (m: Message): number => {
    if (!isLines(m)) return Date.parse(m.storedAt)
    const written = Date.parse(m.storedAt)
    const last = kept
      .filter((other) => other.kind === 'answer')
      .map((other) => Date.parse(other.storedAt))
      .filter((at) => at >= written && at - written <= TURN_MS)
    return Math.max(written, ...last) + 1
  }
  const said: TalkItem[] = kept
    .filter((m) => !under(m))
    .map((message) => ({
      id: message.id,
      // the talk goes to an appended message of the `user`: that is a send from this page, which stands here as pending
      // first. A stored one is history, also his own, and moves nothing he reads
      from: 'assistant',
      at: orderOf(message),
      kind: 'message',
      message,
      replies: replies.get(message.n) ?? [],
      rows: rowsOf(message),
    }))
  const acts: TalkItem[] = own.map((act) => ({
    id: actKey(act),
    from: 'assistant',
    at: Date.parse(act.at),
    kind: 'act',
    acts: [act],
  }))
  const stored = new Set(messages.map((m) => m.id))
  const thin: TalkItem[] = [
    ...renewals.map((renewal): TalkItem => ({
      id: `fresh:${renewal.id}`,
      from: 'assistant',
      at: Date.parse(renewal.at),
      kind: 'fresh',
      renewal,
    })),
    ...tidied.map((at): TalkItem => ({ id: `tidied:${at}`, from: 'assistant', at, kind: 'tidied' })),
  ]
  // the lines stand once, as the ending
  const told = lines === null ? said : said.filter((item) => item.kind !== 'message' || item.message.text !== lines)
  const ending: TalkItem[] = ended
    ? [
        {
          id: 'ending',
          from: 'assistant',
          at: Date.parse(ended.at),
          kind: 'ending',
          ended,
          rows: endingLines(lines ?? '', [...answers]) ?? [],
        },
      ]
    : []
  return [
    ...foldComments(folded(joinActs([...told, ...acts, ...thin].toSorted((a, b) => a.at - b.at)))),
    ...ending,
    ...pending
      .filter((one) => !stored.has(one.id))
      .map((one): TalkItem => ({ id: one.id, from: 'user', at: one.at, kind: 'pending', pending: one })),
  ]
}

/** Why there is no chat to open or to start. */
export const CHATS_OFF = 'No product has chats switched on.'

/** Where a question with answers stands: still to be answered, and the answer he tapped. */
export interface Asked {
  n: number
  open: boolean
  picked: string | null
}

/** A question with its card: what the chat's own read and the server's open question both give. */
export interface QuestionAsk {
  n: number
  text: string
  options: readonly { answer: string; means: string }[]
  storedAt: string
}

/** The questions that give answers, and the server's open one, which may not be loaded or give none. */
function questionsWith(messages: readonly Message[], server: ThreadView['asked']): QuestionAsk[] {
  const loaded = messages.flatMap((m) =>
    m.kind === 'question' && m.options !== null ? [{ ...m, options: m.options }] : [],
  )
  return server && !loaded.some((one) => one.n === server.n)
    ? [...loaded, server].toSorted((a, b) => a.n - b.n)
    : loaded
}

/** The message of his that closed question `n`: a tap on it, or words of his own after it. */
export const closerOf = (messages: readonly Message[], n: number): Message | undefined =>
  messages.find(
    (m) =>
      m.author === 'owner' &&
      m.n > n &&
      (m.kind === 'message' || m.kind === 'marks' || m.kind === 'comment') &&
      (m.answers === null || m.answers === n),
  )

/** The questions that still wait for his answer, the oldest first. */
export const openAsks = (
  messages: readonly Message[],
  pending: readonly Pending[],
  server: ThreadView['asked'],
): QuestionAsk[] => {
  const asked = askedOf(messages, pending, server)
  return questionsWith(messages, server).filter((one) => asked.get(one.n)?.open)
}

/**
 * Each question with answers, and the server's open one. It is open until an answer is tapped, or he writes after it: the
 * same rule the server holds (`openQuestion`). What is still being sent from here counts too.
 */
export function askedOf(
  messages: readonly Message[],
  pending: readonly Pending[],
  server: ThreadView['asked'] = null,
): Map<number, Asked> {
  const stored = new Set(messages.map((m) => m.id))
  const sending = pending.filter((one) => !stored.has(one.id))
  const his = messages.filter(
    (m) => m.author === 'owner' && (m.kind === 'message' || m.kind === 'marks' || m.kind === 'comment'),
  )
  return new Map(
    questionsWith(messages, server).map((m) => {
      const tapped =
        messages.find((other) => other.answers === m.n)?.text ?? sending.find((one) => one.answers === m.n)?.text
      const written =
        his.some((other) => other.n > m.n && other.answers === null) || sending.some((one) => one.answers === undefined)
      return [m.n, { n: m.n, open: tapped === undefined && !written, picked: tapped ?? null }]
    }),
  )
}

/** The message the line over the box speaks of: the newest to the agent with no answer. */
export const openMessage = (messages: readonly Message[]): Message | null =>
  messages.findLast((m) => m.state !== null && m.state !== 'answered' && !isEndAsk(m)) ?? null

const QUIET_AFTER_MS = 60_000

/** Whether Stop has something to end: a turn that runs, or a stored message that waits for its agent. */
export const stoppable = (
  agent: ThreadView['agent'],
  open: { n?: number; state?: Message['state']; heldWhy: string | null } | null,
): boolean =>
  agent?.state === 'working' || (open?.n !== undefined && open.state !== 'stopped' && !isStuck(open.heldWhy))

/** What the agent of a chat is at, for the line over the box, from the chat's own read; null with nothing to say. */
export function agentWords(input: {
  agent: ThreadView['agent']
  open: { takenAt: string | null; heldWhy: string | null; state?: Message['state'] } | null
  heardAt: string | null
  now: number
}): string | null {
  const { agent, open, heardAt, now } = input
  if (open?.state === 'stopped') {
    if (agent?.state === 'helpers') return 'Stopped. Its helpers finish.'
    return agent?.state === 'working' ? 'Still working. It gets nothing new.' : null
  }
  // why nothing picks the message up stands at the message itself
  if (!agent && open?.heldWhy) return null
  if (!agent || agent.state === 'starting') return open ? 'Starting an agent' : null
  if (agent.state === 'error') return 'Its model had an error. It tries again.'
  if (agent.state === 'helpers') return 'Waits for its helpers'
  if (!open) return agent.state === 'working' ? 'Working' : null
  if (!open.takenAt) return 'Reading your message'
  // no hook tells that it thinks: after a minute without a sign the line says when the last one came
  const heard = heardAt === null ? null : Math.max(Date.parse(heardAt), Date.parse(open.takenAt))
  if (heard !== null && now - heard >= QUIET_AFTER_MS) return `Working, last heard ${clock(heard)}`
  return `Working for ${format.duration(Math.max(0, now - Date.parse(open.takenAt)), 'words')}`
}

// -- what stands beside the talk ------------------------------------------------------------------------------------------

/** The tabs of a chat, in the order drawn; the first is the talk itself, which stands beside the others on a wide screen. */
export const TALK_TABS = ['talk', 'work', 'result', 'notes'] as const
export type TalkTab = (typeof TALK_TABS)[number]
export type SideTab = Exclude<TalkTab, 'talk'>
export const TAB_WORDS: Record<TalkTab, string> = {
  talk: 'Talk',
  work: 'Work',
  result: 'Results',
  notes: 'Notes',
}

/** What the address may name: the tabs, and those that stood here before, which old links still say. */
export const TAB_ADDRESSES = [...TALK_TABS, 'plan', 'agents', 'docs'] as const
const WAS: Partial<Record<(typeof TAB_ADDRESSES)[number], TalkTab>> = { plan: 'work', agents: 'work', docs: 'result' }
export const tabOf = (address: (typeof TAB_ADDRESSES)[number]): TalkTab =>
  WAS[address] ?? TALK_TABS.find((one) => one === address) ?? 'talk'

/** How many documents of a chat stand in its list; the rest are behind "All documents". */
export const DOCS_SHOWN = 30

type ChatDocument = ArtifactList['artifacts'][number]

/** Why a document waits for him: he has not opened it, or it changed since he looked; null otherwise. */
export function unseenWords(document: Pick<ChatDocument, 'openedAt' | 'changedSinceSeen'>): 'New' | 'Changed' | null {
  if (document.openedAt === null) return 'New'
  return (document.changedSinceSeen?.changes.length ?? 0) > 0 ? 'Changed' : null
}

export const unseenCount = (documents: readonly ChatDocument[]): number =>
  documents.filter((one) => unseenWords(one) !== null).length

/** More plans than this are rows with a bar each before one is opened. */
export const PLANS_AS_ROWS = 6

export type ChatPlan = ThreadView['plans'][number]

/** The plan an act is about: a landing names it in its detail, a pause or resume as its target. */
const planOfAct = (act: ThreadActView): string | null => {
  if (typeof act.detail.plan === 'string') return act.detail.plan
  return act.act.startsWith('plan.') ? (act.target.split('@')[0] ?? null) : null
}

/** The chat's plans in the order of the picker: the one named last in the talk first, then the one held last. */
export function plansInOrder(chat: Pick<ThreadView, 'plans' | 'messages' | 'own'>): ChatPlan[] {
  const named = new Map<string, number>()
  const name = (plan: string | null, at: string) => {
    if (plan !== null) named.set(plan, Math.max(named.get(plan) ?? 0, Date.parse(at)))
  }
  for (const message of chat.messages) {
    name(message.plan, message.storedAt)
    for (const act of message.acts) name(planOfAct(act), act.at)
  }
  for (const act of chat.own) name(planOfAct(act), act.at)
  return chat.plans.toSorted(
    (a, b) =>
      (named.get(b.plan) ?? 0) - (named.get(a.plan) ?? 0) ||
      Date.parse(b.since) - Date.parse(a.since) ||
      a.name.localeCompare(b.name, 'en', { numeric: true }),
  )
}

/**
 * The plan the Plan tab opens: the one the address names, else the first of the picker; null: the chat's plans stand as
 * rows (more than `PLANS_AS_ROWS`, none named), or it has none.
 */
export function openPlan(ordered: readonly ChatPlan[], asked: string): ChatPlan | null {
  const named = ordered.find((one) => one.plan === asked)
  if (named) return named
  return ordered.length > PLANS_AS_ROWS ? null : (ordered[0] ?? null)
}

export interface PlanFigures {
  /** build rows done, of `total`; both null: the roadmap no longer carries the plan */
  built: number | null
  total: number | null
  /** the bar's steps; null: a finished or a later plan, or one the roadmap lost */
  steps: readonly PlanStep[] | null
  now: PlanNow | null
  /** null: the roadmap says none (a finished plan, a later one) */
  end: PlanEnd | null
}

/** What the roadmap says about one plan: an open one, one finished lately or one not being built yet. */
export function planFigures(roadmap: PlanRoadmapModel | undefined, ref: string): PlanFigures {
  const entry = roadmap?.entries.find((one) => one.plan === ref)
  if (entry) {
    const { built, buildTotal: total, steps, now, end } = entry
    return { built, total, steps, now, end }
  }
  const done = roadmap?.recent.find((one) => one.plan === ref)
  if (done) return { ...doneCount(done), steps: null, now: done.now, end: null }
  const later = roadmap?.later.find((one) => one.plan === ref)
  if (later) return { built: 0, total: later.rows, steps: null, now: later.now, end: null }
  return { built: null, total: null, steps: null, now: null, end: null }
}

const dayWords = (at: number): string => format.date(new Date(at), 'long', { year: undefined })

/** When a held plan would end, started now: "About 18:00 today", else what makes it unknown. */
export function ifStartedWords(end: { endsAt: string | null; why: string | null }, now: number): string {
  if (end.endsAt === null) return endWords(end, now)
  const on = endDay(end.endsAt, now)
  const day = on === null ? 'today' : `on ${on}`
  return `About ${clock(end.endsAt)} ${day}, if it starts now`
}

/** When a plan ends, in the words every page prints; null for one that is over or says nothing. */
export const planEnd = (figures: Pick<PlanFigures, 'now' | 'end'>, now: number): string | null =>
  figures.now?.state === 'over' || figures.end === null ? null : endWords(figures.end, now)

const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

/** When a step was built, as short as it can be said: the time today, else the day. */
const builtAt = (at: string, now: number): string => {
  const then = new Date(at)
  return format.date(then) === format.date(new Date(now)) ? clock(at) : dayWords(then.getTime())
}

/** What the line over the new messages says: since the time today, else the day, of the first one. */
export const newSinceWords = (at: string, now: number): string => `New since ${builtAt(at, now)}`

/** The titles of the steps a step still waits for, the one the narrow list nests it under first. */
function blockers(graph: PlanGraphModel, id: string): string[] {
  const held = new Set(graph.edges.flatMap((edge) => (edge.to === id && !edge.satisfied ? [edge.from] : [])))
  return (blockersInOrder(graph).get(id) ?? [])
    .filter((from) => held.has(from))
    .flatMap((from) => graph.nodes.find((node) => node.id === from)?.title ?? [])
}

/** The one line under a step's title. */
export function stepLine(node: PlanGraphNode, graph: PlanGraphModel, now: number): string {
  if (node.closed) {
    if (node.outcome !== null && !SHIPPED.has(node.outcome)) return 'dropped'
    return node.closedAt === null ? 'shipped' : `shipped, ${builtAt(node.closedAt, now)}`
  }
  const stands = node.issue === null ? null : pulseStateOf({ state: node.state, queueKind: null })
  if (stands === 'running') return NOW_WORDS.atWork.word
  if (stands === 'proving') return NOW_WORDS.proving.word
  const gate = node.root?.gate
  if (gate?.kind === 'owner' || node.root?.class === 'owner' || node.gates.includes('owner')) return 'you'
  const [first] = blockers(graph, node.id)
  if (first !== undefined) return `waits for ${first}`
  if (gate?.kind === 'date' && gate.nextCheck !== null) return `waits until ${dayWords(Date.parse(gate.nextCheck))}`
  if (node.root && node.root.class !== 'work') return node.root.why
  return 'next'
}

/**
 * What each step waits on, the one furthest down the chain first: the narrow list draws a step under its first blocker,
 * so it never reads as coming before one it waits for.
 */
export function blockersInOrder(graph: PlanGraphModel): Map<string, string[]> {
  const waits = new Map<string, string[]>()
  for (const edge of graph.edges) {
    if (edge.kind !== 'after' && edge.kind !== 'needs') continue
    waits.set(edge.to, [...(waits.get(edge.to) ?? []), edge.from])
  }
  const depths = new Map<string, number>()
  const depth = (id: string): number => {
    const known = depths.get(id)
    if (known !== undefined) return known
    depths.set(id, 0) // a cycle stops here
    const found = Math.max(0, ...(waits.get(id) ?? []).map((one) => depth(one) + 1))
    depths.set(id, found)
    return found
  }
  for (const blockers of waits.values()) blockers.sort((a, b) => depth(b) - depth(a))
  return waits
}

/** More open steps than this and the built ones are counted, not drawn. */
const OPEN_STEPS_DRAWN = 40

/** The steps a plan's chain draws, and how many done ones are only counted. */
export function drawnSteps(graph: PlanGraphModel): { steps: PlanGraphNode[]; counted: number } {
  const open = graph.nodes.filter((node) => !node.closed)
  if (open.length <= OPEN_STEPS_DRAWN) return { steps: graph.nodes, counted: 0 }
  return { steps: open, counted: graph.nodes.length - open.length }
}
