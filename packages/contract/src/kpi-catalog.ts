import type { KpiDirection, KpiKey, KpiTargetValue } from './read-models.ts'
import { THRESHOLDS } from './thresholds.ts'

/**
 * What each of the seven KPIs is, stated once: its label, what is counted over what, which way is good, where its target came
 * from, and the decision it drives. The target itself is in `THRESHOLDS.kpis` (`thresholds.ts`), the one table the friction loop
 * judges by. The KPI read copies the label, target, direction and target source onto each figure, and the table in
 * `docs/product.md` is rendered from these rows (`renderKpiTable`, written by `bun scripts/kpi-table.ts`), so the code, the
 * screen and the docs say one thing. A test fails when the table and the catalog differ, when a target's kind contradicts its
 * direction and when a KPI has no decision.
 *
 * Rules for a row:
 * - `direction` is the side that is good: `lower` or `higher`.
 * - A `lower` KPI's target is `at_most`, a `higher` one's `at_least`. Never a band (`between`): a value better than a band
 *   would read as off target. A KPI with no number yet has a `trend` target and its source starts "No target yet" and says when.
 * - `decision` is what a person or a loop does differently when the figure moves; a KPI that drives none is not a KPI.
 */
export interface KpiSpec {
  label: string
  direction: KpiDirection
  target: KpiTargetValue
  targetSource: string
  /** what is counted, in a short phrase */
  numerator: string
  /** what it is divided by, or what the figure is a median or share of */
  denominator: string
  decision: string
}

const PROPOSED =
  'Proposed in the Spec of Issue 2606 (2026-11-20) and taken by the owner with "looks good", no measured basis beyond'

export const KPI_CATALOG: Record<KpiKey, KpiSpec> = {
  owner_acts: {
    label: 'Owner acts per 100 shipped Issues',
    direction: 'lower',
    target: THRESHOLDS.kpis.owner_acts,
    targetSource:
      'The maturity check of the renovation, 2026-11-27 (plan row ren-owner-load-line): 95 acts on 802 shipped Issues in the week to 2026-11-26 (11.8 per 100), 5.0 % of them needing him; the part needed_him aims at 1 %',
    numerator:
      'His answered Decisions, his verdicts, the Errands of an Issue he closed, and his notes, wakes, cancels and reopens (one burst of a kind counts once); the part needed_him is the share of shipped Issues with at least one of them',
    denominator: 'Issues closed done or healed in the window (per 100)',
    decision:
      'Which act to remove first: off target, the friction loop files a finding naming the largest kind, and an act that repeats becomes a rule, a default or a brief change',
  },
  errands_reached: {
    label: 'Errands that took the owner per day',
    direction: 'lower',
    target: THRESHOLDS.kpis.errands_reached,
    targetSource:
      'The maturity check of the renovation, 2026-11-27 (plan row ren-owner-load-line): 160 Errands took him in the 14 days to 2026-11-27, 11.4 a day',
    numerator: 'Errands that reached him or that he closed',
    denominator: 'Days in the window',
    decision:
      'Which class of Errand to take off him: the parts split by class (secret, file, withheld, command, hands) and by who raised it; beside them, the share the screen turned away and the share his MacBook ran by itself',
  },
  first_verification_passes: {
    label: 'First verification passes',
    direction: 'higher',
    target: THRESHOLDS.kpis.first_verification_passes,
    targetSource: 'docs/product.md, 2026-11-07 (the signed doc said at least 80%; the table was raised to 90%)',
    numerator: 'First watches that ended passed with CI read',
    denominator: 'First watches that ended passed or regressed in the window',
    decision:
      'Whether shipped changes hold in production; the parts name why each regression failed (CI, verify, deploy, probe), the share that passed with CI unread, so the fix goes at the cause, and what each pass proved. Read beside the share with a full proof, the regressions of later watches and the first watch dwell',
  },
  fix_follow_72h: {
    label: 'Fix-follow within 72 hours',
    direction: 'lower',
    target: THRESHOLDS.kpis.fix_follow_72h,
    targetSource:
      'The owner’s direction of 2026-11-27, "A removal is judged by fix-follow, not by argument", held to the baseline: 8.4 %, 39 of 465 Issues shipped from 19 to 23 November were followed by a fix within 72 hours (docs/plan.yaml, row ren-fix-follow-read)',
    numerator:
      'Shipped Issues whose code lines another Issue’s fix or revert changed within 72 hours: three lines or more that are 30 % of the fix',
    denominator: 'Shipped Issues with a landed range whose 72 hours ended in the window',
    decision:
      'Whether what ships needs fixing more often than before a check was removed: off target, the parts name the repos where it happens, and the removed check comes back there',
  },
  cycle_p50: {
    label: 'Cycle, median',
    direction: 'lower',
    target: THRESHOLDS.kpis.cycle_p50,
    targetSource: `${PROPOSED} 1.5 times the worse full week (2.0 h)`,
    numerator: 'Median of filed-to-closed time',
    denominator: 'Issues that closed in the window',
    decision: 'Whether work is getting slower end to end; the parts (time by state) and the queue wait say where',
  },
  queue_wait_p90: {
    label: 'Queue wait, 90th percentile',
    direction: 'lower',
    target: THRESHOLDS.kpis.queue_wait_p90,
    targetSource: `${PROPOSED} the worse full week (8.3 h)`,
    numerator: '90th percentile of filed-or-reopened-to-admitted time',
    denominator: 'Admissions in the window',
    decision:
      'Whether to raise a cap or a seat count, or change a chain: the parts split the queued time by what held it (capacity, an after edge, a draining queue, production red)',
  },
  quota_at_reset: {
    label: 'Quota used at reset',
    direction: 'higher',
    target: THRESHOLDS.kpis.quota_at_reset,
    targetSource: `${PROPOSED} the weeks so far (0.94 to 0.98) and the accounts simulation (packages/accounts/docs/accounts.md, v1.9: 91-100 % at or above the pool's demand)`,
    numerator:
      'The weekly percent each account stood at when its weekly window reset, weighted by the account’s weekly capacity (the reset ledger of packages/accounts)',
    denominator: 'Account resets in the window, weighted by capacity',
    decision:
      'Whether the subscriptions are used: a low figure with Issues waiting means the picker leaves quota unspent (packages/accounts/docs/accounts.md §The picker); a high one with a long queue means a subscription is missing. Beside it: window points and dollars per Issue',
  },
}

