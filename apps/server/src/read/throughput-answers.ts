import type { SQL } from 'bun'
import * as z from 'zod'
import {
  isQueueKind,
  reasonOf as tableReasonOf,
  type ThroughputAnswers,
  type ThroughputModel,
} from '@software-factory/contract'
import { OWNED_ELSEWHERE_KINDS } from '../kernel/throughput-limits.ts'
import type { QueueReasons } from './flow.ts'
import { type QueuedDayHours, type QueuedHours, queuedHours, queuedHoursByDay } from './queue-time.ts'

const DAY_MS = 24 * 3_600_000

const round = (value: number, decimals = 1) => Math.round(value * 10 ** decimals) / 10 ** decimals
const gib = (mib: number): string => `${round(mib / 1024)} GiB`
const hoursText = (hours: number): string => `${round(hours)} h`

/** What a queue reason is, in the reason table's words (`reasons.ts`); a kind stored before the table (an old interval) keeps its own name. */
const reasonWords = (kind: string): string =>
  isQueueKind(kind) ? (tableReasonOf({ state: 'queued', queueKind: kind })?.word ?? kind) : kind

/** A lead that did not fit the free memory is a wait for memory too: both interval kinds are one reason here. */
const reasonOf = (kind: string): string => (kind === 'memory_fit' ? 'memory' : kind)

const LEVEL = new Map<number, ThroughputAnswers['host']['level']>([
  [1, 'normal'],
  [2, 'warning'],
  [4, 'critical'],
])

/** The UTC dates `[from, to]` touches, oldest first. */
function utcDays(from: Date, to: Date): string[] {
  const days: string[] = []
  for (let t = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()); t <= to.getTime(); t += DAY_MS)
    days.push(new Date(t).toISOString().slice(0, 10))
  return days
}

/** The hours queued per reason (and the Issues that waited), and the binding reason's hours per UTC day. */
function queueByReason(
  queued: readonly QueuedHours[],
  days: readonly QueuedDayHours[],
  window: { from: Date; to: Date },
): {
  byReason: ThroughputAnswers['queue']['byReason']
  perDay: (kind: string) => ThroughputAnswers['queue']['perDay']
} {
  const total = new Map<string, { hours: number; issues: Set<string> }>()
  for (const span of queued) {
    if (span.hours <= 0) continue
    const kind = reasonOf(span.kind)
    const row = total.get(kind) ?? { hours: 0, issues: new Set<string>() }
    row.hours += span.hours
    row.issues.add(span.issue)
    total.set(kind, row)
  }
  const byReason = [...total]
    .map(([kind, r]) => ({ kind, hours: round(r.hours, 2), issues: r.issues.size }))
    .toSorted((a, b) => b.hours - a.hours || a.kind.localeCompare(b.kind))
  const perDay = (kind: string) =>
    utcDays(window.from, window.to).map((day) => {
      const hours = days
        .filter((d) => d.day === day && reasonOf(d.kind) === kind)
        .reduce((sum, d) => sum + d.hours, 0)
      return { day, hours: round(hours, 2) }
    })
  return { byReason, perDay }
}

type Findings = ThroughputModel['improvements']

/** The open improvement that costs most: still to be judged (`open`, or `shipped` waiting for its after), not one the epoch left unmeasured. */
function topFinding(findings: Findings): Findings[number] | null {
  return (
    findings
      .filter((f) => f.status === 'open' || f.status === 'shipped')
      .toSorted((a, b) => b.costMinutes - a.costMinutes || a.id.localeCompare(b.id))[0] ?? null
  )
}

export interface AnswerFacts {
  window: { from: Date; to: Date }
  pressure: { normal: number; warning: number; critical: number; unread: number }
  /** the newest host minute of the window; null with none */
  newest: { level: number | null; swapUsedPct: number | null; memoryUsedPct: number | null } | null
  tenant: { budgetMib: number; footprintMib: number; over: boolean }
  /** the tenant class's mean MiB per UTC day (complete hours only) */
  tenantDays: { day: string; mib: number }[]
  queued: readonly QueuedHours[]
  queuedDays: readonly QueuedDayHours[]
  findings: Findings
  queue: QueueReasons | null
}

/** The host answer's sentence. `waitingText` is the queue's own words for the wait (it can name a repo); null leaves them out. */
export function hostSentence(h: {
  level: ThroughputAnswers['host']['level']
  limit: boolean
  swapUsedPct: number | null
  pressuredMinutes: number
  readMinutes: number
  waiting: boolean
  waitingText: string | null
}): string {
  if (h.level === 'unread' && !h.waiting) return 'The host read no memory pressure in this window.'
  const swap = h.swapUsedPct === null ? '' : `, swap ${round(h.swapUsedPct)} % of RAM`
  const wait = h.waiting ? `; an Issue waits for memory${h.waitingText ? ` (${h.waitingText})` : ''}` : ''
  const spell =
    h.readMinutes === 0
      ? ''
      : ` ${h.pressuredMinutes} of ${h.readMinutes} minutes in this window were at warning or critical.`
  return `${h.limit ? 'Yes' : 'No'}: memory pressure is ${h.level} now${swap}${wait}.${spell}`
}

/** The cost answer's sentence for an open improvement; a caller that must not learn the project passes the redacted word. */
export const improvementSentence = (f: {
  project: string
  kpi: string
  subject: string
  costMinutes: number
}): string =>
  `The largest open improvement is ${f.project}, ${f.kpi.replaceAll('_', ' ')}${f.subject === '*' ? '' : ` of ${f.subject}`}: ${Math.round(f.costMinutes)} minutes of capacity.`

