import { groupedPlans, type PlanRoadmapModel, shownPlanGroups } from '@software-factory/contract'
import { isQuiet, redact } from '../../domains/checkpoints/page.ts'
import type { Line } from '../../domains/checkpoints/ports.ts'
import {
  type LetterAsk,
  letterLink,
  type LetterNight,
  letterOf,
  type LetterPlan,
  type QueuePause,
} from '../../domains/team/letter.ts'
import type { Letter, LetterStore, TeamStore } from '../../domains/team/ports.ts'
import { type Clock, localDay } from '../../kernel/clock.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

export interface LetterDeps {
  uow: UnitOfWork<{ letters: LetterStore; team: Pick<TeamStore, 'events'> }>
  clock: Clock
  /** the owner's line */
  notifier: Line
  /** the Console's base address; a tap on the message goes to its Yours page with the day (`letterLink`) */
  link: string
  /** the Pulse's headline line (`read/pulse-headline.ts`) */
  headline(now: Date): Promise<string>
  /** the plans the letter names, those over since `since` among them (`letterPlansOf` over `read plan-roadmap`) */
  plans(now: Date, since: Date): Promise<LetterPlan[]>
  /** the queue switches that are not `run` */
  queuePauses(now: Date): Promise<QueuePause[]>
  /** what the night since the quiet hours did (`readNight`); absent or failing: no line */
  night?(now: Date): Promise<LetterNight>
  /** the unopened Reports that ask for his comments (`read/comment-asks.ts`) */
  commentAsks(): Promise<LetterAsk[]>
  /** the step-host health lines; absent: no step hosts */
  hostLines?(now: Date): Promise<string[]>
  /** whether the owner's away record is active now: the away letter is then the only text (`app/away-letter.ts`) */
  awayActive?(): Promise<boolean>
}

export type LetterPass =
  | { outcome: 'not_due' | 'done' | 'away' }
  | { outcome: 'sent'; day: string }
  | { outcome: 'unsent'; day: string; problem: string }

/** How far back the first letter ever looks for plans that ended. */
const FIRST_LETTER_MS = 24 * 3_600_000

/** The line of a plan, or of a group of plans, that is not over; none where it waits for something other than him. */
function letterLineOf({ name, now, built, total }: LineFacts): LetterPlan[] {
  if (now.state === 'building') return [{ name, state: 'building', built, buildTotal: total }]
  if (now.state === 'proving') return [{ name, state: 'proving', until: now.until ? new Date(now.until) : null }]
  return now.state === 'waiting' && now.holder === 'you' ? [{ name, state: 'waiting_on_you' }] : []
}

type LineFacts = Pick<PlanRoadmapModel['initiatives'][number], 'name' | 'now' | 'built' | 'total'>

/**
 * The roadmap's plans the letter names, in its order: built, proved or waiting on him, then those over since `since`. A
 * group with a line of its own stands for its plans.
 */
export const letterPlansOf = (
  model: Pick<PlanRoadmapModel, 'at' | 'entries' | 'recent' | 'initiatives'>,
  since: Date,
): LetterPlan[] => {
  const grouped = groupedPlans(model)
  const groups = shownPlanGroups(model)
  return [
    ...model.entries.flatMap(({ plan, name, now, phase, built, buildTotal }): LetterPlan[] =>
      // a drain is no plan state, and nothing of a drained plan starts
      phase === 'paused' || grouped.has(plan) ? [] : letterLineOf({ name, now, built, total: buildTotal }),
    ),
    ...groups.flatMap((group) => (group.now.state === 'over' ? [] : letterLineOf(group))),
    ...model.recent.flatMap(({ plan, name, now, at, card }): LetterPlan[] =>
      !grouped.has(plan) && now.state === 'over' && new Date(at) > since
        ? [{ name, state: 'over', verdict: card.verdict }]
        : [],
    ),
    ...groups.flatMap(({ name, overAt, card }): LetterPlan[] =>
      overAt !== null && card && new Date(overAt) > since ? [{ name, state: 'over', verdict: card.verdict }] : [],
    ),
  ]
}

