import { whenWords } from '@software-factory/contract'
import type { IssueOutcome, IssueState } from '@software-factory/contract'
import { type Actor, isThreadActor, ORDERED_PAUSE } from '../../kernel/events.ts'
import { type Effect, finalize, finalizeClosed, noteLead, startLead, startWatch } from './effects.ts'
import type { EventKind, IssueEvent } from './events.ts'
import {
  type Issue,
  MAX_REGRESSIONS,
  MAX_RESTARTS,
  movable,
  outstandingDecisions,
  REOPEN_WINDOW_MS,
  WAITS,
  type Wait,
  type WaitReason,
  type WaitSpec,
} from './issue.ts'

/** What a cell reads: the Issue as its events made it, the event, and the time. */
export interface Ctx<K extends EventKind = EventKind> {
  issue: Issue
  event: IssueEvent<K>
  now: Date
}

/**
 * One `(state, event)` cell's answer: move (to the same state, too: the event is recorded), refuse (the verb's error,
 * named), or ignore (why this changes nothing). A move to `waiting` names its wait, keeps the current one when the
 * Issue already waits, or `update`s it in place (same `since`, same `told`), and says `heard` when its own effect
 * tells the lead the event (so the wait begins told); a move to `closed` names its outcome.
 */
export type Cell =
  | { to: 'waiting'; wait?: WaitSpec; update?: WaitSpec; heard?: true; effects: Effect[] }
  | { to: 'closed'; outcome: IssueOutcome; effects: Effect[] }
  | { to: 'settling' | 'queued' | 'working' | 'watching'; effects: Effect[] }
  | { refuse: string }
  | { ignore: string }

/** The total table: every state takes every event. A missing cell fails `tsc`. */
export type Table = { [S in IssueState]: { [E in EventKind]: (ctx: Ctx<E>) => Cell } }

const refuse = (why: string): Cell => ({ refuse: why })
/** The read that tells a refused caller where the Issue stands; every refusal names a command (`table-refusals.test.ts` walks the table and fails on one that names none). */
const show = (issue: Issue): string => `\`factory issue show ${issue.id}\``
const ignore = (why: string): Cell => ({ ignore: why })
const said = (why: string) => (): Cell => ({ ignore: why })
const refused =
  (why: (ctx: { issue: Issue; event: { actor: Actor } }) => string) =>
  (ctx: { issue: Issue; event: { actor: Actor } }): Cell => ({
    refuse: why(ctx),
  })

const next = (issue: Issue): number => issue.version + 1
/** The actors that are the owner's own word: his token, his orchestrator's and Hermes's. */
const OWNER_VOICES: ReadonlySet<Actor> = new Set<Actor>(['owner', 'orchestrator', 'owner:hermes'])
/** A close finalizes the attempt there is, and cleans the Issue's branches; an Issue never admitted has none. */
const closing = (issue: Issue): Effect[] => (issue.attempt > 0 ? [finalizeClosed(issue.id, issue.attempt)] : [])
/**
 * Back to work: the lead hears what ended its wait, and every note recorded while it waited (a note to a waiting lead
 * plans nothing, since a wait may have no lead to type to, and an effect that cannot run holds back the Issue's next).
 */
const resume = (issue: Issue): Cell =>
  // its lead left for a drain: the next one reads in its brief what ended the wait
  leadLeft(issue)
    ? { to: 'queued', effects: [] }
    : {
        to: 'working',
        effects: [noteLead(issue.id, issue.attempt, (issue.wait?.told ?? issue.version) + 1, next(issue))],
      }

/** The attempt ended for a drain while the Issue waited. */
const leadLeft = (issue: Issue): boolean => issue.leftAttempt === issue.attempt

type LeadCtx = { issue: Issue; event: { kind: EventKind; payload: { attempt: number | null } } }

/** A lead's verb speaks for the attempt it was filed under; a later attempt's lead has not said it. */
const byLead =
  <C extends LeadCtx>(cell: (ctx: C) => Cell) =>
  (ctx: C): Cell => {
    const filedFor = ctx.event.payload.attempt
    if (filedFor !== ctx.issue.attempt) {
      return refuse(
        `${ctx.event.kind} was filed for attempt ${filedFor}; the Issue is on attempt ${ctx.issue.attempt}: read what is current with ${show(ctx.issue)}`,
      )
    }
    return cell(ctx)
  }

/** A lead's verb as the lead types it, for the refusal that names it. */
const VERB_WORDS: Partial<Record<EventKind, string>> = {
  shipped: 'ship',
  deferred: 'defer',
  closed: 'close',
  submitted: 'artifact submit',
  asked: 'issue ask',
  errand_raised: 'errand raise',
  stalled: 'block',
}

/** Whose word ends a pause, the time aside: an agent ends its own, never one it set on the owner's message. */
function endedBy(wait: Wait & { reason: 'paused' }): string {
  if (wait.by === undefined) return "the owner's word"
  return ORDERED_PAUSE.test(wait.detail) ? 'a later word of the owner' : "the owner's word or that agent's own"
}

/**
 * What a refused lead verb says about the wait that refuses it: what the Issue waits for, how that ends, and the verb
 * that does what the lead wanted. A lead that raised an Errand and shipped in the same turn is the case this exists for.
 */
function waitHint(issue: Issue, event: { kind: EventKind; payload?: unknown }): string {
  const { wait } = issue
  if (!wait) return ''
  const verb = VERB_WORDS[event.kind] ?? event.kind
  // `ship`, `defer` and `close` are taken again once the wait ends; the others (a second ask, a second submit) are not what comes next.
  const repeats = event.kind === 'shipped' || event.kind === 'deferred' || event.kind === 'closed'
  const later = repeats ? `then \`${verb}\`` : 'then carry on with the work'
  const ends = WAITS[wait.reason].ends
  switch (wait.reason) {
    case 'errand':
      return `it waits for an Errand (${wait.holds.id}: ${ends}), so \`${verb}\` is not taken now: raise the Errand as the last step, end the turn, and ${repeats ? `\`${verb}\`` : 'carry on'} after the note that it is done; an Errand's wait is never ended by a verb of yours, so raise one only for a person's hands`
    case 'decision':
      return `it waits for the answer to a Decision (${wait.holds.id}: ${ends}), so \`${verb}\` is not taken now: end the turn; the answer comes back as a note, ${later}. If the Decision names a default and you already went on with it, settle it yourself: \`factory decision take-default ${wait.holds.id} --attempt <n>\` ends this wait at once`
    case 'review':
      return `it waits for the verdict on an artifact (${wait.holds.id}: ${ends}), so \`${verb}\` is not taken now: end the turn; the verdict comes back as a note, ${later}`
    case 'dependency': {
      const after = awaited(wait)
      if (event.kind === 'deferred') {
        return `it is already waiting for ${after}: it resumes by itself ${over(wait)}, so end the turn; ${wait.gates ? `\`factory read chain --issue ${issue.id}\`` : show(issue)} lists what it waits for`
      }
      return `it waits for ${after}${wait.gates ? '' : ' to close'}, so \`${verb}\` is not taken now: end the turn; it resumes by itself`
    }
    case 'timer':
      return ''
    case 'external':
      return `it waits on the review of ${wait.holds.id} (${ends}), so \`${verb}\` is not taken now: end the turn; the poll wakes it with what the reviewer did, ${later}`
    case 'paused':
      return `${wait.by ? 'the agent of a chat' : 'the owner'} paused it (${wait.detail}), so \`${verb}\` is not taken now: end the turn and do not report a block; ${endedBy(wait)} or its time ends the pause, and you hear then, ${later}`
    case 'release':
      return `it is landed and waits for its release (${ends}), so \`${verb}\` is not taken now: end the turn; a red release wakes you with what failed`
    default:
      return `it waits (${wait.reason}: ${ends}); \`${verb}\` is taken only from a timed wait or while working: a stall is the steward's to end, so end the turn`
  }
}

