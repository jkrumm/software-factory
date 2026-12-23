import { PARKED_KEY } from '../../kernel/recurring-findings.ts'
import type { FindingIssue, LifecycleStep } from './hygiene-lifecycle.ts'
import type { ProbeFinding } from './hygiene-model.ts'
import type { Section } from './hygiene.ts'

/**
 * The weekly round: the findings nothing else brings back (kept after two reopens, or left out of every pass for weeks) as
 * one section of one Issue under one key. The keys keep their own ledger rows: a section per finding would make the round's
 * Issue the newest of each and reset its reopens.
 */

const DAY_MS = 86_400_000
/**
 * A round follows the last one this long at the earliest: 7 days less a sweep's length. The full pass runs weekly and the
 * Issue is filed at the end of one, so a flat 7 days would skip to the pass after whenever the next one ran a little faster.
 */
const ROUND_EVERY_MS = 7 * DAY_MS - 6 * 3_600_000
/** A key left out now counts when a pass this old left it out too. */
export const LEFT_OUT_MS = 14 * DAY_MS
/** The rest come the next round. */
const ROUND_KEYS = 15
/** 15 findings have to fit one signal's text. */
const LINES_PER_KEY = 4
const LINE_CHARS = 200

/** Whether a round may be filed: the repo's last one is closed and was filed a week ago or more, or there was none. */
export function roundDue(issues: readonly FindingIssue[], now: Date): boolean {
  const last = issues.find((entry) => entry.key === PARKED_KEY)
  return !last || (last.state === 'closed' && now.getTime() - last.filedAt.getTime() >= ROUND_EVERY_MS)
}

export interface ParkedInput {
  /** the pass's lifecycle steps: the `kept` ones name the keys left after their reopens */
  steps: readonly LifecycleStep[]
  issues: readonly FindingIssue[]
  /** what this pass left out (the cap, a muted finder) */
  overBudget: readonly { key: string; title: string }[]
  /** the keys a pass at least `LEFT_OUT_MS` old left out too, each with when one first did */
  leftOutSince: ReadonlyMap<string, Date>
  red: readonly ProbeFinding[]
  /** the document judgment's findings, under their keys */
  judged: readonly { key: string; title: string; evidence: string }[]
  waived?: ReadonlySet<string>
}

/** The round's one section, oldest first; null when nothing is left over. */
export function parkedSection(input: ParkedInput): Section | null {
  const since = new Map<string, Date>()
  for (const step of input.steps) {
    if (step.action !== 'kept') continue
    for (const key of step.keys) {
      const issue = input.issues.find((entry) => entry.key === key)
      if (issue) since.set(key, issue.filedAt)
    }
  }
  for (const { key } of input.overBudget) {
    const first = input.leftOutSince.get(key)
    if (first && !since.has(key)) since.set(key, first)
  }
  const keys = [...since]
    .filter(([key]) => !input.waived?.has(key))
    .sort(([a, at], [b, bt]) => at.getTime() - bt.getTime() || (a < b ? -1 : 1))
    .slice(0, ROUND_KEYS)
    .map(([key]) => key)
  if (keys.length === 0) return null

  const entries = keys.map((key) => {
    const finding = input.red.find((entry) => entry.key === key)
    const judged = input.judged.find((entry) => entry.key === key)
    const title = finding?.title ?? judged?.title ?? input.overBudget.find((entry) => entry.key === key)?.title
    const evidence = finding?.lines ?? (judged ? [judged.evidence] : [])
    return [
      `- ${key}${title === undefined ? '' : `: ${title}`}`,
      ...evidence.slice(0, LINES_PER_KEY).map((line) => `    ${line.slice(0, LINE_CHARS)}`),
    ].join('\n')
  })
  return {
    key: PARKED_KEY,
    title: `Hygiene: ${keys.length} finding(s) left for the weekly round`,
    figure: null,
    lines: [
      'Findings that were kept after two reopens, or left out of the passes for two weeks. For each key: fix the cause until',
      "its probe is green, or add the key to `hygiene.waive` in this repo's project.yaml with the reason (`check` cannot be",
      'waived). Close done only when every key is one of the two.',
      '',
      ...entries,
    ],
  }
}
