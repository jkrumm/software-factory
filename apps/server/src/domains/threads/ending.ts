import type { PlanLook } from './news.ts'

/**
 * When a chat ends by itself and what it is closed with. Pure, over what the record holds and where its plans stand. The
 * pass (`app/thread-ending.ts`) asks the agent first and writes the lines itself after an hour without an answer.
 */

/** A chat with no plan ends after this many quiet days. */
export const QUIET_DAYS = 2
/** How long the agent has to answer the ask before code writes the three lines. */
export const ANSWER_MS = 60 * 60_000
/** A plan the roadmap does not carry holds its chat this long: its sync or first read may only be late. */
const UNKNOWN_PLAN_MS = 24 * 60 * 60_000
const DAY_MS = 86_400_000

/** The start of the ids of an ending's messages: the server's own. */
export const END_IDS = 'end:'
export const askId = (thread: number, since: Date): string => `${END_IDS}${thread}:${since.toISOString()}`
export const linesId = (thread: number, at: Date): string => `${END_IDS}${thread}:lines:${at.toISOString()}`
export const ASK_TEXT = [
  'Nothing is open here. Close it.',
  'Answer with: factory thread end --out "<what came out>" --waits "<what waits, or nothing>" --yours "<what is his, or nothing>"',
].join('\n')

/** A plan the chat holds now, with what the pass last saw of it. */
export interface EndingPlan {
  ref: string
  since: Date
  /** 'over' once its news is stored */
  seen: string | null
}

export interface EndingFacts {
  pinned: boolean
  /** messages to the agent without an answer, the ask to close bar */
  open: number
  /** the newest question with no message of the owner after it */
  question: string | null
  background: boolean
  rhythm: boolean
  /** Issues it filed that are not closed */
  issues: readonly string[]
  plans: readonly EndingPlan[]
  /** the newest message but an ask to close and its answer, else when the chat was opened again */
  since: Date
  /** the newest answer the agent gave, but to an ask to close */
  answer: string | null
}

const standing = (looks: ReadonlyMap<string, PlanLook>, plan: EndingPlan, now: Date): boolean => {
  const look = looks.get(plan.ref)
  if (!look) return now.getTime() - plan.since.getTime() < UNKNOWN_PLAN_MS
  // over, its news not stored yet: the next look tells it, and the agent hears of it before the chat ends
  return look.holds || (look.state === 'over' && plan.seen !== 'over')
}

/** Every thing that keeps the chat open, in words; empty: it may end. */
export function holdsOf(facts: EndingFacts, looks: ReadonlyMap<string, PlanLook>, now: Date): string[] {
  const holds: string[] = []
  if (facts.open > 0) holds.push(`${facts.open} message(s) without an answer`)
  if (facts.question !== null) holds.push('a question to him')
  if (facts.background) holds.push('background work')
  if (facts.rhythm) holds.push('a rhythm')
  if (facts.issues.length > 0) holds.push(`Issues it filed still open: ${facts.issues.join(', ')}`)
  for (const plan of facts.plans) if (standing(looks, plan, now)) holds.push(`plan ${plan.ref} is not over`)
  return holds
}

/** Whether the pass may close it by itself now: pinned never; without a plan only after two quiet days. */
export function mayEnd(facts: EndingFacts, looks: ReadonlyMap<string, PlanLook>, now: Date): boolean {
  if (facts.pinned || holdsOf(facts, looks, now).length > 0) return false
  return facts.plans.length > 0 || now.getTime() - facts.since.getTime() >= QUIET_DAYS * DAY_MS
}

export interface Lines {
  out: string
  waits: string
  yours: string
}

const oneLine = (text: string): string => text.replaceAll(/\s+/g, ' ').trim()
const cut = (text: string): string => {
  const chars = Array.from(oneLine(text))
  return chars.length > 200 ? `${chars.slice(0, 199).join('').toWellFormed()}…` : chars.join('')
}

export const linesText = ({ out, waits, yours }: Lines): string =>
  [`Out: ${oneLine(out)}`, `Waits: ${oneLine(waits)}`, `Yours: ${oneLine(yours)}`].join('\n')

/** The three lines as code writes them: from the plans, their dates and what is open. */
export function codeLines(facts: EndingFacts, looks: ReadonlyMap<string, PlanLook>): Lines {
  const name = (plan: EndingPlan): string => looks.get(plan.ref)?.name ?? plan.ref
  const over = facts.plans.filter((plan) => looks.get(plan.ref)?.state === 'over')
  const out =
    over.length > 0
      ? `${over.map(name).join(', ')} built`
      : facts.answer !== null
        ? cut(facts.answer)
        : 'nothing was built from it'
  const waits = facts.plans.flatMap((plan) => {
    const look = looks.get(plan.ref)
    if (!look || look.state === 'over') return []
    if (look.until && !look.holds) return [`the reading of ${name(plan)} on ${look.until.toISOString().slice(0, 10)}`]
    return [`plan ${name(plan)} goes on`]
  })
  if (facts.issues.length > 0) waits.push(`Issues ${facts.issues.join(', ')} go on`)
  if (facts.background) waits.push('background work was stopped')
  if (facts.rhythm) waits.push('its rhythm ends here')
  if (facts.open > 0) waits.push(`${facts.open} message(s) were not answered`)
  return {
    out,
    waits: waits.length > 0 ? waits.join('; ') : 'nothing',
    yours: facts.question === null ? 'nothing' : cut(facts.question),
  }
}