/** A timed wait takes the lead's verbs as working does; every other wait keeps its own exit, and the refusal names it. */
const fromTimer =
  <C extends { issue: Issue; event: { kind: EventKind; payload?: unknown } }>(cell: (ctx: C) => Cell) =>
  (ctx: C): Cell =>
    ctx.issue.wait?.reason === 'timer' ? cell(ctx) : refuse(waitHint(ctx.issue, ctx.event))

/** Whether the lead's own \`defer\` set this wait: not a steward's, an Errand's review or an owner's pause. */
const ownDefer = (wait: Wait | null): boolean =>
  (wait?.reason === 'dependency' || wait?.reason === 'external') && wait.own === true

/** \`ship\` and \`close\` say the work is over, so they withdraw the lead's own wait too; no other verb does. */
const fromOwnWait =
  <C extends { issue: Issue; event: { kind: EventKind; payload?: unknown } }>(cell: (ctx: C) => Cell) =>
  (ctx: C): Cell =>
    ownDefer(ctx.issue.wait) ? cell(ctx) : fromTimer(cell)(ctx)

const noLeadYet = refused(
  ({ issue }) => `no lead works it yet: a lead's verbs are taken once one starts; ${show(issue)} says where it stands`,
)
/** A shipped Issue's watch ends by itself: a fault the lead finds meanwhile is a signal. */
const watchHint = (issue: Issue): string =>
  `it shipped: the watch is on, and verify ends it: end the turn, and file a fault found meanwhile with \`factory signal file --from agent:${issue.repo} --title "..." --text "..."\``
const watchIsOn = refused(({ issue }) => watchHint(issue))
/** The owner reopens a closed Issue; everyone else files the work as a signal. */
const closedWay = (issue: Issue, actor: Actor): string =>
  actor === 'owner' || actor === 'orchestrator' || actor === 'owner:hermes'
    ? `reopen it with \`factory issue reopen ${issue.id} --reason "..."\``
    : `file the work as a signal with \`factory signal file --from agent:${issue.repo} --repo ${issue.repo} --title "..." --text "..."\``
const isClosed = refused(({ issue, event }) => `it is closed: ${closedWay(issue, event.actor)}`)
const closedAlready = refused(({ issue, event }) => `it is closed already: ${closedWay(issue, event.actor)}`)
const notClosed = refused(({ issue }) => `it is not closed: nothing to reopen; ${show(issue)} says where it stands`)
const factoryNews = (state: string) => said(`${state}: no attempt is running for this to concern`)

const admit = (ctx: Ctx<'admitted'>): Cell => ({
  to: 'working',
  effects: [startLead(ctx.issue.id, ctx.issue.attempt + 1)],
})

const leadStarted = (ctx: Ctx<'lead_started'>): Cell =>
  ctx.event.payload.attempt === ctx.issue.attempt
    ? { to: 'working', effects: [] }
    : ignore(`a lead of attempt ${ctx.event.payload.attempt}; the Issue is on attempt ${ctx.issue.attempt}`)

/**
 * The factory records the start after the terminal is up, and a quick lead may stall before it: the start still belongs to the
 * attempt, and without it the Issue has no seat to read (`movable`), so a light lead's stalls would never move it up. The
 * wait stays as the stall made it.
 */
const lateLeadStart = (ctx: Ctx<'lead_started'>): Cell =>
  ctx.event.payload.attempt === ctx.issue.attempt && ctx.issue.wait?.reason !== 'lead_gone'
    ? { to: 'waiting', effects: [] }
    : ignore(
        `waiting: a lead of attempt ${ctx.event.payload.attempt} started; the Issue is on attempt ${ctx.issue.attempt}`,
      )

const leadGone = (ctx: Ctx<'lead_gone'>): Cell => {
  const { issue } = ctx
  if (ctx.event.payload.attempt !== issue.attempt) {
    return ignore(`lead_gone is for attempt ${ctx.event.payload.attempt}; the Issue is on attempt ${issue.attempt}`)
  }
  if (leadLeft(issue)) return ignore('its lead left for a drain: the wait goes on without one')
  // A gone lead of a handed-over landing keeps the worktree: the next one lands from it.
  if (issue.restarts < MAX_RESTARTS) {
    return { to: 'queued', effects: [finalize(issue.id, issue.attempt, undefined, issue.landing !== undefined)] }
  }
  const detail = `the lead was gone ${issue.restarts + 1} times: ${ctx.event.payload.detail}`
  return { to: 'waiting', wait: { reason: 'lead_gone', detail }, effects: [] }
}

/**
 * A queued Issue takes a new seat. One that was moved up already takes none that asks to move up: the move is spent, and the
 * next lead would start on the seat with the flag and no step left to take.
 */
const reseat = (ctx: Ctx<'seated'>): Cell =>
  ctx.issue.movedUp > 0 && ctx.event.payload.moveUp
    ? refuse(
        `it was moved up already: a seat that asks to move up is spent; set the seat without moveUp, or name the strong row with seat.why; ${show(ctx.issue)} says where it stands`,
      )
    : { to: 'queued', effects: [] }

/** The seat is set only while no lead works: a lead that started keeps the seat it started on. */
const seatTaken = (ctx: Ctx<'seated'>): Cell =>
  refuse(
    `it is ${ctx.issue.state} (attempt ${ctx.issue.attempt}): the seat is set only while it is settling or queued; ${show(ctx.issue)} names the seat it runs on`,
  )

/** A note that asks nothing of a lead at work is typed to none: silent, or an alert reading up again. */
const heard =
  (to: 'working' | 'watching') =>
  (ctx: Ctx<'noted'>): Cell => ({
    to,
    effects:
      ctx.event.payload.silent || ctx.event.payload.recovered || ctx.event.payload.partial
        ? []
        : [noteLead(ctx.issue.id, ctx.issue.attempt, next(ctx.issue), next(ctx.issue))],
  })
