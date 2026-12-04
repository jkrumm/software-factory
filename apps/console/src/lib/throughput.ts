import type { CapacityLoopModel, ThroughputModel } from '@software-factory/contract'
import type { Tone } from '../components/kit/tone'
import type { LANGUAGE } from './language.gen'

/** The windows the page reads, in hours: a day, a week, two weeks (the minute rows are kept 14 days). */
export const THROUGHPUT_WINDOWS = [24, 168, 336] as const
export type ThroughputWindow = (typeof THROUGHPUT_WINDOWS)[number]
export const DEFAULT_THROUGHPUT_WINDOW: ThroughputWindow = 24

export const windowName = (hours: number): string =>
  hours === 24 ? '24 hours' : hours % 24 === 0 ? `${hours / 24} days` : `${hours} hours`

/** The host's process classes, in the order the page lists them when their figures tie, each with a fixed palette slot (its colour never depends on its rank). */
const CLASS_ORDER = ['lead', 'step', 'tenant', 'factory', 'system', 'owner', 'other'] as const
export const CLASS_LABEL: Record<string, string> = {
  lead: 'Leads',
  step: 'Check steps',
  tenant: 'Tenants',
  factory: 'The factory',
  system: 'System',
  owner: 'Owner',
  other: 'Other',
}

/** The seven places a lead's wall time goes, in the order a lead lives them, each with a fixed palette slot. */
const SPLIT_PARTS = [
  { key: 'turnSeconds', label: 'In a turn', slot: 1 },
  { key: 'stepSeconds', label: 'In a check step', slot: 2 },
  { key: 'slotWaitSeconds', label: 'Slot wait', slot: 3 },
  { key: 'ciSeconds', label: 'CI wait', slot: 4 },
  { key: 'mergeLockSeconds', label: 'Merge window wait', slot: 5 },
  { key: 'ownerSeconds', label: 'Owner wait', slot: 7 },
  { key: 'idleSeconds', label: 'Idle', slot: 9 },
] as const satisfies readonly { key: keyof ThroughputModel['lead']['split']; label: string; slot: number }[]

export const mibWords = (mib: number): string =>
  mib < 1024 ? `${Math.round(mib)} MiB` : `${(mib / 1024).toFixed(1)} GiB`

export const percentWords = (share: number): string => {
  const percent = share * 100
  return percent > 0 && percent < 1 ? '<1 %' : `${Math.round(percent)} %`
}

/** Minutes as the page reads them: under an hour in minutes, else hours with one decimal. */
export const minutesWords = (minutes: number): string =>
  minutes < 60 ? `${Math.round(minutes)} min` : `${(minutes / 60).toFixed(1)} h`

export const secondsWords = (seconds: number): string => minutesWords(seconds / 60)

export const msWords = (ms: number | null): string =>
  ms === null
    ? '–'
    : ms < 1000
      ? `${Math.round(ms)} ms`
      : ms < 60_000
        ? `${(ms / 1000).toFixed(1)} s`
        : minutesWords(ms / 60_000)

/** The pressure level as a chart height: 1, 2 and 4 are the kernel's codes; the chart reads 0 (normal), 1 and 2. */
export const levelHeight = (level: number | null): number | null =>
  level === null ? null : level === 4 ? 2 : level === 2 ? 1 : 0

export interface ClassRow {
  class: string
  label: string
  footprintMib: number
  peakMib: number
  cores: number
  procs: number
  share: number
}

/** The classes largest first, then by the fixed order; a class with no footprint stays in the list as zeros. */
export function classRows(model: ThroughputModel): ClassRow[] {
  return [...model.host.byCause]
    .sort(
      (a, b) =>
        b.footprintMib - a.footprintMib ||
        CLASS_ORDER.indexOf(a.class as (typeof CLASS_ORDER)[number]) -
          CLASS_ORDER.indexOf(b.class as (typeof CLASS_ORDER)[number]),
    )
    .map((c) => ({
      class: c.class,
      label: CLASS_LABEL[c.class] ?? c.class,
      footprintMib: c.footprintMib,
      peakMib: c.peakMib,
      cores: c.cores,
      procs: c.procs,
      share: c.share,
    }))
}

export interface SplitRow {
  key: string
  label: string
  slot: number
  seconds: number
  share: number
}

/** A split as rows, in the order a lead lives them; the share is over the parts' sum (0 with none). */
export function splitRows(split: ThroughputModel['lead']['split']): SplitRow[] {
  const total = SPLIT_PARTS.reduce((sum, part) => sum + split[part.key], 0)
  return SPLIT_PARTS.map((part) => ({
    key: part.key,
    label: part.label,
    slot: part.slot,
    seconds: split[part.key],
    share: total === 0 ? 0 : split[part.key] / total,
  }))
}