/** The three answers from the window's facts. Pure: the page and the retro say the same words. */
export function answersOf(facts: AnswerFacts): ThroughputAnswers {
  const { pressure, newest } = facts
  const level = newest?.level == null ? 'unread' : (LEVEL.get(newest.level) ?? 'unread')
  const pressured = pressure.warning + pressure.critical
  const read = pressure.normal + pressured
  const waiting = [...(facts.queue?.values() ?? [])].find((r) => r.kind === 'memory') ?? null
  const limit = level === 'warning' || level === 'critical' || waiting !== null
  const hostSentenceText = hostSentence({
    level,
    limit,
    swapUsedPct: newest?.swapUsedPct ?? null,
    pressuredMinutes: pressured,
    readMinutes: read,
    waiting: waiting !== null,
    waitingText: waiting?.message ?? null,
  })

  const counted = (row: { kind: string }) => !(OWNED_ELSEWHERE_KINDS as readonly string[]).includes(row.kind)
  const { byReason, perDay } = queueByReason(
    facts.queued.filter(counted),
    facts.queuedDays.filter(counted),
    facts.window,
  )
  const top = byReason[0] ?? null
  const binding = top ? { kind: top.kind, hours: top.hours, issues: top.issues } : null
  const queueSentence = binding
    ? `Queued Issues wait longest for this reason, ${reasonWords(binding.kind)}: ${hoursText(binding.hours)} across ${binding.issues} ${binding.issues === 1 ? 'Issue' : 'Issues'}.`
    : 'No Issue waited for a cost of the factory in this window.'

  const over = facts.tenant.footprintMib - facts.tenant.budgetMib
  const finding = topFinding(facts.findings)
  const cost: ThroughputAnswers['cost'] = facts.tenant.over
    ? {
        kind: 'tenant',
        sentence: `Standing tenants hold ${gib(facts.tenant.footprintMib)} on average against a ${gib(facts.tenant.budgetMib)} budget: ${gib(over)} over.`,
        figure: over,
        unit: 'MiB',
        perDay: facts.tenantDays,
        budgetMib: facts.tenant.budgetMib,
        finding: null,
      }
    : finding
      ? {
          kind: 'improvement',
          sentence: improvementSentence(finding),
          figure: finding.costMinutes,
          unit: 'minutes',
          perDay: [],
          budgetMib: facts.tenant.budgetMib,
          finding: {
            id: finding.id,
            project: finding.project,
            kpi: finding.kpi,
            subject: finding.subject,
            before: finding.before,
            target: finding.target,
            after: finding.after,
            unit: finding.unit,
            issue: finding.issue,
          },
        }
      : {
          kind: 'none',
          sentence: `Nothing open costs more than its target; tenants hold ${gib(facts.tenant.footprintMib)} of a ${gib(facts.tenant.budgetMib)} budget.`,
          figure: null,
          unit: null,
          perDay: facts.tenantDays,
          budgetMib: facts.tenant.budgetMib,
          finding: null,
        }

  return {
    host: {
      limit,
      level,
      sentence: hostSentenceText,
      swapUsedPct: newest?.swapUsedPct ?? null,
      memoryUsedPct: newest?.memoryUsedPct ?? null,
      pressuredMinutes: pressured,
      readMinutes: read,
      waitingFor: waiting?.message ?? null,
    },
    queue: {
      sentence: queueSentence,
      binding,
      perDay: binding ? perDay(binding.kind) : [],
      byReason,
    },
    cost,
  }
}

const Newest = z.object({
  level: z.coerce.number().nullable(),
  swap: z.coerce.number().nullable(),
  memory: z.coerce.number().nullable(),
})
const DayRow = z.object({ day: z.string(), hours: z.coerce.number(), mib_minutes: z.coerce.number() })

/** What the answers read besides the model's own figures: the newest host minute, the queue time and the tenant class per day. */
export async function readAnswerFacts(
  tx: SQL,
  window: { from: Date; to: Date },
): Promise<Pick<AnswerFacts, 'newest' | 'queued' | 'queuedDays' | 'tenantDays'>> {
  const { from, to } = window
  const [newestRow] = await tx`
    SELECT pressure_level AS level, factory.share_pct(swap_used_bytes, ram_bytes) AS swap,
      factory.share_pct(memory_used_bytes, ram_bytes) AS memory
    FROM factory.host_samples WHERE at >= ${from} AND at < ${to} ORDER BY at DESC LIMIT 1`
  const dayRows: unknown[] = await tx`
    SELECT to_char(hour AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(DISTINCT hour) AS hours,
      coalesce(sum(mib_minutes) FILTER (WHERE class = 'tenant'), 0)::float8 AS mib_minutes
    FROM factory.host_class_hours WHERE hour >= ${from} AND hour + interval '1 hour' <= ${to} GROUP BY 1 ORDER BY 1`
  const newest = newestRow ? Newest.parse(newestRow) : null
  return {
    newest: newest && { level: newest.level, swapUsedPct: newest.swap, memoryUsedPct: newest.memory },
    queued: await queuedHours(tx, window),
    queuedDays: await queuedHoursByDay(tx, window),
    tenantDays: dayRows
      .map((raw) => DayRow.parse(raw))
      .map((r) => ({ day: r.day, mib: r.hours === 0 ? 0 : Math.round(r.mib_minutes / (r.hours * 60)) })),
  }
}
