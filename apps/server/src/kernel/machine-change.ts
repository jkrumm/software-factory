import type { ActKind, ChangeValue, ChangeVerdict, ChangeWord } from '@software-factory/contract'

/**
 * How a change to the machine reads, one rule for the write and the list: the acts written by hand
 * (`factory.machine_changes`) and the throughput loop's findings (`factory.loop_findings`) in the same six words.
 */

/** After this many days an act with a figure and no verdict reads never measured; `change judge` still takes one. */
const UNJUDGED_DAYS = 7

/** An act judged worked is read once more this many days after that verdict. */
export const SECOND_READING_DAYS = 7

const DAY_MS = 86_400_000

/** A repair this young with no verdict holds its limit: no second one is asked for. It is when `changeDue` starts. */
export const REPAIR_JUDGED_MS = DAY_MS

export const WORD_OF_VERDICT: Readonly<Record<ChangeVerdict, ChangeWord>> = {
  worked: 'worked',
  'no-effect': 'no effect',
  worse: 'worse',
  'taken-back': 'taken back',
  waiting: 'waiting',
  'never-measured': 'never measured',
}

/** A loop finding's verdict (null: the loop has not read its figure again). */
export function wordOfFinding(verdict: 'moved' | 'flat' | 'worse' | 'unmeasured' | null): ChangeWord {
  if (verdict === null) return 'waiting'
  if (verdict === 'moved') return 'worked'
  if (verdict === 'flat') return 'no effect'
  return verdict === 'worse' ? 'worse' : 'never measured'
}

/**
 * An act written by hand: its stored word, else waiting until `UNJUDGED_DAYS` passed. A stored `waiting` stays. An order
 * has no figure to measure, so unjudged it stays waiting.
 */
export function wordOfAct(act: { verdict: ChangeWord | null; at: Date; kind?: ActKind }, now: Date): ChangeWord {
  if (act.verdict !== null) return act.verdict
  if (act.kind === 'order') return 'waiting'
  return now.getTime() - act.at.getTime() < UNJUDGED_DAYS * DAY_MS ? 'waiting' : 'never measured'
}

/** A change of the Throughput Manager's to judge: a day old, so its figure has a day to move. An order has no figure. */
export function changeDue(act: { verdict: string | null; at: Date; kind?: string }, now: Date): boolean {
  return act.verdict === null && act.kind !== 'order' && now.getTime() - act.at.getTime() >= REPAIR_JUDGED_MS
}

/**
 * An act judged worked `SECOND_READING_DAYS` ago and read only once: a gain can go again. Not an imported one, whose
 * verdict was copied from the old log. Whatever is judged while this holds is the second reading.
 */
export function secondReadingDue(
  act: {
    verdict: string | null
    judgedAt: Date | null
    firstJudgedAt: Date | null
    source: string | null
    kind?: string
  },
  now: Date,
): boolean {
  return (
    act.verdict === 'worked' &&
    act.firstJudgedAt === null &&
    act.source !== 'import' &&
    act.kind !== 'order' &&
    act.judgedAt !== null &&
    now.getTime() - act.judgedAt.getTime() >= SECOND_READING_DAYS * DAY_MS
  )
}

const PLAIN_NUMBER = /^(-?\d+(?:\.\d+)?)\s*(%|[A-Za-z]+(?:\/[A-Za-z]+)?)?$/

/** A written figure with its number and unit, when the whole text is one. */
export function valueOf(text: string): ChangeValue {
  const found = PLAIN_NUMBER.exec(text)
  return { text, value: found ? Number(found[1]) : null, unit: found?.[2] ?? null }
}