const noteWorking = heard('working')
const noteWatching = heard('watching')

/** An amend that leaves every fact as it was is no event of the Issue's. */
const changing =
  (cell: (ctx: Ctx<'amended'>) => Cell) =>
  (ctx: Ctx<'amended'>): Cell => {
    const { changed, body, title, checkpoint } = ctx.event.payload
    return changed.length === 0 && body === undefined && title === undefined && checkpoint === undefined
      ? ignore('nothing changed: the facts read so already')
      : cell(ctx)
  }
/** A working or watching lead hears an amend at its next turn, as it hears a note. */
const amendHeard = (to: 'working' | 'watching') =>
  changing((ctx) => ({ to, effects: [noteLead(ctx.issue.id, ctx.issue.attempt, next(ctx.issue), next(ctx.issue))] }))
/** With no lead to tell, an amend is recorded: the next brief reads it, and the end of a wait carries it (resume). */
const amendKept = (to: 'settling' | 'queued' | 'waiting') => changing(() => ({ to, effects: [] }))
const amendClosed = refused(
  ({ issue, event }) => `it is closed: its facts are history; ${closedWay(issue, event.actor)}, or file a new Issue`,
)

/**
 * A note to a waiting Issue is recorded and typed to no one: the note_lead of whatever ends the wait carries it (resume);
 * a new attempt's brief reads it otherwise.
 */
const noteWaiting = (): Cell => ({ to: 'waiting', effects: [] })

/**
 * A note to a waiting Issue is carried by whatever ends the wait. The one wait the owner's own word ends is a review
 * wait: the poll answers to a reviewer, and his note says no reviewer is coming (or what to do about the one that did),
 * so it ends the wait and the lead, or the next attempt when its session is gone, hears it at once. Any other voice's
 * note waits for the wake, as before.
 */
const noteOnWait = (ctx: Ctx<'noted'>): Cell =>
  ctx.issue.wait?.reason === 'external' && OWNER_VOICES.has(ctx.event.actor) ? resume(ctx.issue) : noteWaiting()

const ask = byLead((ctx: Ctx<'asked'>): Cell => ({
  to: 'waiting',
  wait: { reason: 'decision', holds: ctx.event.payload.decision },
  effects: [],
}))
/**
 * What the steward does instead of a lead's verb: only to a stall, and never to a lost lead's, which a requeue alone
 * ends (a new attempt). A lead's own sending goes to `lead`.
 */
const orSteward =
  <C extends Ctx<'errand_raised'> | Ctx<'closed'>>(verb: string, steward: (ctx: C) => Cell) =>
  (lead: (ctx: C) => Cell) =>
  (ctx: C): Cell => {
    if (ctx.event.actor !== 'steward') return lead(ctx)
    const reason = ctx.issue.wait?.reason
    return reason && WAITS[reason].stall && reason !== 'lead_gone'
      ? steward(ctx)
      : refuse(
          `the steward ${verb} only a stall its lead can still be woken from: ${show(ctx.issue)} says where it stands`,
        )
  }
const submit = byLead((ctx: Ctx<'submitted'>): Cell => ({
  to: 'waiting',
  wait: { reason: 'review', holds: ctx.event.payload.artifact },
  effects: [],
}))
const raiseErrand = byLead((ctx: Ctx<'errand_raised'>): Cell => {
  const { actor, payload } = ctx.event
  // anyone else only joins two Errands: the Issue moves off the one it waits for, and nothing is raised
  const { wait } = ctx.issue
  if (actor !== 'lead' && actor !== 'steward' && !(wait?.reason === 'errand' && wait.holds.id === payload.from)) {
    return refuse(`only a join moves an Errand wait: ${show(ctx.issue)} says what it waits for`)
  }
  return { to: 'waiting', wait: { reason: 'errand', holds: payload.errand }, effects: [] }
})

const defer = byLead((ctx: Ctx<'deferred'>): Cell => {
  const { payload } = ctx.event
  if ('until' in payload) {
    if (Date.parse(payload.until) <= ctx.now.getTime()) {
      return refuse(
        `deferred needs a time ahead of now: \`factory issue defer ${ctx.issue.id} --attempt ${ctx.issue.attempt} --until <a time in the future>\``,
      )
    }
    const why = payload.reason === undefined ? {} : { detail: payload.reason }
    const asked = payload.asked === undefined ? {} : { asked: payload.asked }
    const dated = payload.dated ? { dated: true as const } : {}
    return { to: 'waiting', wait: { reason: 'timer', until: payload.until, ...asked, ...dated, ...why }, effects: [] }
  }
  // the steward's defer is not the lead's to withdraw
  const own = ctx.event.actor === 'lead' ? { own: true as const } : {}
  if ('review' in payload) {
    return {
      to: 'waiting',
      wait: { reason: 'external', holds: { id: payload.review, summary: `the review of ${payload.review}` }, ...own },
      effects: [],
    }
  }
  if (payload.after.includes(ctx.issue.id)) {
    return refuse(
      `an Issue is not after itself: name other Issues with \`factory issue defer ${ctx.issue.id} --attempt ${ctx.issue.attempt} --after <issue id>\``,
    )
  }
  const gates = payload.gates === undefined ? {} : { gates: [...new Set(payload.gates)] }
  return {
    to: 'waiting',
    wait: { reason: 'dependency', after: [...new Set(payload.after)], ...gates, ...own },
    effects: [],
  }
})

/** The steward defers a holder behind an Issue that waits for the claim it keeps: only `after`, only for the attempt there is. */
const stewardDefer = (ctx: Ctx<'deferred'>): Cell => {
  const { payload } = ctx.event
  const behind = `\`factory issue defer ${ctx.issue.id} --attempt ${ctx.issue.attempt} --after <issue id>\``
  if ('until' in payload) return refuse(`the steward defers only behind other Issues, never until a time: ${behind}`)
  if ('review' in payload) return refuse(`the steward defers only behind other Issues, never on a review: ${behind}`)
  return defer(ctx)
}
const noWaitToMove = (issue: Issue): Cell =>
  refuse(`the factory only moves a dependency wait off a superseded Issue: ${show(issue)} says where it stands`)

/** The same wait, after other Issues: it began when it began, so what the lead has not heard yet still reaches it. */
const moveWait = (ctx: Ctx<'deferred'>): Cell => {
  const { wait } = ctx.issue
  const { payload } = ctx.event
  if (wait?.reason !== 'dependency' || !('after' in payload) || !payload.replaced) return noWaitToMove(ctx.issue)
  return { to: 'waiting', update: { ...wait, after: payload.after }, effects: [] }
}

