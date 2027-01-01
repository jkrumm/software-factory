import { whenWords } from '@software-factory/contract'
import type { FrictionModel, JudgmentsModel, SignalRequest } from '@software-factory/contract'
import {
  RETRO_EVERY_MS,
  RETRO_TITLE,
  RETRO_WINDOW_DAYS,
  type UnfiguredFinding,
  UNFIGURED_DAYS,
  type RetroOutcomes,
  retroText,
} from '../../domains/improve/retro.ts'
import {
  clockTrigger,
  hasIssueRefs,
  errandsRepeated,
  judgesOverruled,
  type KpiReading,
  kpisOffTarget,
  type Pattern,
  type PassTrigger,
  patternsOver,
  readingLine,
  type RefusalRecency,
  volumeDue,
} from '../../domains/improve/friction.ts'
import { groupKeyOf } from '../../domains/errands/match.ts'
import { errandGroups, type ReachedErrand } from '../../domains/improve/errand-repeats.ts'
import { oneRaisePerRequest } from '../../kernel/errand-raises.ts'
import type { FrictionPassRecord } from '../../domains/improve/ports.ts'
import type { LoopReads, LoopStore } from './stores.ts'
import type { LoopFinding, Triaged } from '../../domains/intake/model.ts'
import type { Clock } from '../../kernel/clock.ts'
import type { IdSource } from '../../kernel/ids.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import type { IntakeError } from '../intake.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { findingKeyOf } from '../../domains/intake/rules.ts'
import { finderOf } from '../../domains/improve/finders.ts'
import { filedAgain, READ_AFTER_DAYS } from '../../domains/improve/ledger.ts'
import { settleClosed } from './ledger.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

const DAY_MS = 86_400_000

/** The repo that carries the factory's own findings, and who files them. */
const FRICTION_REPO = 'software-factory'
const FRICTION_SOURCE = `agent:${FRICTION_REPO}`
const RETRO_FINDING: LoopFinding = { loop: 'friction', class: 'retro', subject: 'retro' }

/** Where intake records the retro signal's Issue (its source and finding key): what `FrictionDeps.retroFiledAt` reads. */
export const RETRO_SUBJECT = { source: FRICTION_SOURCE, subject: findingKeyOf(RETRO_FINDING, FRICTION_REPO) }

export interface FrictionDeps {
  uow: UnitOfWork<{ loops: LoopStore; loopReads: LoopReads }>
  clock: Clock
  ids: IdSource
  /** the counts of the last `FRICTION_WINDOW_DAYS` days ending at `now` (`read/friction.ts`, bound in `main.ts`) */
  friction(now: Date): Promise<FrictionModel>
  /** the KPIs over the pass's window (the one `friction` read), with their parts */
  kpis(window: { from: Date; to: Date }): Promise<KpiReading[]>
  /** what became of each judge's answers over the last `THRESHOLDS.judges.windowDays` days ending at `now` (`read/judgments.ts`) */
  judgments(now: Date): Promise<JudgmentsModel>
  /** the Errands that reached the owner in the last `ERRAND_REPEAT_DAYS` days to `now` (`read/errand-repeats.ts`) */
  errands(now: Date): Promise<ReachedErrand[]>
  /** the newest refusal of each `api_refused` count of the same window (`read/friction.ts`): a refusal that stopped is no finding */
  refusalsNewest(now: Date): Promise<Map<string, Date>>
  /** the most recent Issue refs behind the counts of these keys, for the same window */
  evidence(now: Date, keys: string[]): Promise<Record<string, string[]>>
  /** Issues closed from `since` to `now`: what the volume trigger counts */
  closedSince(since: Date, now: Date): Promise<number>
  /** when the retro signal was last filed as a new Issue (`read/retro-outcomes.ts`), null when never */
  retroFiledAt(): Promise<Date | null>
  /** what the retro's findings of the last `days` days led to (`read/retro-outcomes.ts`) */
  retroOutcomes(now: Date, days: number): Promise<RetroOutcomes>
  /** the figures a retro finding names, read again now (`readRetro` and `figureOf`); a key with no number gives null. Built only when a closed retro finding is due. */
  retroFigures(now: Date, days: number): Promise<(key: string) => number | null>
  /** intake's entry for a loop (`intake.api.file` with the finding): the finding's key decides a repeat, never its words */
  file(body: SignalRequest, finding: LoopFinding): Promise<Result<Triaged, IntakeError>>
}

/** `retro`: what filing the retro Issue came to, in words; `reading`: the findings that wait for it (they have no row in the record). */
export type FrictionPass =
  | { due: false; lastAt: Date }
  | { due: true; trigger: PassTrigger; record: FrictionPassRecord; retro: string; reading: number }

const reasonOf = (error: IntakeError): string => ('detail' in error ? `${error.kind}: ${error.detail}` : error.kind)

