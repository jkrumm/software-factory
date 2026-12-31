import { ACT_KINDS, CHANGE_WORDS, type ChangeAsk, ChangeValue, type ChangeView } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { wordOfAct, wordOfFinding } from '../kernel/machine-change.ts'
import { boundedRead } from './bounded.ts'
const TIMEOUT_MS = 5_000

const ActRow = z.object({
  id: z.coerce.number().int(),
  key: z.string(),
  at: z.date(),
  what: z.string(),
  project: z.string().nullable(),
  issue_id: z.string().nullable(),
  ref: z.string().nullable(),
  by: z.string(),
  figure: z.string(),
  limit_kind: z.string().nullable(),
  before: ChangeValue.nullable(),
  after: ChangeValue.nullable(),
  verdict: z.enum(CHANGE_WORDS).nullable(),
  judged_at: z.date().nullable(),
  source: z.string().nullable(),
  first_verdict: z.enum(CHANGE_WORDS).nullable(),
  first_after: ChangeValue.nullable(),
  first_judged_at: z.date().nullable(),
  kind: z.enum(ACT_KINDS),
  ended_at: z.date().nullable(),
})

const FindingRow = z.object({
  issue_id: z.string(),
  key: z.string(),
  filed_at: z.date(),
  title: z.string().nullable(),
  repo: z.string(),
  class: z.string(),
  unit: z.string().nullable(),
  figure: z.coerce.number().nullable(),
  measured: z.coerce.number().nullable(),
  measured_at: z.date().nullable(),
  verdict: z.enum(['moved', 'flat', 'worse', 'unmeasured']).nullable(),
  signal_id: z.string().nullable(),
})

const figureOf = (value: number | null, unit: string | null): ChangeValue | null =>
  value === null ? null : { text: unit === null ? String(value) : `${value} ${unit}`, value, unit }

/**
 * The changes to the machine of the days before `now`, newest first: the acts written by hand and the throughput loop's
 * findings (two tables, one read; the loop's record is not copied), each in one of the six words. An order has no
 * figure to judge; a finding is a tuning.
 */
export async function readMachineChanges(
  sql: SQL,
  options: { now: Date; days: number; kind: ChangeAsk },
): Promise<ChangeView[]> {
  const { kind } = options
  const from = new Date(options.now.getTime() - options.days * 86_400_000)
  const [acts, findings]: [unknown[], unknown[]] = await boundedRead(sql, TIMEOUT_MS, async (tx) => [
    await tx`
      SELECT * FROM factory.machine_changes
      WHERE at >= ${from} AND at <= ${options.now} AND (${kind} = 'all' OR kind = ${kind})`,
    await tx`
      SELECT lf.issue_id, lf.key, lf.filed_at, f.payload->>'title' AS title, lf.repo, lf.class, lf.unit, lf.figure,
        lf.measured, lf.measured_at, lf.verdict, lf.signal_id
      FROM factory.loop_findings lf
      LEFT JOIN factory.issue_events f ON f.issue_id = lf.issue_id AND f.kind = 'filed' AND f.version = 1
      WHERE lf.loop = 'throughput' AND lf.filed_at >= ${from} AND lf.filed_at <= ${options.now} AND ${kind} <> 'order'`,
  ])
  const byHand = z
    .array(ActRow)
    .parse(acts)
    .map((row): ChangeView => ({
      origin: 'hand',
      id: row.id,
      key: row.key,
      at: row.at.toISOString(),
      what: row.what,
      project: row.project,
      issue: row.issue_id,
      ref: row.ref,
      by: row.by,
      figure: row.figure,
      limit: row.limit_kind,
      before: row.before,
      after: row.after,
      verdict: wordOfAct({ verdict: row.verdict, at: row.at, kind: row.kind }, options.now),
      kind: row.kind,
      endedAt: row.ended_at?.toISOString() ?? null,
      judgedAt: row.judged_at?.toISOString() ?? null,
      source: row.source,
      first:
        row.first_verdict === null || row.first_judged_at === null
          ? null
          : { verdict: row.first_verdict, after: row.first_after, judgedAt: row.first_judged_at.toISOString() },
    }))
  const byLoop = z
    .array(FindingRow)
    .parse(findings)
    .map((row): ChangeView => ({
      origin: 'loop',
      id: null,
      key: row.key,
      at: row.filed_at.toISOString(),
      what: row.title ?? row.key,
      project: row.repo,
      issue: row.issue_id,
      ref: row.signal_id,
      by: 'throughput loop',
      figure: row.class,
      limit: null,
      before: figureOf(row.figure, row.unit),
      after: figureOf(row.measured, row.unit),
      verdict: wordOfFinding(row.verdict),
      kind: 'tuning',
      endedAt: null,
      judgedAt: row.verdict === null ? null : (row.measured_at?.toISOString() ?? null),
      source: null,
      first: null,
    }))
  return [...byHand, ...byLoop].toSorted((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key))
}