const deferredBy =
  (lead: (ctx: Ctx<'deferred'>) => Cell) =>
  (ctx: Ctx<'deferred'>): Cell => {
    if (ctx.event.actor === 'factory') return noWaitToMove(ctx.issue)
    return ctx.event.actor === 'steward' ? stewardDefer(ctx) : lead(ctx)
  }

/**
 * From a wait: the steward backs a stall off until a time (a timed wait, so the lead is not woken to stall again), never a
 * lost lead's, which a requeue alone ends; every other deferral is a timed wait's own.
 */
const heldOrFromTimer = (ctx: Ctx<'deferred'>): Cell => {
  if (ctx.event.actor === 'factory') return moveWait(ctx)
  const reason = ctx.issue.wait?.reason
  if (ctx.event.actor === 'steward' && 'until' in ctx.event.payload && reason && WAITS[reason].stall) {
    if (reason !== 'lead_gone') return defer(ctx)
  }
  return repeatedWait(ctx) ?? fromTimer(deferredBy(defer))(ctx)
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a)
  return left.size === new Set(b).size && b.every((item) => left.has(item))
}

/** What a dependency wait names, in words: its Issues and its gates. */
const awaited = (wait: { after: readonly string[]; gates?: readonly string[] | undefined }): string =>
  [...wait.after, ...(wait.gates ?? [])].join(', ')

/** When a dependency wait is over, in words. */
const over = (wait: { gates?: readonly string[] | undefined }): string =>
  wait.gates ? 'when its Issues have closed and its gates passed' : 'when they close'

/** A cut `until` is recomputed on every call, so two cut ones are the same when the times asked for are, under the same cap. */
function sameTimer(
  wait: { until: string; asked?: string; dated?: true },
  payload: { until: string; asked?: string; dated?: true },
): boolean {
  if (wait.asked !== undefined && payload.asked !== undefined) {
    return Date.parse(wait.asked) === Date.parse(payload.asked) && Boolean(wait.dated) === Boolean(payload.dated)
  }
  return Date.parse(wait.until) === Date.parse(payload.until)
}

/**
 * A lead's defer that says what the Issue already waits for (the same Issues, the same review, the same time) is a retry
 * that changes nothing: answered as such, never refused, since the lead cannot know its first call went through.
 */
function repeatedWait(ctx: Ctx<'deferred'>): Cell | null {
  const { wait } = ctx.issue
  const { payload } = ctx.event
  if (ctx.event.actor === 'steward' || !wait || payload.attempt !== ctx.issue.attempt) return null
  if (wait.reason === 'dependency' && 'after' in payload && !wait.watching) {
    if (!sameSet(payload.after, wait.after) || !sameSet(payload.gates ?? [], wait.gates ?? [])) return null
    return ignore(
      `it is already waiting for ${awaited(wait)}: nothing changed, it resumes by itself ${over(wait)}, so end the turn`,
    )
  }
  if (wait.reason === 'external' && 'review' in payload && payload.review === wait.holds.id) {
    return ignore(`it is already waiting on the review of ${wait.holds.id}: nothing changed, end the turn`)
  }
  if (wait.reason === 'timer' && 'until' in payload && sameTimer(wait, payload)) {
    return ignore(
      `it is already waiting until ${wait.until === undefined ? 'its time' : whenWords(wait.until)}: nothing changed, end the turn`,
    )
  }
  return null
}

/** A shipped Issue deferred by the steward waits like any dependency, and goes back to its watch. */
const deferWatching = (ctx: Ctx<'deferred'>): Cell => {
  if (ctx.event.actor !== 'steward') return refuse(watchHint(ctx.issue))
  const deferred = stewardDefer(ctx)
  if (!('to' in deferred) || deferred.to !== 'waiting' || deferred.wait?.reason !== 'dependency') return deferred
  return { ...deferred, wait: { ...deferred.wait, watching: true } }
}

/** Whether a chat's agent set this pause on its own: it may end that one, and no other without a later message of the owner. */
const ownPause = (wait: Wait & { reason: 'paused' }, actor: Actor): boolean =>
  wait.by === actor && !ORDERED_PAUSE.test(wait.detail)

/** A pause as a wait: until the owner's word, or the time given, which must still be ahead. */
function pausedWait(ctx: Ctx<'paused'>): WaitSpec | string {
  const { actor } = ctx.event
  const { reason, until, stops } = ctx.event.payload
  if (until !== undefined && Date.parse(until) <= ctx.now.getTime()) {
    return `paused needs a time ahead of now: \`factory issue pause ${ctx.issue.id} --reason "..." --until <a time in the future>\``
  }
  return {
    reason: 'paused',
    detail: reason,
    ...(until === undefined ? {} : { until }),
    ...(isThreadActor(actor) ? { by: actor } : {}),
    ...(stops ? { stops } : {}),
  }
}

/**
 * A working lead hears the pause now, once: the wait begins told, so the resume does not repeat it. A pause that stops
 * the lead types nothing, which would start the turn again; the resume tells it.
 */
const pauseWorking = (ctx: Ctx<'paused'>): Cell => {
  const spec = pausedWait(ctx)
  if (typeof spec === 'string') return refuse(spec)
  const { issue } = ctx
  if (spec.reason === 'paused' && spec.stops) return { to: 'waiting', wait: spec, effects: [] }
  return {
    to: 'waiting',
    wait: spec,
    heard: true,
    effects: [noteLead(issue.id, issue.attempt, next(issue), next(issue))],
  }
}

const pauseReplaces = (reason: Wait['reason']): boolean =>
  (WAITS[reason].stall && reason !== 'lead_gone') || reason === 'timer' || reason === 'paused'

/** Whether a pause of his would stop something: a lead is in a turn, or waits on what a pause may stand in for. */
export const takesStop = (state: string, reason: Wait['reason'] | null): boolean =>
  state === 'working' || (state === 'waiting' && reason !== null && reason !== 'paused' && pauseReplaces(reason))

/**
 * A pause replaces a stall or a timer (the lead has no turn to interrupt and hears it with the resume) and updates a pause
 * in place; every other wait keeps its own exit, since a pause would lose an edge or an answer.
 */
const pauseWaiting = (ctx: Ctx<'paused'>): Cell => {
  const { issue } = ctx
  const { wait } = issue
  if (!wait) return refuse(`waiting without a wait: ${show(issue)}`) // unreachable: replay keeps the two together
  // A lost lead's wait ends in a new attempt, which a resume to `working` would skip: it keeps its own exit.
  if (!pauseReplaces(wait.reason)) {
    const how =
      WAITS[wait.reason].exit === 'person'
        ? `answer it with ${answerOf(wait)}`
        : `${show(issue)} says what it waits for`
    return refuse(
      `it already waits (${wait.reason}: ${WAITS[wait.reason].ends}), and a pause would lose that exit: ${how}`,
    )
  }
  const { actor } = ctx.event
  if (wait.reason === 'paused' && isThreadActor(actor) && !ownPause(wait, actor)) {
    return refuse(
      `it is paused already, and not by you on your own: only the owner's word ends or replaces that pause (${show(issue)})`,
    )
  }
  const spec = pausedWait(ctx)
  if (typeof spec === 'string') return refuse(spec)
  // a later pause of a stopped lead keeps it stopped: nothing is typed into it until the pause ends
  if (wait.reason === 'paused' && wait.stops && spec.reason === 'paused') spec.stops = true
  return wait.reason === 'paused'
    ? { to: 'waiting', update: spec, effects: [] }
    : { to: 'waiting', wait: spec, effects: [] }
}

