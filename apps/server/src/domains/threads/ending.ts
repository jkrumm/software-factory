import { dayWords } from '@software-factory/contract'
import { END_IDS } from '../../kernel/end-ids.ts'
import type { PlanLook } from './news.ts'

/**
 * When a chat ends by itself and what it is closed with. Pure, over what the record holds and where its plans stand. The
 * pass (`app/thread-ending.ts`) asks the agent first and writes the lines itself after an hour without an answer.
 */

/** A chat with no plan ends after this many quiet days. */
const QUIET_DAYS = 2
/** How long the agent has to answer the ask before code writes the three lines. */
export const ANSWER_MS = 60 * 60_000
/** A plan the roadmap does not carry holds its chat this long: its sync or first read may only be late. */
const UNKNOWN_PLAN_MS = 24 * 60 * 60_000
const DAY_MS = 86_400_000

export const askId = (thread: number, since: Date): string => `${END_IDS}${thread}:${since.toISOString()}`
export const linesId = (thread: number, at: Date): string => `${END_IDS}${thread}:lines:${at.toISOString()}`
export const ASK_TEXT = [
  'Nothing is open here. Close it.',
  'Answer with: factory thread end --out "<what came out, or nothing>" --waits "<what waits, or nothing>" --yours "<what is his, or nothing>"',
  'Out is only a result: an Issue, a plan or a document, by its title. Never say your last answer again.',
].join('\n')

/** What the chat brought out: an Issue it filed that closed with a result, or a document it wrote. */
export interface EndingResult {
  kind: 'issue' | 'document'
  id: string
  title: string
}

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
  /** the titles of those, by id */
  titles: Readonly<Record<string, string>>
  results: readonly EndingResult[]
  plans: readonly EndingPlan[]
  /** the newest message but an ask to close and its answer, else when the chat was opened again */
  since: Date
  /** the newest answer the agent gave, but to an ask to close */
  answer: string | null
  /** it was opened again after its newest message: an end taken back, which is not asked for again at once */
  takenBack: boolean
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
  return (facts.plans.length > 0 && !facts.takenBack) || now.getTime() - facts.since.getTime() >= QUIET_DAYS * DAY_MS
}

export interface Lines {
  out: string
  waits: string
  yours: string
}

const oneLine = (text: string): string => text.replaceAll(/\s+/g, ' ').trim()
const cut = (text: string, max = 200): string => {
  const chars = Array.from(oneLine(text))
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join('')
        .toWellFormed()}…`
    : chars.join('')
}

const isNothing = (text: string): boolean => /^(?:nothing|none|-)?\.?$/i.test(oneLine(text))

/** The lines with something to say, each on its own; empty: there is no news. */
export const linesText = ({ out, waits, yours }: Lines): string =>
  [
    ['Out', out],
    ['Waits', waits],
    ['Yours', yours],
  ]
    .filter(([, value = '']) => !isNothing(value))
    .map(([name, value = '']) => `${name}: ${oneLine(value)}`)
    .join('\n')

/** A short line may begin like the answer; a longer one that does is the answer again. */
const COPY_CHARS = 40
const words = (text: string): string => oneLine(text.replaceAll(/[*_`#>]/g, '')).toLowerCase()

/**
 * An agent's lines as they are stored. `recorded` is what code would name as results: where the record holds any, it is
 * the `out`, as only that names each as a link. Else the agent's own, unless it is its last answer (or its start) again.
 */
export function agentLines(lines: Lines, recorded: string, answer: string | null): Lines {
  if (recorded !== '') return { ...lines, out: recorded }
  const out = words(lines.out.replace(/…$/, ''))
  const copy = answer !== null && out.length >= COPY_CHARS && words(answer).startsWith(out)
  return copy ? { ...lines, out: 'nothing' } : lines
}

/** How many results a line names before it counts the rest. */
const NAMED = 6

/** A Markdown link the Console draws as one; a title's own brackets would end it early. */
const link = (title: string, to: string): string => `[${cut(title.replaceAll(/[[\]]/g, ''), 80)}](${to})`
const issueLink = (id: string, title: string): string => link(title, `/issues/${id.replace('issue_', '')}`)
/** A plan's own page in the Console; a ref is `<project>/<folder>`. */
const planLink = (ref: string, name: string): string => link(name, `/products/${ref.replace('/', '/plans/')}`)

/** The three lines as code writes them: from the plans, the results and what is open. Never an answer's words. */
export function codeLines(facts: EndingFacts, looks: ReadonlyMap<string, PlanLook>): Lines {
  const name = (plan: EndingPlan): string => planLink(plan.ref, looks.get(plan.ref)?.name ?? plan.ref)
  const results = [
    ...facts.plans.filter((plan) => looks.get(plan.ref)?.state === 'over').map((plan) => `${name(plan)} built`),
    ...facts.results.map((one) =>
      one.kind === 'issue' ? issueLink(one.id, one.title) : link(one.title, `/artifacts/${one.id}`),
    ),
  ]
  const more = results.length - NAMED
  const out = [...results.slice(0, NAMED), ...(more > 0 ? [`${more} more`] : [])].join(', ')
  const waits = facts.plans.flatMap((plan) => {
    const look = looks.get(plan.ref)
    if (!look || look.state === 'over') return []
    if (look.until && !look.holds) return [`the reading of ${name(plan)} on ${dayWords(look.until)}`]
    return [`the plan ${name(plan)} goes on`]
  })
  for (const id of facts.issues) waits.push(`${issueLink(id, facts.titles[id] ?? id)} goes on`)
  if (facts.background) waits.push('background work was stopped')
  if (facts.rhythm) waits.push('its rhythm ends here')
  if (facts.open > 0) waits.push(`${facts.open} message(s) were not answered`)
  return { out, waits: waits.join('; '), yours: facts.question === null ? '' : cut(facts.question) }
}