/** The keys in the order the table lists them: the catalog's own order, which is the order they are written above. */
export const KPI_CATALOG_KEYS = Object.keys(KPI_CATALOG) as KpiKey[]

export const KPI_DIRECTION_WORD: Record<KpiDirection, string> = {
  lower: 'Lower',
  higher: 'Higher',
  watch: 'Watch only',
}

/** A share in percent, in whole percent from 10 % up and with one decimal below, so a line of 8.4 % does not read 8 %. */
export const shareText = (share: number): string => `${Number((share * 100).toFixed(Math.abs(share) < 0.1 ? 1 : 0))}%`

/** A target as the table and the screens say it. */
export function targetPhrase(target: KpiTargetValue, unit: 'share' | 'ms' | 'raw' = 'raw'): string {
  const show = (n: number) =>
    unit === 'share' ? shareText(n) : unit === 'ms' ? `${Number((n / 3_600_000).toFixed(1))} h` : String(n)
  switch (target.kind) {
    case 'at_most':
      return `at most ${show(target.max ?? 0)}`
    case 'at_least':
      return `at least ${show(target.min ?? 0)}`
    case 'between':
      return `${show(target.min ?? 0)} to ${show(target.max ?? 0)}`
    case 'trend':
      return 'watch only'
    case 'unset':
      return 'none'
  }
}

/** How the table writes each KPI's target number: a share as a percent, a duration in hours. */
const TARGET_UNIT: Record<KpiKey, 'share' | 'ms' | 'raw'> = {
  owner_acts: 'raw',
  errands_reached: 'raw',
  first_verification_passes: 'share',
  fix_follow_72h: 'share',
  cycle_p50: 'ms',
  queue_wait_p90: 'ms',
  quota_at_reset: 'share',
}

const cell = (text: string): string => text.replaceAll('|', '/').replaceAll('\n', ' ')

export const KPI_TABLE_START = '<!-- kpi-table:start -->'
export const KPI_TABLE_END = '<!-- kpi-table:end -->'

/**
 * The table of `docs/product.md` "How we know it works": one row per KPI of the catalog. Values are not in it (they move
 * every window); the definition, the direction, the target and its source, and the decision are.
 */
export function renderKpiTable(): string {
  const rows = KPI_CATALOG_KEYS.map((key) => {
    const spec = KPI_CATALOG[key]
    const target = targetPhrase(spec.target, TARGET_UNIT[key])
    return `| ${cell(spec.label)} | ${KPI_DIRECTION_WORD[spec.direction]} | ${target} | ${cell(spec.targetSource)} | ${cell(spec.numerator)} | ${cell(spec.denominator)} | ${cell(spec.decision)} |`
  })
  return [
    KPI_TABLE_START,
    '| KPI | Good | Target | Where the target comes from | Counts | Over | Decision it drives |',
    '|-|-|-|-|-|-|-|',
    ...rows,
    KPI_TABLE_END,
  ].join('\n')
}