const pauseNotStarted = refused(
  ({ issue }) =>
    `no lead has started it: it is not paused, it is not started; ${show(issue)} says where it stands, and \`factory issue cancel ${issue.id} --reason "..."\` ends it`,
)
const pauseWatching = refused(
  ({ issue }) =>
    `it shipped: the watch is on and ends by itself, so it is not paused; ${show(issue)} says where it stands`,
)

/** A lead reports its own block; a wall and an unreported stop are the factory's to see. */
const stall = (ctx: Ctx<'stalled'>): Cell => {
  const { cause, attempt, detail } = ctx.event.payload
  const reporter = cause === 'blocked' ? 'lead' : 'factory'
  if (ctx.event.actor !== reporter) {
    const next =
      reporter === 'lead'
        ? `the lead reports it with \`factory issue block ${ctx.issue.id} --attempt ${ctx.issue.attempt} --reason "..."\``
        : `${show(ctx.issue)} shows what holds it`
    return refuse(`a ${cause} stall is the ${reporter}'s to report: ${next}`)
  }
  if (attempt !== ctx.issue.attempt) {
    const why = `${cause} was filed for attempt ${attempt}; the Issue is on attempt ${ctx.issue.attempt}: read what is current with ${show(ctx.issue)}`
    return reporter === 'lead' ? refuse(why) : ignore(why)
  }
  return { to: 'waiting', wait: { reason: cause, detail }, effects: [] }
}

const ship = byLead((ctx: Ctx<'shipped'>): Cell => {
  const { release } = ctx.event.payload
  if (release) return { to: 'waiting', wait: { reason: 'release', ...release }, effects: [] }
  return { to: 'watching', effects: [startWatch(ctx.issue.id, ctx.issue.attempt, ctx.issue.watch + 1)] }
})
/** A lead that fixed its change before the release left ships again: the later commit is the one that is waited for. */
const shipWhileWaiting = (ctx: Ctx<'shipped'>): Cell =>
  ctx.issue.wait?.reason === 'release' ? ship(ctx) : fromOwnWait(ship)(ctx)

/** The watch of the ship begins; its lead hears only what came while the Issue waited, never the release itself. */
const released = (ctx: Ctx<'released'>): Cell => {
  const { issue, event } = ctx
  if (issue.wait?.reason !== 'release') return ignore('it waits for no release')
  if (event.payload.watch !== issue.watch) {
    return ignore(`for watch ${event.payload.watch}; the current watch is ${issue.watch}`)
  }
  const told = issue.version > issue.wait.since && !leadLeft(issue)
  return {
    to: 'watching',
    effects: [
      ...(told ? [noteLead(issue.id, issue.attempt, issue.wait.told + 1, next(issue))] : []),
      startWatch(issue.id, issue.attempt, issue.watch),
    ],
  }
}

/** The lead ends its work without a watch: done (nothing to deploy) or dropped. */
const closeByLead = (ctx: Ctx<'closed'>): Cell => {
  const { outcome, attempt } = ctx.event.payload
  if (outcome === 'healed') {
    return refuse(
      `a lead works it: healed is for an Issue no lead has started; the lead closes with \`factory issue close ${ctx.issue.id} --attempt ${ctx.issue.attempt} --outcome done --reason "..."\``,
    )
  }
  if (ctx.event.actor !== 'lead') {
    return refuse(
      `${outcome} is the lead's to report: the owner ends an Issue with \`factory issue cancel ${ctx.issue.id} --reason "..."\``,
    )
  }
  if (attempt !== ctx.issue.attempt) {
    return refuse(
      `closed was filed for attempt ${attempt}; the Issue is on attempt ${ctx.issue.attempt}: read what is current with ${show(ctx.issue)}`,
    )
  }
  return { to: 'closed', outcome, effects: closing(ctx.issue) }
}

/** The steward ends a stall it cannot get the work out of: `dropped`, for the attempt that stalled. */
const stewardDrop = byLead((ctx: Ctx<'closed'>): Cell => {
  if (ctx.event.payload.outcome !== 'dropped') {
    return refuse(`the steward closes a stall as dropped only: ${show(ctx.issue)} says where it stands`)
  }
  return { to: 'closed', outcome: 'dropped', effects: closing(ctx.issue) }
})

/**
 * Before a lead starts, only the factory closes it, and only as healed. An Issue queued again after an attempt (a landing
 * handed over, a lead moved up or lost, a reopening) may leave a finished branch behind, so its recovery heals nothing.
 */
const heal = (ctx: Ctx<'closed'>): Cell => {
  // The plan steward drops an Issue no lead has started when it is a duplicate of another open one (`join`).
  if (ctx.event.actor === 'plan-steward') {
    return ctx.event.payload.outcome === 'dropped'
      ? { to: 'closed', outcome: 'dropped', effects: closing(ctx.issue) }
      : refuse(
          `the plan steward closes an Issue no lead has started as dropped only: ${show(ctx.issue)} says where it stands`,
        )
  }
  if (ctx.event.payload.outcome !== 'healed') {
    return refuse(
      `no lead works it yet: only healed closes it; the owner stops it with \`factory issue cancel ${ctx.issue.id} --reason "..."\``,
    )
  }
  if (ctx.event.actor !== 'factory') {
    return refuse(`healed is the factory's to report: ${show(ctx.issue)} says where it stands`)
  }
  if (ctx.issue.attempt > 0) {
    return refuse(
      `a lead has worked on it (attempt ${ctx.issue.attempt}): healed is for an Issue no lead has started; the next lead closes it, and ${show(ctx.issue)} says where it stands`,
    )
  }
  return { to: 'closed', outcome: 'healed', effects: closing(ctx.issue) }
}

const cancel = (ctx: Ctx<'cancelled'>): Cell => ({ to: 'closed', outcome: 'cancelled', effects: closing(ctx.issue) })

/** Ends a person's wait when it answers the checkpoint this wait holds. */
function endsCheckpoint(ctx: { issue: Issue }, reason: WaitReason, id: string): Cell {
  const { wait } = ctx.issue
  if (wait?.reason !== reason || !('holds' in wait)) return ignore(`it waits for ${wait?.reason}, not a ${reason}`)
  if (wait.holds.id !== id) return ignore(`it waits for ${reason} ${wait.holds.id}, not ${id}`)
  return resume(ctx.issue)
}

