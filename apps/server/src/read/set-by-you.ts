import type { SQL } from 'bun'
import * as z from 'zod'
import { hisHold, PLAN_EVENT_KINDS, planStatus } from '../kernel/plan-status.ts'
import type { TimedSetting } from '../kernel/until.ts'
import { drainLapsed, isPaused, queueSwitchWords, type SetByYou, whenWords } from '@software-factory/contract'
import { liftOf, REDACTED_DO_THIS } from './do-this.ts'
import { plain } from './words.ts'
import { isWorkRepo, type OpenProject, REDACTED_SUMMARY, REDACTED_TITLE } from './work.ts'
import { shortOf } from './short-name.ts'

/** A setting with the scope the redaction needs; the scope never leaves the server. */
export type ScopedSetting = Omit<SetByYou, 'redacted'> & { work: boolean }

const SwitchRow = z.object({
  project: z.string(),
  state: z.literal('drain'),
  set_at: z.date(),
  set_by: z.enum(['owner', 'orchestrator', 'owner:hermes']).nullable(),
  reason: z.string().nullable(),
  until: z.date().nullable(),
  paused: z.boolean(),
})
const PlanEventRow = z.object({
  plan_id: z.string(),
  kind: z.enum(PLAN_EVENT_KINDS),
  actor: z.string(),
  reason: z.string().nullable(),
})
const PauseRow = z.object({
  id: z.string(),
  repo: z.string(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  detail: z.string().nullable(),
  until: z.string().nullable(),
  began: z.date(),
})

/**
 * A project's drain lets an incident through, unless the whole queue is drained too (its row has no project: `WHOLE_QUEUE`,
 * ''): then the queue's drain refuses it and so does the project's.
 */
const switchWords = (row: z.infer<typeof SwitchRow> & { lapsed: boolean }, wholeDrained: boolean): string =>
  row.lapsed
    ? 'Its end has passed: it holds nothing now.'
    : isPaused(row)
      ? 'Nothing starts here but security fixes until you set it to run.'
      : row.project !== '' && !wholeDrained
        ? 'No new lead starts here, except an incident, until you set it to run.'
        : 'No new lead starts here until you set it to run.'

/** Since when, by whom and why, then what the switch does. */
const switchSummary = (row: z.infer<typeof SwitchRow> & { lapsed: boolean }, wholeDrained: boolean): string => {
  const words = queueSwitchWords({
    setAt: row.set_at.toISOString(),
    setBy: row.set_by,
    reason: row.reason,
    until: row.until?.toISOString() ?? null,
    lapsed: row.lapsed,
  })
  // over the reason's own bound (`QUEUE_REASON_MAX`) with the words before it: the row shows it whole
  const who = plain(`${words.charAt(0).toUpperCase()}${words.slice(1)}`, 600)
  return `${who}${who.endsWith('…') ? '' : '.'} ${switchWords(row, wholeDrained)}`
}

/** Over a row's newest wait `e.wait`: a chat's agent set it on its own, so it is nothing the owner set. */
const agentOwnPause = (sql: SQL) =>
  sql`COALESCE(e.wait->>'by', '') <> '' AND e.wait->>'detail' !~ '^message [1-9][0-9]*: '`

const IdRow = z.object({ id: z.string() })

/** The Issues a chat's agent paused on its own: their pause is not one of the owner's. */
export async function readAgentPauses(sql: SQL): Promise<ReadonlySet<string>> {
  const rows: unknown[] = await sql`
    SELECT i.id FROM factory.issues i
    JOIN LATERAL (
      SELECT x.wait FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
    ) e ON true
    WHERE i.state = 'waiting' AND i.wait_reason = 'paused' AND ${agentOwnPause(sql)}`
  return new Set(rows.map((raw) => IdRow.parse(raw).id))
}

/** The plans whose pause is a chat agent's own: no text says the owner set it. */
export async function readAgentPausedPlans(sql: SQL): Promise<ReadonlySet<string>> {
  const rows: unknown[] = await sql`
    SELECT plan_id, kind, actor, reason FROM factory.plan_events WHERE kind <> 'ranked' ORDER BY id`
  const byPlan = Map.groupBy(
    rows.map((raw) => PlanEventRow.parse(raw)),
    (row) => row.plan_id,
  )
  const own = [...byPlan].filter(([, events]) => planStatus(events) === 'paused' && hisHold(events) === null)
  return new Set(own.map(([plan]) => plan))
}

/**
 * What the owner set himself and the factory keeps to: each project whose switch is not run (the whole queue's has no
 * project), then each Issue he paused, the oldest first in each, then each setting with an end that has not passed
 * (`timed`, from the env file). It is shown, never counted and never paged. A paused Issue's pause is his verb
 * (`issue pause`, or his orchestrator's for him). Read-only SQL.
 */
export async function readSetByYou(
  sql: SQL,
  open: readonly OpenProject[],
  now: Date,
  timed: readonly TimedSetting[] = [],
): Promise<ScopedSetting[]> {
  const switches: unknown[] = await sql`
    SELECT project, state, set_at, set_by, reason, until, paused FROM factory.capacity_queue_states
    WHERE state <> 'run' ORDER BY set_at, project`
  const pauses: unknown[] = await sql`
    SELECT i.id, i.repo, i.name, f.payload->>'title' AS title, e.wait->>'detail' AS detail, e.wait->>'until' AS until, s.at AS began
    FROM factory.issues i
    JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    JOIN LATERAL (
      SELECT x.wait FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
    ) e ON true
    JOIN factory.issue_events s ON s.issue_id = i.id AND s.result = 'applied' AND s.version = (e.wait->>'since')::int
    WHERE i.state = 'waiting' AND i.wait_reason = 'paused' AND NOT (${agentOwnPause(sql)})
    ORDER BY s.at, i.id`
  const rows = switches.map((raw) => SwitchRow.parse(raw)).map((row) => ({ ...row, lapsed: drainLapsed(row, now) }))
  // a lapsed drain is listed (with its end) but holds nothing, so it does not make the incident exception moot
  const wholeDrained = rows.some((row) => row.project === '' && !row.lapsed)
  return [
    ...rows.map((row): ScopedSetting => {
      const repo = row.project === '' ? null : row.project
      const until = row.until?.toISOString() ?? null
      return {
        kind: 'switch',
        id: `switch:${row.project}`,
        repo,
        issue: null,
        state: row.state,
        title:
          repo === null
            ? `The whole queue is set to ${row.state}`
            : plain(`${repo} is ${isPaused(row) ? 'paused' : `set to ${row.state}`}`, 120),
        summary: switchSummary(row, wholeDrained),
        since: row.set_at.toISOString(),
        until,
        doThis: liftOf({ kind: 'switch', repo, issue: null, until }, row.lapsed),
        work: repo !== null && isWorkRepo(repo, open),
      }
    }),
    ...pauses.map((raw): ScopedSetting => {
      const row = PauseRow.parse(raw)
      const until = row.until === null ? null : new Date(row.until).toISOString()
      return {
        kind: 'pause',
        id: row.id,
        repo: row.repo,
        issue: row.id,
        state: null,
        title: plain(row.title ?? 'A paused Issue', 512),
        short: shortOf(row.name, row.title ?? 'A paused Issue', row.repo),
        // why he paused it, whole: the row on Yours is where it is read
        summary: plain(row.detail ?? '', 4000),
        since: row.began.toISOString(),
        until,
        doThis: liftOf({ kind: 'pause', repo: row.repo, issue: row.id, until }, false),
        work: isWorkRepo(row.repo, open),
      }
    }),
    ...timed
      .filter((setting) => now < setting.until)
      .map((setting): ScopedSetting => {
        const until = setting.until.toISOString()
        return {
          kind: 'setting',
          id: `setting:${setting.name}`,
          repo: null,
          issue: null,
          state: null,
          title: plain(`${setting.holds} until ${whenWords(until)}`, 120),
          summary: plain(
            `${setting.name}=${setting.value} until ${whenWords(until)}, from the factory's env file.`,
            240,
          ),
          since: null,
          until,
          doThis: liftOf({ kind: 'setting', repo: null, issue: null, until }, false),
          work: false,
        }
      }),
  ]
}

/**
 * The settings as the contract has them. For the read token a work project's switch is left out (its name is its words, as
 * in `read overview`) and a work repo's paused Issue loses its title and reason.
 */
export function settingsModel(settings: readonly ScopedSetting[], options: { redact: boolean }): SetByYou[] {
  return settings.flatMap(({ work, ...setting }): SetByYou[] => {
    const hide = options.redact && work
    if (hide && setting.kind === 'switch') return []
    // his own words, as a Decision's: the read token never sees a standing word
    if (options.redact && setting.kind === 'permission') return []
    return [
      {
        ...setting,
        title: hide ? REDACTED_TITLE : setting.title,
        ...(hide && setting.short !== undefined ? { short: REDACTED_TITLE } : {}),
        summary: hide ? REDACTED_SUMMARY : setting.summary,
        doThis: hide ? REDACTED_DO_THIS : setting.doThis,
        redacted: hide,
      },
    ]
  })
}
