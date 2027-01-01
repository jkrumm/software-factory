import type { LimitKind } from './limits.ts'
import type { ReasonKind } from './reasons.ts'

/**
 * Why something waits, once: each cause has one word and one filter, whether a queue reason, a wait or the limit of an
 * hour names it (`docs/language.md` "Causes of waiting"). The belt, Work, Flow, Limits and the command line read it here,
 * so a cause is never called two things. The stored kinds stay as they are.
 */

/** Each cause's filter and its word. */
export const CAUSE_NAMES = {
  starts: 'The pace of starts',
  landing: 'Waiting to land',
  places: 'Agents at once',
  subscriptions: 'Subscriptions',
  github: 'Tests at GitHub',
  test_place: 'Its test place is taken',
  paused: 'Paused by you',
  change: 'Waits for a change',
  date: 'Waits for a date',
  you: 'Waits for you',
  filing: 'Being filed',
  line: 'A stopped line',
  finalizing: 'Attempts finishing',
  gate: 'A gate',
  unknown_project: 'An unknown project',
  doctor: 'A red doctor',
  boot: 'The boot grace',
  load: 'Host load',
  memory: 'Host memory',
  disk: 'Free disk',
  lane: "A lane's cap",
  reviewer: 'On a reviewer',
  release: 'Landed, waits for its release',
  stalled: 'Stalled',
  running: 'Running',
  watch: 'The watch',
  next: 'Next in line',
  quiet: 'Your quiet window',
  idle: 'Nothing waiting',
  no_limit: 'No single limit',
  unknown: 'Not known',
} as const

export type CauseKey = keyof typeof CAUSE_NAMES
export const CAUSE_KEYS = Object.keys(CAUSE_NAMES) as CauseKey[]

/** Every queue kind, wait kind and limit kind has its cause: a new kind fails `tsc` until it has a row. */
export const CAUSE_OF: Record<ReasonKind | LimitKind, CauseKey> = {
  // queue reasons
  settling: 'filing',
  chain: 'change',
  line: 'line',
  finalizing: 'finalizing',
  spec: 'you',
  date: 'date',
  gate: 'gate',
  plan_paused: 'paused',
  plan_shelved: 'paused',
  plan_later: 'paused',
  unknown_project: 'unknown_project',
  drain: 'paused',
  doctor: 'doctor',
  boot: 'boot',
  load: 'load',
  memory: 'memory',
  disk: 'disk',
  tests: 'test_place',
  lane: 'lane',
  claim: 'places',
  window: 'subscriptions',
  cap: 'subscriptions',
  aim: 'starts',
  none: 'next',
  // waits, and the states with no reason of their own
  working: 'running',
  watching: 'watch',
  timer: 'date',
  decision: 'you',
  review: 'you',
  errand: 'you',
  paused: 'paused',
  dependency: 'change',
  external: 'reviewer',
  release: 'release',
  wall: 'stalled',
  unreported: 'stalled',
  blocked: 'stalled',
  lead_gone: 'stalled',
  regressed: 'stalled',
  // limits of an hour
  quiet: 'quiet',
  idle: 'idle',
  accounts: 'subscriptions',
  places: 'places',
  merge: 'landing',
  ci: 'github',
  processor: 'load',
  ramp: 'starts',
  other: 'no_limit',
  unknown: 'unknown',
}

export const isCausedKind = (kind: string): kind is ReasonKind | LimitKind => Object.hasOwn(CAUSE_OF, kind)

/** A kind read from a store or an answer: one no table names is of no known cause. */
export const causeKeyOf = (kind: string | undefined): CauseKey =>
  kind !== undefined && isCausedKind(kind) ? CAUSE_OF[kind] : 'unknown'

/** A cause's word, naming the product where the cause is a product's own. */
export const causeWord = (cause: CauseKey, product?: string | null): string =>
  product && (cause === 'places' || cause === 'landing') ? `${CAUSE_NAMES[cause]} in ${product}` : CAUSE_NAMES[cause]

/** The one answer for a kind: the filter it is found by and the word it is shown as. */
export function causeOf(kind: ReasonKind | LimitKind, product?: string | null): { filter: CauseKey; word: string } {
  const filter = CAUSE_OF[kind]
  return { filter, word: causeWord(filter, product) }
}

/** The word inside a sentence: a proper name keeps its capitals. */
export const causeInSentence = (word: string): string => word.charAt(0).toLowerCase() + word.slice(1)

const CHECK_NAMES: Partial<Record<string, string>> = {
  'check-fast': 'quick check',
  'check-static-steps': 'code checks',
  'static-steps': 'code checks',
  e2e: 'browser tests',
}

/** A step as a screen names it: its last word is the check (`<project> check-fast`), said in plain words. */
export const checkName = (step: string): string =>
  step.replace(/(?:(?<=^)make )?(?<=^|\s)(\S+)$/, (all, target: string) => CHECK_NAMES[target] ?? all)

/** Rows of counted kinds as one row per cause, the counts added: the first row of a cause lends it its kind. */
export function countByCause<R extends { kind: string; count: number }>(rows: readonly R[]): R[] {
  const byCause = new Map<string, R>()
  for (const row of rows) {
    const key = isCausedKind(row.kind) ? CAUSE_OF[row.kind] : row.kind
    const seen = byCause.get(key)
    byCause.set(key, seen ? { ...seen, count: seen.count + row.count } : row)
  }
  return [...byCause.values()]
}
