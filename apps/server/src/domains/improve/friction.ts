import {
  type FrictionCount,
  type JudgmentLedger,
  type JudgmentsModel,
  type FrictionRule,
  type JudgedFrictionGroup,
  type Kpi,
  type KpiPart,
  type KpiTargetValue,
  meetsTarget,
  PROOF_PART_PREFIX,
  targetPhrase,
  THRESHOLDS,
} from '@software-factory/contract'
import { isFinding } from '../../kernel/judgments.ts'
import { key as keyOf } from '../../kernel/keys.ts'
import { ERRAND_REPEAT_DAYS, type ErrandGroup, newestSummary } from './errand-repeats.ts'

/** A pass reads this many days of counts: the thresholds below are a week's. */
export const FRICTION_WINDOW_DAYS = 7

/** A pass is due when no pass was recorded within this long... */
const FRICTION_PASS_EVERY_MS = 24 * 3_600_000

/** ...or when this many Issues closed since the last one, whichever comes first: at 126 to 166 closed a day the weekly pace looked at a thousand Issues per pass. */
const FRICTION_PASS_EVERY_CLOSED = 200

/** Why a pass runs now: nothing recorded yet, a day since the last, or the volume of closed Issues. */
export type PassTrigger = 'first' | 'day' | 'volume'

/** `first` or `day` when the clock makes a pass due; null when it does not (the volume is then the other trigger). */
export function clockTrigger(lastAt: Date | null, now: Date): PassTrigger | null {
  if (lastAt === null) return 'first'
  return lastAt.getTime() <= now.getTime() - FRICTION_PASS_EVERY_MS ? 'day' : null
}

/** Whether the Issues closed since the last pass make one due. */
export const volumeDue = (closedSince: number): boolean => closedSince >= FRICTION_PASS_EVERY_CLOSED

/** Evidence Issue refs shown on one reading line. */
const MAX_EVIDENCE = 5

/** The groups whose counts are findings: `decision_answered`, `api_transient` and `team_act` are informational and have no rule. */
type Judged = JudgedFrictionGroup

/** What makes a count a finding (`THRESHOLDS.friction` in the contract holds every one). */
type Rule = FrictionRule

/** A rate stands on at least this many Issues closed in the window; under it, no rate-judged pattern is a finding. */
export const MIN_CLOSED = THRESHOLDS.friction.minClosed

/** An API refusal pattern counts only while its newest refusal is this recent: its window count still holds the refusals of a cause already gone. */
const REFUSAL_RECENT_MS = 24 * 3_600_000

/** The newest refusal of each `api_refused` count (`readFrictionRefusalNewest`), and the time the pass judges it at. */
export interface RefusalRecency {
  now: Date
  newest: ReadonlyMap<string, Date>
}

const refusedRecently = (key: string, { now, newest }: RefusalRecency): boolean => {
  const at = newest.get(key)
  return at !== undefined && now.getTime() - at.getTime() <= REFUSAL_RECENT_MS
}

/** The rule of each group, and the rules of single keys over their group's (`packages/contract/src/thresholds.ts`). */
const GROUP_RULES: Readonly<Record<Judged, Rule>> = THRESHOLDS.friction.groups
const BY_KEY: Readonly<Record<string, Rule>> = THRESHOLDS.friction.keys

/** Patterns whose mechanism is gone: the review gate that refused a ship (NL23). Never a finding. */
const RETIRED: readonly RegExp[] = [/^ship_refused:review_gate_retired$/]

export const isRetired = (key: string): boolean => RETIRED.some((pattern) => pattern.test(key))

/**
 * Counts that stay visible and are never a finding, because another count's finding holds all of theirs. The owner's answers
 * that took the recommendation with no note are part of `ask_unneeded:decision` (with or without a note), whose rule is the
 * lower one: one set of Decisions files one finding, and none goes unfiled.
 */
const CARRIED_BY_ANOTHER: ReadonlySet<string> = new Set(['touch:decision_answered'])

const ruleOf = (key: string, group: Judged): Rule => BY_KEY[key] ?? GROUP_RULES[group]

/** Groups whose events map to Issues; the others (an undelivered note, a quarantined signal) carry no Issue refs. */
const WITHOUT_ISSUES = new Set<PatternGroup>([
  'undelivered_note',
  'signal',
  'api_refused',
  'kpi',
  'judge',
  'errand_repeat',
])

/** A friction count's group, `kpi` (one of the KPIs off its target), `judge` (a judge whose answers did not stand) or `errand_repeat` (a need that reached the owner again). */
export type PatternGroup = FrictionCount['group'] | 'kpi' | 'judge' | 'errand_repeat'

