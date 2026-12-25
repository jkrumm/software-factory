import {
  ERRAND_CARD_CHARS,
  ERRAND_CARD_FIELDS,
  ERRAND_CARD_STEPS,
  type ErrandCard,
  type ErrandCardField,
  type ErrandCardFields,
} from '@software-factory/contract'
import { scrub } from './scrub.ts'

/**
 * The card of an Errand (`ErrandCard`): what the raiser gave, then what the screen wrote for the fields still empty. A
 * raiser's field is never replaced; a missing one is never a refusal.
 */

const line = (raw: unknown): string | undefined =>
  typeof raw === 'string' && raw.trim() !== '' ? raw.trim().slice(0, ERRAND_CARD_CHARS) : undefined

/** Text that goes to or came from a model: secrets out, within the card's length. */
const clean = (text: string) => scrub(text).slice(0, ERRAND_CARD_CHARS)

function scrubbed({ whyHim, ifHeLeavesIt, doneWhen, steps, minutes }: ErrandCardFields): ErrandCardFields {
  return {
    ...(minutes === undefined ? {} : { minutes }),
    ...(whyHim ? { whyHim: clean(whyHim) } : {}),
    ...(ifHeLeavesIt ? { ifHeLeavesIt: clean(ifHeLeavesIt) } : {}),
    ...(doneWhen ? { doneWhen: clean(doneWhen) } : {}),
    ...(steps ? { steps: steps.map(clean) } : {}),
  }
}

/** The fields as the screen is sent them, without their writers and scrubbed; nothing when there are none. */
export function fieldsOf(card: ErrandCard | null): ErrandCardFields | undefined {
  if (!card) return undefined
  const { from: _from, ...fields } = card
  return Object.keys(fields).length > 0 ? scrubbed(fields) : undefined
}

export const missingOf = (card: ErrandCard | null): ErrandCardField[] =>
  ERRAND_CARD_FIELDS.filter((field) => card?.[field] === undefined)

/** `card` with each field of `fields` it does not have yet, marked as written by `writer`. */
function filled(card: ErrandCard | null, fields: ErrandCardFields, writer: 'raiser' | 'screen'): ErrandCard {
  const next: ErrandCard = card ? { ...card, from: { ...card.from } } : { from: {} }
  for (const field of ERRAND_CARD_FIELDS) {
    const value = fields[field]
    if (value === undefined || next[field] !== undefined) continue
    Object.assign(next, { [field]: value })
    next.from[field] = writer
  }
  return next
}

/** The raiser's card as a raise or request body gives it; null when it gave no field. */
export function givenCard(body: Record<string, unknown>): ErrandCard | null {
  const steps = (Array.isArray(body.step) ? body.step : [])
    .map(line)
    .filter((step) => step !== undefined)
    .slice(0, ERRAND_CARD_STEPS)
  const whyHim = line(body.whyYou)
  const ifHeLeavesIt = line(body.ifLeft)
  const doneWhen = line(body.doneMeans)
  const fields: ErrandCardFields = {
    ...(typeof body.minutes === 'number' ? { minutes: body.minutes } : {}),
    ...(whyHim ? { whyHim } : {}),
    ...(ifHeLeavesIt ? { ifHeLeavesIt } : {}),
    ...(steps.length > 0 ? { steps } : {}),
    ...(doneWhen ? { doneWhen } : {}),
  }
  return Object.keys(fields).length > 0 ? filled(null, fields, 'raiser') : null
}

/** What the screen wrote (data from a model, so scrubbed) into the fields the card does not have. */
export function withScreenCard(card: ErrandCard | null, written: ErrandCardFields | undefined): ErrandCard {
  return filled(card, scrubbed(written ?? {}), 'screen')
}

/** What a new Errand raised without minutes or why it is him is told, once. */
export function cardNotice(card: ErrandCard | null): string | undefined {
  const flags = [
    ...(card?.minutes === undefined ? ['--minutes'] : []),
    ...(card?.whyHim === undefined ? ['--why-you'] : []),
  ]
  if (flags.length === 0) return undefined
  return `no ${flags.join(' and ')}: say next time what he reads before he stands up (--minutes 5 --why-you '<why only he can>' --if-left '<what happens>' --step '<one act>' --done-means '<what he sees>'); this Errand is raised as it is`
}