/**
 * An Errand's wait ends. A turn-away that names a review (`awaits`: the screen found the Errand asks the owner to approve
 * or merge a pull request someone else must review) does not send the lead back to work: the Issue waits on that review,
 * and the lead hears the turn-away and what the reviewer did together when the poll wakes it.
 */
const errandEnded = (ctx: Ctx<'errand_done'>): Cell => {
  const { awaits, errand } = ctx.event.payload
  const ended = endsCheckpoint(ctx, 'errand', errand)
  if (!awaits || !('to' in ended)) return ended
  return {
    to: 'waiting',
    wait: { reason: 'external', holds: { id: awaits.review, summary: `the review of ${awaits.review}` } },
    effects: [],
  }
}

/** A review wait takes the lead's `asked` for a Decision about the artifact. */
const askDuringReview = byLead((ctx: Ctx<'asked'>): Cell => {
  const { wait } = ctx.issue
  if (wait?.reason !== 'review')
    return refuse(`it does not wait for a review: ${show(ctx.issue)} says what it waits for`)
  const { decision } = ctx.event.payload
  const decisions = [...(wait.decisions ?? []).filter((open) => open.id !== decision.id), decision]
  return { to: 'waiting', update: { ...wait, decisions }, effects: [] }
})
const askedWhileWaiting = (ctx: Ctx<'asked'>): Cell =>
  ctx.issue.wait?.reason === 'review' ? askDuringReview(ctx) : fromTimer(ask)(ctx)

/** A wait takes an Errand from a timer; from an Errand only as the lead's move off the one it names (`errand raise --join`). */
const errandWhileWaiting = (ctx: Ctx<'errand_raised'>): Cell => {
  const { wait } = ctx.issue
  const { from } = ctx.event.payload
  return wait?.reason === 'errand' && wait.holds.id === from ? raiseErrand(ctx) : fromTimer(raiseErrand)(ctx)
}

/** An answer ends a Decision wait, or settles one of the Decisions a review wait holds: the wait ends with the last item. */
const answerWhileWaiting = (ctx: Ctx<'answered'>): Cell => {
  const { wait } = ctx.issue
  const id = ctx.event.payload.decision
  if (wait?.reason !== 'review' || !wait.decisions?.some((open) => open.id === id)) {
    return endsCheckpoint(ctx, 'decision', id)
  }
  const decisions = wait.decisions.filter((open) => open.id !== id)
  if (wait.verdictGiven && decisions.length === 0) return resume(ctx.issue)
  return { to: 'waiting', update: { ...wait, decisions }, effects: [] }
}

/** A verdict ends a review wait, unless Decisions raised about the artifact are still open: then it waits for them. */
const verdictWhileWaiting = (ctx: Ctx<'verdict_given'>): Cell => {
  const { wait } = ctx.issue
  const artifact = ctx.event.payload.artifact
  if (wait?.reason !== 'review' || wait.holds.id !== artifact || !outstandingDecisions(wait)) {
    return endsCheckpoint(ctx, 'review', artifact)
  }
  if (wait.verdictGiven) return ignore(`the verdict on ${artifact} is given; its Decisions are still open`)
  return { to: 'waiting', update: { ...wait, verdictGiven: true }, effects: [] }
}

/** The verb that answers a person's wait: what ends it instead of a wake. */
const ANSWER_VERBS: Partial<Record<WaitReason, string>> = {
  decision: 'factory decision answer',
  errand: 'factory errand done',
  review: 'factory artifact verdict',
}
const answerOf = (wait: Wait): string =>
  wait.reason === 'paused'
    ? '`factory issue note <id> "..." --wake`'
    : `\`${ANSWER_VERBS[wait.reason] ?? 'factory issue show'} ${'holds' in wait ? wait.holds.id : '<id>'}\``

/** A pause ends with the owner's word (or the orchestrator's), or when the factory's clock reaches the time he gave. */
function endsPause(ctx: Ctx<'woken'>, wait: Wait & { reason: 'paused' }): Cell {
  const { actor, payload } = ctx.event
  if (actor === 'owner' || actor === 'orchestrator' || actor === 'owner:hermes') return resume(ctx.issue)
  // a chat's agent: its own pause, or any on a later message of the owner (the server checked the message)
  if (isThreadActor(actor) && (ownPause(wait, actor) || payload.message !== undefined)) return resume(ctx.issue)
  if (actor === 'factory' && wait.until !== undefined && Date.parse(wait.until) <= ctx.now.getTime()) {
    return resume(ctx.issue)
  }
  const until = wait.until === undefined ? '' : ` or at ${whenWords(wait.until)}`
  return refuse(
    wait.by
      ? `the agent of a chat paused it: only ${endedBy(wait)}${until} ends it, not a wake from the ${actor}`
      : `the owner paused it: only his word${until} ends it, not a wake from the ${actor}; ${answerOf(wait)} is his`,
  )
}

const wake = (ctx: Ctx<'woken'>): Cell => {
  const { issue } = ctx
  const { wait } = issue
  if (!wait) return refuse(`waiting without a wait: ${show(issue)}`) // unreachable: replay keeps the two together
  if (ctx.event.payload.since !== wait.since) {
    return ignore(`wakes the wait that began at version ${ctx.event.payload.since}; this one began at ${wait.since}`)
  }
  if (wait.reason === 'paused') return endsPause(ctx, wait)
  if (WAITS[wait.reason].exit === 'person') {
    return refuse(`a ${wait.reason} wait ends with its answer, not a wake: answer it with ${answerOf(wait)}`)
  }
  if (wait.reason === 'lead_gone') return { to: 'queued', effects: [finalize(issue.id, issue.attempt)] }
  if (wait.reason === 'dependency' && wait.watching) {
    // The lead hears the note first; the new watch is the next one, and the old one ends with the wake.
    return {
      to: 'watching',
      effects: [
        noteLead(issue.id, issue.attempt, wait.told + 1, next(issue)),
        startWatch(issue.id, issue.attempt, issue.watch + 1),
      ],
    }
  }
  return resume(issue)
}

const watchPassed = (ctx: Ctx<'watch_passed'>): Cell =>
  ctx.event.payload.watch === ctx.issue.watch
    ? { to: 'closed', outcome: 'done', effects: closing(ctx.issue) }
    : ignore(`for watch ${ctx.event.payload.watch}; the current watch is ${ctx.issue.watch}`)

const regress = (ctx: Ctx<'regressed'>): Cell => {
  const { issue } = ctx
  const { watch, detail } = ctx.event.payload
  if (watch !== null && watch !== issue.watch) return ignore(`for watch ${watch}; the current watch is ${issue.watch}`)
  if (issue.regressions < MAX_REGRESSIONS) return resume(issue)
  const why = `regressed ${issue.regressions + 1} times: ${detail}`
  return { to: 'waiting', wait: { reason: 'regressed', detail: why }, effects: [] }
}