/**
 * One tick of the friction loop (no model): when no pass was recorded in the last day, or 200 Issues closed since the last
 * one (whichever comes first), count the last week's waste and record the pass. The pass files no finding of its own: the
 * patterns, KPIs off target, judges and Errand repeats over their line are the retro's reading list, and the retro Issue is
 * filed once in 7 days with that list. Intake's finding key turns a replayed filing into a note on the open Issue.
 */
export async function frictionPass(deps: FrictionDeps): Promise<Result<FrictionPass, PortError>> {
  const now = deps.clock.now()
  const last = await deps.uow.run(async ({ loops }) => ok(await loops.lastFrictionPassAt()))
  if (!last.ok) return last
  let trigger = clockTrigger(last.value, now)
  if (trigger === null && last.value) {
    try {
      if (volumeDue(await deps.closedSince(last.value, now))) trigger = 'volume'
    } catch (error) {
      return err(portError('unreadable', `the closed Issues could not be counted: ${String(error).slice(0, 300)}`))
    }
  }
  if (trigger === null) return ok({ due: false, lastAt: last.value ?? now })

  let model: FrictionModel
  let evidence: Record<string, string[]>
  let kpis: KpiReading[] = []
  let kpiFailure: string | null = null
  let judgments: JudgmentsModel | null = null
  let judgeFailure: string | null = null
  let reached: ReachedErrand[] = []
  let errandFailure: string | null = null
  let refusalFailure: string | null = null
  let recency: RefusalRecency = { now, newest: new Map() }
  let reading: Pattern[] = []
  let retroStatus: RetroDue = { due: false, line: '' }
  try {
    model = await deps.friction(now)
    try {
      kpis = await deps.kpis({ from: new Date(model.window.from), to: new Date(model.window.to) })
    } catch (error) {
      // the KPIs are one input of the pass: a failed read is named in the record, the counts are still judged
      kpiFailure = `the KPIs could not be read: ${String(error).slice(0, 250)}`
    }
    try {
      judgments = await deps.judgments(now)
    } catch (error) {
      judgeFailure = `the judge ledger could not be read: ${String(error).slice(0, 250)}`
    }
    try {
      reached = await deps.errands(now)
    } catch (error) {
      errandFailure = `the Errands could not be read: ${String(error).slice(0, 250)}`
    }
    // An api_refused pattern is judged only on a refusal the read found recent: with the read failed, none is listed, and every
    // other pattern is judged as before.
    try {
      recency = { now, newest: await deps.refusalsNewest(now) }
    } catch (error) {
      refusalFailure = `the refusal times could not be read: ${String(error).slice(0, 250)}`
    }
    // A KPI off its target leads the reading list (it is the figure the owner set a line for), then the judges, the Errand
    // repeats and the counts: the retro lead reads all of them.
    reading = [
      ...kpisOffTarget(kpis, { whole: model.since === null }),
      ...(judgments ? judgesOverruled(judgments) : []),
      ...errandsRepeated(errandGroups(oneRaisePerRequest(reached), now, groupKeyOf)),
      ...patternsOver(model.counts, model.closed, recency),
    ]
    retroStatus = await retroDue(deps, now)
    const wanted = retroStatus.due ? reading.filter(hasIssueRefs).map((pattern) => pattern.key) : []
    evidence = wanted.length > 0 ? await deps.evidence(now, wanted) : {}
  } catch (error) {
    return err(portError('unreadable', `the friction counts could not be read: ${String(error).slice(0, 300)}`))
  }

  const judged = await settleRetro(deps, now)
  if (!judged.ok) return judged
  const record: FrictionPassRecord = {
    id: deps.ids.next('friction'),
    at: now,
    windowFrom: new Date(model.window.from),
    windowTo: new Date(model.window.to),
    issues: model.issues,
    filed: [],
    overBudget: [],
    failed: [
      ...(kpiFailure === null ? [] : [{ key: 'kpi', reason: kpiFailure }]),
      ...(judgeFailure === null ? [] : [{ key: 'judge', reason: judgeFailure }]),
      ...(errandFailure === null ? [] : [{ key: 'errand', reason: errandFailure }]),
      ...(refusalFailure === null ? [] : [{ key: 'refusals', reason: refusalFailure }]),
      ...(judged.value === null ? [] : [{ key: 'retro-figures', reason: judged.value }]),
    ],
  }
  const retro = retroStatus.due
    ? await fileRetro(deps, { to: model.window.to, now, reading, evidence })
    : retroStatus.line

  const recorded = await deps.uow.run(async ({ loops }) => {
    await loops.recordFrictionPass(record)
    return ok(undefined)
  })
  if (!recorded.ok) return recorded
  return ok({ due: true, trigger, record, retro, reading: reading.length })
}

/** \`line\`: the pass line when no retro is filed this pass. */
type RetroDue = { due: true } | { due: false; line: string }

/** The retro is due when none was filed in the last 7 days; a last filing that cannot be read is named and nothing is filed. */
async function retroDue(deps: FrictionDeps, now: Date): Promise<RetroDue> {
  let lastFiled: Date | null
  try {
    lastFiled = await deps.retroFiledAt()
  } catch (error) {
    return { due: false, line: `not filed: the last retro could not be read: ${String(error).slice(0, 200)}` }
  }
  if (lastFiled && now.getTime() - lastFiled.getTime() < RETRO_EVERY_MS)
    return { due: false, line: `not due (filed ${whenWords(lastFiled)})` }
  return { due: true }
}