/** What each finding kind measures, in words, and how a figure of it reads. */
const KPI_WORDS: Record<string, { label: string; format: (value: number) => string }> = {
  failed_run_minutes: { label: 'Failed run minutes per day', format: (v) => `${Math.round(v)} min` },
  slot_minutes_per_issue: { label: 'Slot minutes per closed Issue', format: (v) => `${Math.round(v)} min` },
  step_peak_mib: { label: 'Peak memory of a step', format: mibWords },
  process_growth_mib: { label: 'Growth of a process', format: mibWords },
  queued_minutes: { label: 'Minutes Issues waited in the queue', format: (v) => minutesWords(v) },
  tenant_class_mib: { label: 'Standing memory of the tenant class', format: mibWords },
  tenant_growth_mib: { label: 'Standing memory of a tenant that grew', format: mibWords },
}

export const kpiLabel = (kpi: string): string => KPI_WORDS[kpi]?.label ?? kpi
export const kpiValue = (kpi: string, value: number | null): string =>
  value === null ? '–' : (KPI_WORDS[kpi]?.format(value) ?? String(Math.round(value)))

/** How a finding stands, in words and in a tone from an explicit map. */
export const STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'accent' },
  shipped: { label: 'Shipped, not measured yet', tone: 'neutral' },
  moved: { label: 'Moved', tone: 'good' },
  flat: { label: 'Did not move', tone: 'warn' },
  worse: { label: 'Got worse', tone: 'bad' },
  dropped: { label: 'Dropped', tone: 'neutral' },
  unmeasured: { label: 'Not measured', tone: 'neutral' },
}

/** The Issue's number from its id ("issue_1082"), for a link. */
export const issueNumber = (id: string): string => id.replace(/^issue_/, '')

/** The share of the way from `before` to `target` that `after` got, 0 to 1 (more than 1 passed it); null with no after or no distance. */
export const progress = (
  finding: Pick<ThroughputModel['improvements'][number], 'before' | 'target' | 'after'>,
): number | null => {
  if (finding.after === null || finding.before === finding.target) return null
  return (finding.before - finding.after) / (finding.before - finding.target)
}

/** What a queue reason is, as a name for a table row (the kind's own word is `queued for` plus this); `settling` is no queue reason but is named where one is. */
const QUEUE_WORDS: Record<string, string> = {
  settling: 'Being filed',
  memory: 'Host memory',
  load: 'Host load',
  aim: "The host's lead count",
  window: 'An account whose window is closed',
  cap: 'An account at its lead cap',
  lane: "A lane's cap",
  claim: 'A free claim in the repo',
  drain: 'A drain',
  boot: 'The boot grace',
  disk: 'Free disk',
  doctor: 'A red doctor',
  line: 'A stopped line',
  unknown_project: 'An unknown project',
  finalizing: 'Attempts finishing',
}
export const queueWords = (kind: string): string => QUEUE_WORDS[kind] ?? kind

/** Hours with one decimal: "9.0 h". */
export const hoursWords = (hours: number): string => `${hours.toFixed(1)} h`

/** The counting epoch's start as a line: "Counting since 14 Nov, 18:00", and what the window picked loses when it cuts it. */
export function epochLine(model: ThroughputModel): string | null {
  if (!model.epoch) return null
  const at = new Date(model.epoch.at)
  // two calls, not one with both styles: the date and time of one call are joined by "at" in one engine and a comma in another
  const since = `${at.toLocaleDateString('en-GB', { dateStyle: 'medium' })}, ${at.toLocaleTimeString('en-GB', { timeStyle: 'short' })}`
  return model.epoch.cut
    ? `Counting since ${since}: the ${windowName(model.hours)} window starts there, and a median over earlier days waits for 3 days.`
    : `Counting since ${since}.`
}

// ---- the capacity section: what the capacity loop did, all figures computed by the API -------------------------------------

/** The domain word the reaper line carries an InfoHint for. */
export const CAPACITY_HINT = { reaped: 'reaper' } as const satisfies Record<string, keyof typeof LANGUAGE>

const EDGE_SOURCE_WORDS: Record<string, string> = { triage: 'Triage', queue: 'Queue loop' }

/** Who added an `after` edge, in words; a source the Console does not know reads as itself. */
export const edgeSourceWords = (source: string): string => EDGE_SOURCE_WORDS[source] ?? source

/** Issues closed per day over the window, one decimal. */
export const perDayWords = (total: number, days: number): string => `${(total / days).toFixed(1)} per day`

/** "2026-11-05 09:01" from an ISO time (UTC, as the API says it). */
export const stampWords = (iso: string): string => iso.slice(0, 16).replace('T', ' ')

/** The settings in force, in the order the retro reads them, each with its words. */
export function constantRows(
  constants: CapacityLoopModel['constants'],
): { key: string; label: string; value: string }[] {
  return [
    { key: 'loadCeiling', label: 'Load ceiling', value: String(constants.loadCeiling) },
    { key: 'slots', label: 'Test slots', value: String(constants.slots) },
    { key: 'slotExtraLoad', label: 'Extra slot below load', value: String(constants.slotExtraLoad) },
    { key: 'swapoutCeilingMb', label: 'Swapout ceiling', value: `${constants.swapoutCeilingMb} MiB per 5 min` },
    { key: 'swapCeilingPct', label: 'Swap in use ceiling', value: `${constants.swapCeilingPct} % of RAM` },
    { key: 'reaperGraceMs', label: 'Reaper grace', value: msWords(constants.reaperGraceMs) },
  ]
}
