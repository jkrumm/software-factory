import { RHYTHM_IDS } from '@software-factory/contract'
import { END_IDS } from '../../kernel/end-ids.ts'
import { PLAN_IDS } from './news.ts'
import { ORDER_IDS } from './orders.ts'
import { QUESTION_IDS } from './questions.ts'
import { OWN_IDS, type ThreadMessage } from './thread.ts'

/**
 * What the owner reads of a message the factory sends a chat's agent: one sentence for what happened. The message itself
 * is what the agent gets, unchanged. Pure, over the id and text its maker wrote. The kinds, by the id they begin with:
 * what the chat ordered ended, one of it was lost, one waits (`orders.ts`); its plan is over or stopped, or a step of it stands still (`news.ts`); its
 * rhythm's look or end (`rhythm.ts`); the ask to close (`ending.ts`); a chat joined into it (`moves.ts`).
 */

const things = (n: number, one: string, more: string): string => (n === 1 ? one : more)

/** The lines of a set's end, `- <how>: <title> (<issue>)`. */
function overWords(text: string): string {
  const lines = text.split('\n').filter((line) => /^- (?:done|taken back|not done): /.test(line))
  const done = lines.filter((line) => line.startsWith('- done: ')).length
  const all = lines.length
  if (all === 1)
    return done === 1 ? 'The thing ordered here is live' : 'The thing ordered here ended without its result'
  if (done === 0) return `None of the ${all} things ordered here is live`
  return `${done} of the ${all} things ordered here ${things(done, 'is', 'are')} live`
}

function orderWords({ id, text }: Pick<ThreadMessage, 'id' | 'text'>): string {
  const [, , kind] = id.split(':')
  if (kind === 'over') return overWords(text)
  if (kind === 'waits') return 'One thing ordered here waits for you'
  return /^- taken back: /m.test(text)
    ? 'One thing ordered here was taken back'
    : 'One thing ordered here ended without its result'
}

/** The count of a built message's head: a done step may be a reading, so it is never called live. */
function builtWords({ text }: Pick<ThreadMessage, 'text'>): string {
  const match = /^Plan (.+) \([^()\s]+\): (\d+) steps? (?:is|are) done/.exec(text)
  if (match === null) return 'Steps of the plan are done'
  const [, name, count] = match
  return count === '1' ? `1 step of the plan ${name} is done` : `${count} steps of the plan ${name} are done`
}

function planWords({ id, text }: Pick<ThreadMessage, 'id' | 'text'>): string {
  if (id.includes(':built:')) return builtWords({ text })
  if (id.includes(':held:')) {
    const held = /^Plan (.+?) \([^()\s]+\/[^()\s]+\): /.exec(text)?.[1]
    return `A step of ${held === undefined ? 'the plan' : `the plan ${held}`} stands still`
  }
  const name = /^Plan (.+) \([^()\s]+\) is (?:over|stopped)/.exec(text)?.[1]
  const plan = name === undefined ? 'The plan' : `The plan ${name}`
  return id.includes(':over:') ? `${plan} is built` : `${plan} has stopped`
}

function joinWords(text: string): string {
  const title = /^Chat \d+ "(.*)" was joined into this one\./.exec(text)?.[1]
  return title === undefined ? 'Another chat was joined into this one' : `The chat “${title}” was joined into this one`
}

/** The sentence of a message of the factory to the agent; undefined for every other message. */
export function toldLine(message: Pick<ThreadMessage, 'author' | 'kind' | 'id' | 'text'>): string | undefined {
  const { author, kind, id, text } = message
  if (author !== 'factory' || kind !== 'message') return undefined
  if (id.startsWith(ORDER_IDS)) return orderWords(message)
  if (id.startsWith(PLAN_IDS)) return planWords(message)
  if (id.startsWith(QUESTION_IDS))
    return id.endsWith(':asked') ? 'An agent here asks you a question' : 'A question of an agent here is settled'
  if (id.startsWith(RHYTHM_IDS))
    return id.includes(':end:') ? 'Its regular look has ended' : 'Time for its regular look'
  if (id.startsWith(END_IDS)) return 'Nothing is open, so it was asked to close the chat'
  if (id.startsWith(`${OWN_IDS}join:`)) return joinWords(text)
  return 'The factory told the agent something'
}