/**
 * The retro: one signal on this repo whose lead reviews the week (`domains/improve/retro.ts`) and files what the reading
 * list calls for. A failure is named in the pass line and never stops the pass. A replay is intake's finding key: an amend of
 * the open retro Issue, or a drop while one closed lately.
 */
async function fileRetro(
  deps: FrictionDeps,
  input: { to: string; now: Date; reading: readonly Pattern[]; evidence: Record<string, string[]> },
): Promise<string> {
  let previous: RetroOutcomes | null = null
  try {
    previous = await deps.retroOutcomes(input.now, RETRO_WINDOW_DAYS)
  } catch {
    // the line about the earlier retros is a convenience: a failed read never keeps the retro from being filed
  }
  const since = new Date(input.now.getTime() - UNFIGURED_DAYS * DAY_MS)
  // a failed read is said in the text (null), never taken as "none"
  let unfigured: UnfiguredFinding[] | null = null
  try {
    const read = await deps.uow.run(async ({ loopReads }) => ok(await loopReads.unfiguredFindings('retro', since)))
    if (read.ok) unfigured = read.value
  } catch {
    // stays null
  }
  const filed = await deps.file(
    {
      from: FRICTION_SOURCE,
      kind: 'request',
      title: RETRO_TITLE,
      text: retroText({
        to: input.to,
        days: RETRO_WINDOW_DAYS,
        previous,
        unfigured,
        reading: input.reading.map((pattern) => readingLine(pattern, input.evidence[pattern.key] ?? [])),
      }),
      repo: FRICTION_REPO,
      probe: false,
    },
    RETRO_FINDING,
  )
  if (!filed.ok) return `not filed: ${reasonOf(filed.error).slice(0, 200)}`
  return `${filed.value.outcome} (${filed.value.detail})`
}

/**
 * Judges the retro's closed findings that have no verdict yet against the figure each names now, and one without a figure by
 * whether it was filed again (`filedAgain`). The figures are read only
 * when one is due (the read is the whole retro model); one that cannot be read leaves the findings waiting for the next pass,
 * and is returned as the line the pass record names.
 */
async function settleRetro(deps: FrictionDeps, now: Date): Promise<Result<string | null, PortError>> {
  const read = await deps.uow.run(async ({ loopReads }) =>
    ok({ rows: await loopReads.closedFindings('retro'), classes: await loopReads.classIssues('retro') }),
  )
  if (!read.ok) return read
  const { rows, classes } = read.value
  const waiting = rows.some(
    (row) =>
      row.verdict === null &&
      row.figure !== null &&
      row.outcome !== 'dropped' &&
      row.outcome !== 'cancelled' &&
      now.getTime() >= row.closedAt.getTime() + READ_AFTER_DAYS.retro * DAY_MS,
  )
  let figures: ((key: string) => number | null) | null = null
  let failure: string | null = null
  if (waiting) {
    try {
      figures = await deps.retroFigures(now, RETRO_WINDOW_DAYS)
    } catch (error) {
      failure = `the retro figures could not be read: ${String(error).slice(0, 250)}`
    }
  }
  const settled = await settleClosed(deps, {
    loop: 'retro',
    now,
    // the figure's key is the whole subject (`act:needs_him`), else its first segment, the finder; a failed read waits for the next pass
    read: (row) => (figures === null ? undefined : (figures(row.key) ?? figures(finderOf('retro', row.key)))),
    again: (row) => filedAgain(row, classes, { needsLater: true, now }),
  })
  return settled.ok ? ok(failure) : settled
}

export const frictionSummary = (pass: FrictionPass): string => {
  if (!pass.due) return `not due (last pass ${whenWords(pass.lastAt)})`
  const { record } = pass
  const parts = [`${pass.trigger} pass: reading list ${pass.reading}`, `retro ${pass.retro}`]
  if (record.failed.length > 0) {
    parts.push(`failed: ${record.failed.map((f) => `${f.key} (${f.reason})`).join('; ')}`)
  }
  return parts.join('; ')
}

/** The friction loop: its cadence, whether a change kicks it, and its limit for one pass. */
export const FRICTION_LOOP = declareLoop({
  name: 'friction',
  fixedMs: 15 * 60_000,
})

/**
 * Deterministic: the week's counts and the Errand repeats, handed to the retro as its reading list. Due once a day or after
 * 200 closed Issues, read from the table; asked every 15 minutes. The retro is filed once a week.
 */
export const frictionLoop = (wiring: LoopWiring, deps: FrictionDeps): LoopSpec =>
  passLoop(wiring, {
    loop: FRICTION_LOOP,
    pass: () => frictionPass(deps),
    problems: (pass) => (pass.due ? pass.record.failed.map((f) => `${f.key}: ${f.reason}`) : null),
    summary: frictionSummary,
  })