/**
 * A light lead moved up (`domains/leads/light.ts` says when): its attempt ends and the Issue queues again, so the next
 * admission starts a lead on the lead row. Only for the attempt there is; a person's wait keeps its checkpoint.
 */
const moveUp = (ctx: Ctx<'moved_up'>): Cell => {
  const { issue } = ctx
  if (ctx.event.payload.attempt !== issue.attempt) {
    return ignore(`moved_up is for attempt ${ctx.event.payload.attempt}; the Issue is on attempt ${issue.attempt}`)
  }
  if (!movable(issue)) {
    return refuse(
      `only a lead the light rule seated, or a seat filed with moveUp, is moved up: ${show(issue)} names its seat`,
    )
  }
  if (issue.wait && WAITS[issue.wait.reason].exit === 'person') {
    return refuse(
      `it waits for a ${issue.wait.reason}: that ends with its answer first: answer it with ${answerOf(issue.wait)}`,
    )
  }
  // The lead row's step asks the leaving lead for its handover (`ask`): the note first, and the finalize waits for the answer.
  if (ctx.event.payload.ask) {
    const asked = next(issue)
    return {
      to: 'queued',
      effects: [noteLead(issue.id, issue.attempt, asked, asked), finalize(issue.id, issue.attempt, asked)],
    }
  }
  return { to: 'queued', effects: [finalize(issue.id, issue.attempt)] }
}

/**
 * The landing is handed to a light session, or handed back (`app/landing-handover.ts` says who qualifies): the attempt
 * ends and the Issue queues again, in the same worktree. Once each way: a second handover is refused.
 */
const handOver = (ctx: Ctx<'handed_over'>): Cell => {
  const { issue, event } = ctx
  const { attempt, back, ask } = event.payload
  if (attempt !== issue.attempt) {
    return ignore(`handed_over is for attempt ${attempt}; the Issue is on attempt ${issue.attempt}`)
  }
  if (issue.wait && WAITS[issue.wait.reason].exit === 'person') {
    return refuse(
      `it waits for a ${issue.wait.reason}: that ends with its answer first: answer it with ${answerOf(issue.wait)}`,
    )
  }
  const taken = back
    ? issue.landing === undefined || issue.landing.back === true
    : issue.landing !== undefined || issue.ranOn === undefined
  if (taken) {
    return refuse(
      back
        ? `no landing was handed to this lead, so there is none to hand back: report a stall with \`factory issue block ${issue.id} --attempt ${issue.attempt} --reason "..."\``
        : `its landing was handed over once already, or its lead's seat is unknown: ${show(issue)} says where it stands`,
    )
  }
  if (!ask) return { to: 'queued', effects: [finalize(issue.id, issue.attempt, undefined, true)] }
  const asked = next(issue)
  return {
    to: 'queued',
    effects: [noteLead(issue.id, issue.attempt, asked, asked), finalize(issue.id, issue.attempt, asked, true)],
  }
}

/** The stalls a move ends: a wait that holds a question or a time keeps it, and a lead gone already has its restart. */
const MOVABLE_STALLS: ReadonlySet<WaitReason> = new Set(['wall', 'unreported', 'blocked'])

/**
 * The attempt ends so the work can go on elsewhere (`to_mini`, a drain, a lost host, a walled account): the Issue queues
 * again without a restart counted, and a handed-over landing keeps its worktree.
 */
const moveHost = (ctx: Ctx<'moved_host'>): Cell => {
  const { issue, event } = ctx
  const { attempt } = event.payload
  if (attempt !== issue.attempt) {
    return ignore(`moved_host is for attempt ${attempt}; the Issue is on attempt ${issue.attempt}`)
  }
  if (leadLeft(issue)) return ignore('its attempt ended already')
  // A drain ends the attempt and keeps the question: what ends the wait queues the Issue (`resume`). A watch is over its
  // attempt already, and a lost lead has its own exit.
  const { wait } = issue
  if (
    event.payload.why === 'drain' &&
    wait &&
    !MOVABLE_STALLS.has(wait.reason) &&
    wait.reason !== 'lead_gone' &&
    !(wait.reason === 'dependency' && wait.watching)
  ) {
    return { to: 'waiting', effects: [finalize(issue.id, issue.attempt, undefined, issue.landing !== undefined)] }
  }
  if (issue.wait && !MOVABLE_STALLS.has(issue.wait.reason)) {
    const why = `it waits (${issue.wait.reason}: ${WAITS[issue.wait.reason].ends}), which a move would lose: ${show(issue)} says where it stands`
    return event.actor === 'lead' ? refuse(why) : ignore(why)
  }
  return { to: 'queued', effects: [finalize(issue.id, issue.attempt, undefined, issue.landing !== undefined)] }
}

const watchedMove = (ctx: Ctx<'moved_host'>): Cell =>
  ctx.event.actor === 'lead' ? refuse(watchHint(ctx.issue)) : ignore('watching: the attempt shipped')

const reopen = (ctx: Ctx<'reopened'>): Cell => {
  const closedAt = ctx.issue.closedAt
  if (closedAt && ctx.now.getTime() - closedAt.getTime() > REOPEN_WINDOW_MS) {
    return refuse('closed more than 30 days ago: file a new Issue with `factory issue new`')
  }
  return { to: 'queued', effects: [] }
}

/**
 * `docs/architecture.md` §The Issue state machine: every state, every event. The state table in `docs/language.md` is
 * generated from this table (`apps/server/scripts/language-reference.ts`).
 */
