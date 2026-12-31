import { format } from './format.ts'
import type { Tone } from '../components/kit/tone'

const mibWords = (mib: number): string =>
  mib < 1024 ? `${Math.round(mib)} MiB` : `${format.number(mib / 1024, { digits: 1 })} GiB`

/** Minutes as the page reads them: under an hour in minutes, else hours with one decimal. */
const minutesWords = (minutes: number): string =>
  minutes < 60 ? `${Math.round(minutes)} min` : `${format.number(minutes / 60, { digits: 1 })} h`

/** The pressure level as a chart height: 1, 2 and 4 are the kernel's codes; the chart reads 0 (normal), 1 and 2. */
export const levelHeight = (level: number | null): number | null =>
  level === null ? null : level === 4 ? 2 : level === 2 ? 1 : 0

/** What each finding kind measures, in words, and how a figure of it reads. */
const KPI_WORDS: Record<string, { label: string; format: (value: number) => string }> = {
  failed_run_minutes: { label: 'Failed minutes per day', format: (v) => `${Math.round(v)} min` },
  slot_minutes_per_issue: { label: 'Minutes per closed Issue', format: (v) => `${Math.round(v)} min` },
  step_peak_mib: { label: 'Step peak memory', format: mibWords },
  process_growth_mib: { label: 'Growth of a process', format: mibWords },
  queued_minutes: { label: 'Queue wait minutes', format: (v) => minutesWords(v) },
  tenant_class_mib: { label: 'Standing tenant class memory', format: mibWords },
  tenant_growth_mib: { label: 'Standing tenant memory', format: mibWords },
  kept_home_minutes: { label: 'Mini queue per day', format: (v) => minutesWords(v) },
  lost_minutes: { label: 'Lost minutes per day', format: (v) => minutesWords(v) },
  ci_gate_minutes: { label: 'Minutes until CI answers', format: (v) => minutesWords(v) },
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

// ---- the capacity section: what the capacity loop did, all figures computed by the API -------------------------------------