/** Today's stored letter; builds and stores it when there is none, the reads outside any transaction. */
async function todaysLetter(deps: LetterDeps, now: Date): Promise<Result<Letter, PortError>> {
  const day = localDay(now)
  const found = await deps.uow.run(async ({ letters, team }) => {
    const stored = await letters.of(day)
    return ok(stored ? { stored } : { stored, events: await team.events(), before: await letters.newest() })
  })
  if (!found.ok) return found
  const { stored, events, before } = found.value
  if (stored) return ok(stored)
  // a headline that cannot be read costs its line, not the letter
  const headline = await deps.headline(now).catch(() => null)
  // nor can a roadmap that cannot be read: it costs its plan lines
  const since = before?.at ?? new Date(now.getTime() - FIRST_LETTER_MS)
  const plans = await deps.plans(now, since).catch(() => [])
  const queuePauses = await deps.queuePauses(now)
  const night = await deps.night?.(now).catch(() => undefined)
  // names, titles and reasons are somebody's words: redacted as a page's are
  const commentAsks = await deps.commentAsks()
  const hostLines = (await deps.hostLines?.(now).catch(() => [])) ?? []
  const facts = { now, headline, plans, events: events ?? [], queuePauses, commentAsks, hostLines, night }
  const text = letterOf(facts, redact)
  return deps.uow.run(async ({ letters }) => ok(await letters.keep({ day, text, at: now })))
}

/**
 * The daily letter: from 07:00 host time (the end of the quiet hours) until they begin again, today's letter is built once,
 * stored, and sent until the line takes it. At-least-once, as a page is: a crash between the send and its record sends it
 * again. A day the line stayed down all day is not sent later; `factory read letter` has it.
 */
export async function letterPass(deps: LetterDeps): Promise<Result<LetterPass, PortError>> {
  const now = deps.clock.now()
  if (isQuiet(now)) return ok({ outcome: 'not_due' })
  // while he is away one text replaces this one, and the page queue sends it
  if (await deps.awayActive?.()) return ok({ outcome: 'away' })
  const letter = await todaysLetter(deps, now)
  if (!letter.ok) return letter
  const { day, text, sentAt } = letter.value
  if (sentAt) return ok({ outcome: 'done' })
  const sent = await deps.notifier.send({
    title: `Factory ${day}`,
    body: text,
    link: letterLink(deps.link, day),
    kind: 'letter',
    actions: [],
  })
  if (!sent.ok) return ok({ outcome: 'unsent', day, problem: `${sent.error.kind}: ${sent.error.detail}` })
  const recorded = await deps.uow.run(async ({ letters }) => ok(await letters.sent(day, deps.clock.now())))
  if (!recorded.ok) return recorded
  return ok({ outcome: 'sent', day })
}

/** A tick every five minutes whatever the tick is: the letter goes out within five minutes of 07:00. */
export const LETTER_LOOP = declareLoop({ name: 'letter', fixedMs: 5 * 60_000 })

const SUMMARIES = {
  not_due: 'not due: from 07:00 host time',
  done: "today's letter is sent",
  away: 'he is away: the away letter replaces it',
} as const

export const letterLoop = (wiring: LoopWiring, deps: LetterDeps): LoopSpec =>
  passLoop(wiring, {
    loop: LETTER_LOOP,
    // the pass goes on without the plans' lines, so the log is where a failed read shows
    pass: () =>
      letterPass({
        ...deps,
        plans: (now, since) =>
          deps.plans(now, since).then(
            (plans) => {
              // forgets the last failure, so the same one is said again
              wiring.said('letter plans', [])
              return plans
            },
            (cause: unknown) => {
              wiring.said('letter plans', [
                `the letter has no plan lines, the roadmap could not be read: ${String(cause)}`,
              ])
              return []
            },
          ),
      }),
    active: (pass) => pass.outcome === 'sent',
    problems: (pass) => (pass.outcome === 'unsent' ? [`the letter of ${pass.day} is not sent: ${pass.problem}`] : []),
    summary: (pass) => {
      if (pass.outcome === 'sent') return `the letter of ${pass.day} sent`
      if (pass.outcome === 'unsent') return `the letter of ${pass.day} is not sent`
      return SUMMARIES[pass.outcome]
    },
  })
