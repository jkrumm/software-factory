import type { SeenBy } from '@software-factory/contract'
import { createHash } from 'node:crypto'
import type { Key } from '../../kernel/keys.ts'

/**
 * The news of what a chat ordered: the Issues it filed on one message of the owner are one set. The set's end is one
 * message; before that, an Issue that ended without its result or waits for him is one each. The id is the message and
 * the set (or the Issue), so it is stored once however often it is read. Pure.
 */

export const ORDER_IDS = 'order:'

/**
 * What ended before this is seen, not told: every set that was over when the news began would else wake its chat at
 * once. Chat 93's set, which ended half an hour later, is told.
 */
export const ORDERS_SINCE = new Date('2026-12-28T13:00:00Z')

export interface Ordered {
  issue: string
  title: string
  /** null while it is open */
  outcome: string | null
  closedAt: Date | null
  /** it is open and waits for him */
  waits: boolean
  /** what it waits for is a question, which is told on its own (`questions.ts`) */
  asked?: boolean
}

/** The Issues of one message, a replaced one by what replaced it. */
export interface Order {
  /** the chat the news goes to: the one that filed, or the one it was joined into */
  thread: number
  message: number
  issues: readonly Ordered[]
}

const hasResult = (one: Ordered): boolean => one.outcome === 'done' || one.outcome === 'healed'
const how = (one: Ordered): string =>
  hasResult(one) ? 'done' : one.outcome === 'cancelled' ? 'taken back' : 'not done'
const named = (one: Ordered): string => `${one.title} (${one.issue})`

/** What a ship of an Issue says: its words, its look address, how it was tried, and the commit its newest live proof saw. */
export interface Shipped {
  result: string | null
  look: string | null
  tried: 'live' | 'tested' | null
  commit: string | null
  /** who sees the change; null: the ship said none */
  seenBy: SeenBy | null
}

const RESULT_CUT = 240
/** How many pages one message asks to be looked at, and what the whole look may take. */
const LOOKS = 5
const LOOK_MINUTES = 6
const LOOK_CALLS = 60
const LOOPBACK = /^(?:https?:\/\/)?(?:localhost(?![\w.-])|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])/i

const flat = (text: string) => text.replace(/\s+/g, ' ').trim()
const cut = (text: string) => (text.length > RESULT_CUT ? `${text.slice(0, RESULT_CUT - 1)}…` : text)

/** Whether a ship's look address is one the owner can open: a look address that is not a loopback one. */
export function hasLookAddress(ship: Shipped): boolean {
  const look = ship.look?.trim() ?? ''
  return look !== '' && !LOOPBACK.test(look)
}

/** One ship as the words of a news line, joined with ` · `. Every run of white space is one space, so no line of it starts another line. Pure. */
export function shipLine(ship: Shipped): string {
  const result = ship.result === null ? '' : flat(ship.result)
  const look = ship.look === null ? '' : flat(ship.look)
  const words = [
    result === '' ? null : cut(result),
    look === '' ? 'no look address' : look,
    ship.commit ? `version ${ship.commit.slice(0, 9)}` : 'version not recorded',
    ship.tried === 'live' ? 'tried live' : ship.tried === 'tested' ? 'tried in tests' : 'not tried',
  ]
  return words.filter((word): word is string => word !== null).join(' · ')
}

/** A step of a plan that is done, with what its ship says. */
export interface Looked {
  issue: string
  title: string
  ship?: Shipped | undefined
}

/**
 * What asks the chat that holds the plan `ref` to look at the pages of `steps` (oldest first): those with an address he can
 * open that he or others see, or whose ship says nobody who does; the newest five. None: an empty text. No line starts
 * with `- done:`, which `told.ts` counts. Pure.
 */
export function lookAsk(steps: readonly Looked[], ref: string): string {
  const pages = steps.flatMap(({ issue, title, ship }) => {
    if (!ship || !hasLookAddress(ship)) return []
    if (ship.seenBy !== null && ship.seenBy !== 'him' && ship.seenBy !== 'others') return []
    const result = cut(flat(ship.result ?? ''))
    return [`- ${flat(title)} (${issue}):${result === '' ? '' : ` ${result};`} wide: ${flat(ship.look ?? '')}`]
  })
  if (pages.length === 0) return ''
  const ask = `Look at these before you answer him: in ${LOOK_MINUTES} minutes and ${LOOK_CALLS} tool calls at most, at phone width open the app's first page and tap your way to each, take one picture there and one of its address at 1800 wide, and check the pictures for what its line names. Open no other page and try an act it names with one click. Every command counts, also one inside a script: tap by the visible words, dump no page after a picture and read each picture once; is one not right, file one repair for all of it with \`factory issue new --plan ${ref}\`.`
  return [ask, ...pages.slice(-LOOKS)].join('\n')
}

/**
 * What is to say about one set now; `since`: an end before it is no news. `ships`: by Issue, what each shipped says; a done
 * line stands behind its ship's words when there is one.
 */
export function orderNews(
  { message, issues }: Order,
  since: Date,
  ships: ReadonlyMap<string, Shipped> = new Map(),
): { id: Key; text: string }[] {
  const fresh = (one: Ordered): boolean => one.closedAt !== null && one.closedAt > since
  const id = (...parts: string[]): Key => `${ORDER_IDS}${message}:${parts.join(':')}` as Key
  if (issues.every((one) => one.closedAt !== null)) {
    if (!issues.some(fresh)) return []
    const set = createHash('sha256')
      .update(
        issues
          .map((one) => one.issue)
          .toSorted()
          .join(),
      )
      .digest('hex')
    const lines = issues.map((one) => {
      const ship = hasResult(one) ? ships.get(one.issue) : undefined
      return `- ${how(one)}: ${named(one)}${ship ? `: ${shipLine(ship)}` : ''}`
    })
    return [
      { id: id('over', set), text: [`Everything you filed on message #${message} has ended:`, ...lines].join('\n') },
    ]
  }
  return issues.flatMap((one) => {
    if (fresh(one) && !hasResult(one))
      return [
        {
          id: id('lost', one.issue),
          text: `Of what you filed on message #${message}, one ended without its result, the rest goes on:\n- ${how(one)}: ${named(one)}`,
        },
      ]
    if (one.closedAt === null && one.waits && !one.asked)
      return [
        {
          id: id('waits', one.issue),
          text: `Of what you filed on message #${message}, one waits for him:\n- ${named(one)}`,
        },
      ]
    return []
  })
}