export interface Pattern {
  key: string
  group: PatternGroup
  label: string
  count: number
  perIssue: number | null
  threshold: number
  /** the least `perIssue` (per Issue closed), or null when the count alone decides */
  rate: number | null
  why: string
  /** a KPI finding's figure: the KPI as read, its target and its largest part; absent on a count */
  kpi?: { value: number; unit: Kpi['unit']; n: number; target: KpiTargetValue; largest: KpiPart | null }
  /** a judge finding's ledger: its counts and the newest answers that did not stand; absent on a count and a KPI */
  judge?: JudgmentLedger
  /** an errand finding's group: its Errands and the repo it is filed on; absent on every other finding */
  errands?: ErrandGroup
}

/** `refusal:total` and the like add up the detail keys beside them; filing them too would double every finding. */
const isAggregate = (key: string): boolean => key.endsWith(':total')

/**
 * The patterns over their threshold, most frequent first (ties by key). A pattern with a rate is judged on the Issues
 * closed in the window and stays quiet under `MIN_CLOSED`; a retired pattern is never judged. An `api_refused` pattern is
 * judged only while its newest refusal is recent (`REFUSAL_RECENT_MS`): a refusal that stopped is no finding.
 */
export function patternsOver(counts: readonly FrictionCount[], closed: number, recency: RefusalRecency): Pattern[] {
  const over: Pattern[] = []
  for (const c of counts) {
    if (
      c.group === 'decision_answered' ||
      c.group === 'api_transient' ||
      c.group === 'team_act' ||
      isAggregate(c.key) ||
      isRetired(c.key)
    )
      continue
    if (CARRIED_BY_ANOTHER.has(c.key)) continue
    const rule = ruleOf(c.key, c.group)
    if (c.count < rule.min) continue
    if (c.group === 'api_refused' && !refusedRecently(c.key, recency)) continue
    if (rule.rate !== null && (closed < MIN_CLOSED || c.perIssue === null || c.perIssue < rule.rate)) continue
    over.push({
      key: c.key,
      group: c.group,
      label: c.label,
      count: c.count,
      perIssue: c.perIssue,
      threshold: rule.min,
      rate: rule.rate,
      why: rule.why,
    })
  }
  return over.sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** One of the KPIs as the friction pass reads it: the figure of the pass's window with its parts, no history. */
export type KpiReading = Pick<Kpi, 'key' | 'label' | 'value' | 'unit' | 'n' | 'count' | 'measured' | 'target' | 'parts'>

/**
 * A KPI pattern's `count`, read so that lower is better like every count: an `at_most` KPI's own value, an `at_least`
 * share's shortfall from 1.
 */
const kpiFigure = (target: KpiTargetValue, value: number): number => (target.kind === 'at_least' ? 1 - value : value)

/** The units of a KPI that is a rate over Issues: judged only from `MIN_CLOSED` Issues, like a friction rate. */
const OVER_ISSUES: ReadonlySet<Kpi['unit']> = new Set(['per_issue', 'per_100_issues'])

/**
 * Where to start in a KPI's breakdown. Parts that are shares of their own group's answers (`count` of `n`) are ranked by
 * `count`: the share of a group of two says nothing next to one of sixty-five. The rest are ranked by value. What each
 * pass proved is no cause of a miss and is left out.
 */
function largestPart(all: readonly KpiPart[]): KpiPart | null {
  const parts = all.filter((part) => !part.key.startsWith(PROOF_PART_PREFIX))
  const counted = parts.filter((part) => part.count !== undefined)
  if (counted.length > 0) {
    return counted.toSorted((a, b) => (b.count ?? 0) - (a.count ?? 0) || b.value - a.value)[0] ?? null
  }
  return parts.toSorted((a, b) => b.value - a.value)[0] ?? null
}

/**
 * The KPIs off their target (`THRESHOLDS.kpis`) over a whole window, as patterns keyed `kpi:<key>`, each naming its largest
 * part: for the owner’s acts, the kind of act to remove first. A window the counting epoch cut is not whole and judges none; a
 * KPI with no figure, a rate over fewer than `MIN_CLOSED` Issues, or no number for a target yet, is never a finding.
 */
export function kpisOffTarget(readings: readonly KpiReading[], window: { whole: boolean }): Pattern[] {
  if (!window.whole) return []
  const over: Pattern[] = []
  for (const reading of readings) {
    if (!reading.measured || reading.value === null) continue
    // a rate over Issues stands on as many as a friction rate does; a share or a median has its own floor in the read
    if (OVER_ISSUES.has(reading.unit) && reading.n < MIN_CLOSED) continue
    if (meetsTarget(reading.target, reading.value) !== false) continue
    const largest = largestPart(reading.parts)
    over.push({
      key: `kpi:${reading.key}`,
      group: 'kpi',
      label: `${reading.label} off its target${largest ? `, largest part: ${largest.label}` : ''}`,
      count: kpiFigure(reading.target, reading.value),
      perIssue: null,
      threshold: 1,
      rate: null,
      why: 'a KPI off its target for a whole window is the one figure the owner set a line for; its largest part is where to start',
      kpi: { value: reading.value, unit: reading.unit, n: reading.n, target: reading.target, largest },
    })
  }
  return over
}

/**
 * The judges whose answers did not stand over `THRESHOLDS.judges.share` of the decided ones, from at least
 * `THRESHOLDS.judges.minAnswers` of them, as patterns keyed `judge:<judge>`. The count is the share (lower is better).
 */
export function judgesOverruled(model: Pick<JudgmentsModel, 'judges'>): Pattern[] {
  return model.judges.filter(isFinding).map((ledger) => ({
    key: `judge:${ledger.judge}`,
    group: 'judge' as const,
    label: `${ledger.label}: ${Math.round((ledger.share ?? 0) * 100)}% of its answers did not stand`,
    count: ledger.share ?? 0,
    perIssue: null,
    threshold: THRESHOLDS.judges.minAnswers,
    rate: THRESHOLDS.judges.share,
    why: 'a judge whose answers are overruled or come back is wrong more often than the line the owner set: its input or its prompt is missing something',
    judge: ledger,
  }))
}

/**
 * The Errands that reached the owner more than once for one need (`errandGroups`), as patterns keyed `errand:<group>`: the
 * count is the group's episodes. The key names a repo, so it is never printed (`readingLine`).
 */
export function errandsRepeated(groups: readonly ErrandGroup[]): Pattern[] {
  return groups.map((group) => ({
    key: keyOf('errand', group.key),
    group: 'errand_repeat' as const,
    label: `End the need for hands: ${newestSummary(group)}`,
    count: group.episodes,
    perIssue: null,
    threshold: 2,
    rate: null,
    why: 'the same need reached the owner again and nobody removed its cause',
    errands: group,
  }))
}

/** A KPI value in words, in its unit. */
function valueWords(unit: Kpi['unit'], value: number): string {
  if (unit === 'share') return `${(value * 100).toFixed(1)}%`
  if (unit === 'ms') return `${(value / 3_600_000).toFixed(1)} h`
  if (unit === 'usd') return `$${value.toFixed(2)}`
  return Number(value.toFixed(3)).toString()
}

export const hasIssueRefs = (pattern: Pattern): boolean => !WITHOUT_ISSUES.has(pattern.group)

const rate = (pattern: Pattern): string =>
  pattern.perIssue === null ? 'no Issue closed in the window' : `${pattern.perIssue.toFixed(2)} per Issue closed`

const thresholdOf = (pattern: Pattern): string =>
  pattern.rate === null
    ? `${pattern.threshold} in the window`
    : `${pattern.threshold} in the window and ${pattern.rate.toFixed(2)} per Issue closed (judged from ${MIN_CLOSED} closed)`

/**
 * One line of the retro's reading list: a pattern, KPI, judge or Errand group over its line, with its figure, the line it
 * crossed and the Issues (or Errands) behind it. The retro lead judges it, and files a finding or a plan row, or none. An
 * Errand line has no key: the key names a repo, and a work repo's name must not reach a public Issue.
 */
export function readingLine(pattern: Pattern, refs: readonly string[]): string {
  const { kpi, judge, errands } = pattern
  if (errands) {
    const ids = errands.errands.map((errand) => errand.id).join(', ')
    return `- ${pattern.label}: the same need reached the owner ${errands.episodes} times in ${ERRAND_REPEAT_DAYS} days. ${pattern.why}. Errands: ${ids}.`
  }
  let figure: string
  if (kpi) {
    const target = targetPhrase(kpi.target, kpi.unit === 'share' ? 'share' : kpi.unit === 'ms' ? 'ms' : 'raw')
    figure = `${valueWords(kpi.unit, kpi.value)} over ${kpi.n}, target ${target}${kpi.largest ? `; largest part: ${kpi.largest.label} (${kpi.largest.key})` : ''}`
  } else if (judge) {
    figure = `${judge.didNotStand} of ${judge.stood + judge.didNotStand} decided answers did not stand (${((judge.share ?? 0) * 100).toFixed(0)}%), line ${THRESHOLDS.judges.share * 100}%`
  } else {
    figure = `${pattern.count} in the window (${rate(pattern)}), line ${thresholdOf(pattern)}`
  }
  const seen = refs.length > 0 ? ` Issues: ${refs.slice(0, MAX_EVIDENCE).join(', ')}.` : ''
  return `- ${pattern.label} [${pattern.key}]: ${figure}. ${pattern.why}.${seen}`
}