export const TABLE: Table = {
  settling: {
    filed: said('it is filed already'),
    settled: () => ({ to: 'queued', effects: [] }),
    admitted: refused(({ issue }) => `triage is not done: it is not queued; ${show(issue)} says where it stands`),
    lead_started: factoryNews('settling'),
    lead_gone: factoryNews('settling'),
    seated: () => ({ to: 'settling', effects: [] }),
    named: () => ({ to: 'settling', effects: [] }),
    noted: () => ({ to: 'settling', effects: [] }),
    amended: amendKept('settling'),
    ask_refused: () => ({ to: 'settling', effects: [] }),
    asked: noLeadYet,
    answered: said('nothing waits for an answer'),
    submitted: noLeadYet,
    verdict_given: said('nothing waits for a verdict'),
    errand_raised: noLeadYet,
    errand_done: said('nothing waits for an errand'),
    errand_turned_back: said('nothing waits for an errand'),
    paused: pauseNotStarted,
    deferred: noLeadYet,
    stalled: said('settling: no lead is working'),
    moved_up: noLeadYet,
    moved_host: noLeadYet,
    handed_over: noLeadYet,
    woken: said('it is not waiting'),
    shipped: noLeadYet,
    released: said('it waits for no release'),
    watch_passed: said('it is not watching'),
    regressed: said('it is not watching'),
    reopened: notClosed,
    cancelled: cancel,
    closed: heal,
  },
  queued: {
    filed: said('it is filed already'),
    settled: said('it is settled already'),
    admitted: admit,
    lead_started: factoryNews('queued'),
    lead_gone: factoryNews('queued'),
    seated: reseat,
    named: () => ({ to: 'queued', effects: [] }),
    noted: () => ({ to: 'queued', effects: [] }),
    amended: amendKept('queued'),
    ask_refused: () => ({ to: 'queued', effects: [] }),
    asked: noLeadYet,
    answered: said('nothing waits for an answer'),
    submitted: noLeadYet,
    verdict_given: said('nothing waits for a verdict'),
    errand_raised: noLeadYet,
    errand_done: said('nothing waits for an errand'),
    errand_turned_back: said('nothing waits for an errand'),
    paused: pauseNotStarted,
    deferred: noLeadYet,
    stalled: said('queued: no lead is working'),
    moved_up: noLeadYet,
    moved_host: noLeadYet,
    handed_over: noLeadYet,
    woken: said('it is not waiting'),
    shipped: noLeadYet,
    released: said('it waits for no release'),
    watch_passed: said('it is not watching'),
    regressed: said('it is not watching'),
    reopened: notClosed,
    cancelled: cancel,
    closed: heal,
  },
  working: {
    filed: said('it is filed already'),
    settled: said('it is settled already'),
    admitted: said('it is admitted already'),
    lead_started: leadStarted,
    lead_gone: leadGone,
    seated: seatTaken,
    named: () => ({ to: 'working', effects: [] }),
    noted: noteWorking,
    amended: amendHeard('working'),
    ask_refused: () => ({ to: 'working', effects: [] }),
    asked: ask,
    answered: said('nothing waits for an answer'),
    submitted: submit,
    verdict_given: said('nothing waits for a verdict'),
    errand_raised: orSteward<Ctx<'errand_raised'>>('raises an Errand for', raiseErrand)(raiseErrand),
    errand_done: said('nothing waits for an errand'),
    errand_turned_back: said('nothing waits for an errand'),
    paused: pauseWorking,
    deferred: deferredBy(defer),
    stalled: stall,
    moved_up: moveUp,
    moved_host: moveHost,
    handed_over: handOver,
    woken: said('it is not waiting'),
    shipped: ship,
    released: said('it waits for no release'),
    watch_passed: said('it is not watching'),
    regressed: said('it is working already: the lead hears it as a note'),
    reopened: notClosed,
    cancelled: cancel,
    closed: closeByLead,
  },
  waiting: {
    filed: said('it is filed already'),
    settled: said('it is settled already'),
    admitted: said('it is admitted already'),
    lead_started: lateLeadStart,
    lead_gone: said('waiting: the wait ends first, and its note finds the lead gone'),
    seated: seatTaken,
    named: () => ({ to: 'waiting', effects: [] }),
    noted: noteOnWait,
    amended: amendKept('waiting'),
    ask_refused: noteWaiting,
    asked: askedWhileWaiting,
    answered: answerWhileWaiting,
    submitted: fromTimer(submit),
    verdict_given: verdictWhileWaiting,
    errand_raised: orSteward<Ctx<'errand_raised'>>('raises an Errand for', raiseErrand)(errandWhileWaiting),
    errand_done: errandEnded,
    errand_turned_back: (ctx) => endsCheckpoint(ctx, 'errand', ctx.event.payload.errand),
    paused: pauseWaiting,
    deferred: heldOrFromTimer,
    stalled: (ctx) =>
      ctx.event.payload.cause === 'blocked' ? fromTimer(stall)(ctx) : ignore('waiting: no lead turn is running'),
    moved_up: moveUp,
    moved_host: moveHost,
    handed_over: handOver,
    woken: wake,
    shipped: shipWhileWaiting,
    released,
    watch_passed: said('it is not watching'),
    regressed: said('it is not watching'),
    reopened: notClosed,
    cancelled: cancel,
    closed: orSteward<Ctx<'closed'>>('drops', stewardDrop)(fromOwnWait(closeByLead)),
  },
  watching: {
    filed: said('it is filed already'),
    settled: said('it is settled already'),
    admitted: said('it is admitted already'),
    lead_started: said('watching: the attempt shipped'),
    lead_gone: said('watching: a regression finds a gone lead when it needs one'),
    seated: seatTaken,
    named: () => ({ to: 'watching', effects: [] }),
    noted: noteWatching,
    amended: amendHeard('watching'),
    ask_refused: () => ({ to: 'watching', effects: [] }),
    asked: watchIsOn,
    answered: said('nothing waits for an answer'),
    submitted: watchIsOn,
    verdict_given: said('nothing waits for a verdict'),
    errand_raised: watchIsOn,
    errand_done: said('nothing waits for an errand'),
    errand_turned_back: said('nothing waits for an errand'),
    paused: pauseWatching,
    deferred: deferWatching,
    stalled: (ctx) => (ctx.event.actor === 'lead' ? refuse(watchHint(ctx.issue)) : ignore('watching')),
    moved_up: moveUp,
    moved_host: watchedMove,
    handed_over: said('watching: the attempt shipped'),
    woken: said('it is not waiting'),
    shipped: watchIsOn,
    released: said('it waits for no release'),
    watch_passed: watchPassed,
    regressed: regress,
    reopened: notClosed,
    cancelled: cancel,
    closed: watchIsOn,
  },
  closed: {
    filed: said('it is filed already'),
    settled: said('it is closed'),
    admitted: said('it is closed'),
    lead_started: said('it is closed: finalize ends that lead'),
    lead_gone: said('it is closed'),
    seated: isClosed,
    named: isClosed,
    noted: isClosed,
    amended: amendClosed,
    ask_refused: said('it is closed: its asks are history'),
    asked: isClosed,
    answered: said('it is closed: nothing waits for an answer'),
    submitted: isClosed,
    verdict_given: said('it is closed: nothing waits for a verdict'),
    errand_raised: isClosed,
    errand_done: said('it is closed: nothing waits for an errand'),
    errand_turned_back: said('it is closed: nothing waits for an errand'),
    paused: isClosed,
    deferred: isClosed,
    stalled: said('it is closed'),
    moved_up: said('it is closed'),
    moved_host: said('it is closed'),
    handed_over: said('it is closed'),
    woken: said('it is closed'),
    shipped: isClosed,
    released: said('it is closed'),
    watch_passed: said('it is closed'),
    regressed: said('it is closed: a new fault reopens it or files a new Issue'),
    reopened: reopen,
    cancelled: closedAlready,
    closed: closedAlready,
  },
}
