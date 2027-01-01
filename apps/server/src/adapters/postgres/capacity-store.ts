import { isDeepStrictEqual } from 'node:util'
import type { SQL } from 'bun'
import * as z from 'zod'
import { PLACES_MERGES, TURN_MIN_MINUTES } from '../../domains/capacity/places.ts'
import { AwayRecord, drainLapsed, isPaused } from '@software-factory/contract'
import type { AccountReading } from '../../domains/capacity/accounts.ts'
import { type Away, type AwayLog, awayFromRecord, awayToRecord } from '../../domains/capacity/away.ts'
import { type Claim, RESTING_AFTER_MS } from '../../domains/capacity/claims.ts'
import type { PeakRun } from '../../domains/capacity/costs.ts'
import { EVERY_PROJECT } from '../../domains/capacity/places-override.ts'
import type { NextEntry } from '../../domains/capacity/queue-next.ts'
import { BASELINE_WINDOW_MS } from '../../kernel/remote-pressure.ts'
import type { Assignment, CapacityStore, HostSampleFact, WorktreeSizes } from '../../domains/capacity/ports.ts'
import type { AimState, LeadAim } from '../../domains/capacity/slot-aim.ts'
import { QUEUE_STATES, type QueueStates, WHOLE_QUEUE } from '../../domains/capacity/queue-state.ts'
import { type SlotRow, WAIT_KINDS } from '../../domains/capacity/slots.ts'
import { type IssueId, issueId } from '../../kernel/ids.ts'
import { LEGACY_HOST, MINI } from '../../kernel/step-hosts.ts'
import { LOCKS } from './locks.ts'
import { storeTestResults } from './test-results.ts'

/** The driver hands jsonb back as text; a parsed value passes. */
const parsed = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

const OwnerActorWord = z.enum(['owner', 'orchestrator', 'owner:hermes'])
const StepShareSqlRow = z.object({
  repo: z.string(),
  host: z.string().nullable(),
  cpu_seconds: z.number(),
  runs: z.number(),
})

const AwayRow = z.object({
  from_at: z.date(),
  until_at: z.date(),
  reach: z.enum(['letter', 'none']),
  work_repos: z.enum(['park', 'run']),
  frozen: z.unknown(),
  credit_cap_usd: z.number().nullable(),
  credit_baseline_usd: z.number().nullable(),
  signed: z.unknown(),
  letter_tz: z.string(),
  set_by: OwnerActorWord,
  set_at: z.date(),
  reason: z.string().nullable(),
  ended_at: z.date().nullable(),
  ended_by: OwnerActorWord.nullable(),
})
const AwayLogRow = z.object({
  at: z.date(),
  kind: z.enum(['set', 'end', 'drain', 'lift']),
  by: OwnerActorWord,
  record: z.unknown(),
  projects: z.unknown(),
})
const words = z.array(z.string())

const awayOf = (r: z.infer<typeof AwayRow>): Away => ({
  from: r.from_at,
  until: r.until_at,
  reach: r.reach,
  workRepos: r.work_repos,
  freeze: words.parse(parsed(r.frozen)),
  creditCapUsd: r.credit_cap_usd,
  creditBaselineUsd: r.credit_baseline_usd,
  signed: words.parse(parsed(r.signed)),
  letterTz: r.letter_tz,
  setBy: r.set_by,
  setAt: r.set_at,
  reason: r.reason,
  endedAt: r.ended_at,
  endedBy: r.ended_by,
})

const idOf = (text: string): IssueId => issueId(Number(text.slice('issue_'.length)))

const ReadingRow = z.object({
  account: z.string(),
  read_at: z.date(),
  sampled_at: z.date().nullable(),
  enabled: z.boolean(),
  auth_ok: z.boolean(),
  five_hour_used: z.number().nullable(),
  weekly_used: z.number().nullable(),
  five_hour_resets_at: z.date().nullable(),
  weekly_resets_at: z.date().nullable(),
  exhausted_until: z.date().nullable(),
  bulk_open: z.boolean(),
  bulk_position: z.number().int().nullable(),
  bulk_reason: z.string().nullable(),
  closed_why: z.string().nullable(),
  opens_at: z.date().nullable(),
  wall_reset_at: z.date().nullable(),
  /** a lead's turn ended on a 401 and the owner's login Errand is still open */
  auth_marked: z.boolean(),
})

const WorktreeRow = z.object({ worktree_path: z.string() })

const ClaimRow = z.object({
  issue_id: z.string(),
  repo: z.string(),
  urgent: z.boolean(),
  account: z.string().nullable(),
  taken_at: z.date(),
  lent: z.boolean(),
  host: z.string().nullable(),
})

const AssignmentRow = z.object({
  issue_id: z.string(),
  attempt: z.number().int(),
  account: z.string(),
  repo: z.string(),
  assigned_at: z.date(),
  host: z.string().nullable(),
})

const SlotDbRow = z.object({
  id: z.string(),
  name: z.string(),
  requested_at: z.date(),
  seen_at: z.date(),
  slot: z.number().int().nullable(),
  leased_until: z.date().nullable(),
  granted_at: z.date().nullable(),
  run_ms: z.number().int().nullable(),
  rss_mib: z.number().int().nullable(),
  peak_rss_mib: z.number().int().nullable(),
  why: z.string().nullable(),
  cwd: z.string().nullable(),
  passed_at: z.date().nullable(),
  window_step: z.boolean(),
  short_step: z.boolean(),
  may_leave: z.boolean(),
  passed_by: z.string().nullable(),
  why_kind: z.enum(WAIT_KINDS).nullable(),
  // the driver hands jsonb back as text
  wait_split: z.preprocess(
    (v) => (typeof v === 'string' ? JSON.parse(v) : v),
    z.partialRecord(z.enum(WAIT_KINDS), z.number()),
  ),
  host: z.string().nullable(),
  under_id: z.string().nullable(),
})
const SlotHoldDbRow = z.object({
  name: z.string(),
  cwd: z.string().nullable(),
  host: z.string().nullable(),
  granted_at: z.date(),
  leased_until: z.date(),
  released_at: z.date().nullable(),
})

const MiniRunRow = z.object({ step: z.string(), why: z.string(), runs: z.number() })

const FailedTestRow = z.object({
  suite: z.string(),
  name: z.string(),
  file: z.string().nullable(),
  failures: z.coerce.number(),
})
const RunRow = z.object({
  at: z.date(),
  peak_rss_mib: z.number().int().nullable(),
  ok: z.boolean(),
  cpu_seconds: z.number().nullable(),
  duration_ms: z.coerce.number(),
  host: z.string().nullable(),
})
const ProjectPeakRow = z.object({ step: z.string(), peak_rss_mib: z.number().int().nullable(), ok: z.boolean() })
const HostFactRow = z.object({
  at: z.date(),
  load: z.number().nullable(),
  memory_used_pct: z.number().nullable(),
  swap_used_pct: z.number().nullable(),
  swapout_mb_per_300s: z.number().nullable(),
  pressure_level: z.number().int().nullable(),
  kernel_free_pct: z.number().int().nullable(),
})
/** Read by the hundred on every ask of a waiting step, so built once: a schema built per row was three quarters of an ask's CPU. */
const LedgerEventRow = z.object({
  at: z.date(),
  disagreed: z.boolean(),
  host: z.string(),
  wrote: z.array(z.string()).nullish(),
  offline: z.string().nullish(),
  tests: z.array(z.string()).nullable(),
  image_revision: z.number().nullable(),
  branch: z.string().nullable(),
})
/** As `LedgerEventRow`: one row per open wait of every queued Issue, on each ask. */
const OpenWaitRow = z.object({
  id: z.coerce.number().int(),
  issue_id: z.string(),
  kind: z.string(),
  message: z.string(),
})
const waitsTable = (alone: boolean): string => (alone ? 'factory.queue_alone' : 'factory.queue_intervals')

const PlaceOverrideRow = z.object({
  project: z.string(),
  places: z.number().int(),
  until: z.date(),
  by: OwnerActorWord,
  why: z.string().nullable(),
  at: z.date(),
})
const LendSwitchRow = z.object({
  project: z.string(),
  on: z.boolean(),
  by: OwnerActorWord,
  why: z.string().nullable(),
  at: z.date(),
})
const PlacesRow = z.object({
  project: z.string(),
  places: z.coerce.number(),
  checked_at: z.date(),
  stepped_at: z.date(),
  reason: z.string(),
  wanted_at: z.date().nullable(),
})
const FiguresRow = z.object({
  merges: z.number(),
  hold: z.number().nullable(),
  turn: z.number().nullable(),
  wait: z.number().nullable(),
})

const AimRow = z.object({
  target: z.number().int(),
  quiet_since: z.date().nullable(),
  calm_since: z.date().nullable(),
  depressed_from: z.number().int().nullable(),
  lowered_at: z.date().nullable(),
  blip_from: z.number().int().nullable(),
  blip_back: z.boolean().nullable(),
})
const LeadAimRow = z.object({
  lead_target: z.number().int().nullable(),
  lead_since: z.date().nullable(),
  lead_return_to: z.number().int().nullable(),
  lead_episode_began: z.number().int().nullable(),
  lead_episode_last: z.date().nullable(),
  lead_episode_until: z.date().nullable(),
})
const SizeRow = z.object({ repo: z.string(), mib: z.number().int(), n: z.coerce.number().int() })

const assignmentOf = (raw: unknown): Assignment => {
  const row = AssignmentRow.parse(raw)
  return {
    issue: idOf(row.issue_id),
    attempt: row.attempt,
    account: row.account,
    repo: row.repo,
    assignedAt: row.assigned_at,
    host: row.host,
  }
}

const QueueStateRow = z.object({
  project: z.string(),
  state: z.enum(QUEUE_STATES),
  prio: z.number().int(),
  set_at: z.date(),
  set_by: z.enum(['owner', 'orchestrator', 'owner:hermes']).nullable(),
  reason: z.string().nullable(),
  until: z.date().nullable(),
  paused: z.boolean(),
})

const QuietWindowRow = z
  .object({
    project: z.string(),
    starts_at: z.date(),
    ends_at: z.date(),
    set_at: z.date(),
    set_by: z.enum(['owner', 'orchestrator', 'owner:hermes']),
    reason: z.string().nullable(),
    opened_at: z.date().nullable(),
    quiet_since: z.date().nullable(),
    ran_at: z.date().nullable(),
    idle_since: z.date().nullable(),
    ended_at: z.date().nullable(),
  })
  .transform((r) => ({
    project: r.project,
    openedAt: r.opened_at,
    quietSince: r.quiet_since,
    ranAt: r.ran_at,
    idleSince: r.idle_since,
    endedAt: r.ended_at,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    setAt: r.set_at,
    setBy: r.set_by,
    reason: r.reason,
  }))

const NextRow = z.object({ issue_id: z.string(), at: z.date(), by: z.string(), why: z.string(), auto: z.boolean() })

const nextOf = (raw: unknown): NextEntry => {
  const { issue_id, ...row } = NextRow.parse(raw)
  return { issue: idOf(issue_id), ...row }
}

const IssueIdRow = z.object({ issue_id: z.string() })
const ProjectSinceRow = z.object({ project: z.string(), since: z.date() })
const JudgedRow = z.object({ at: z.date(), disagreed: z.boolean() })
const HostSlowdownRow = z.object({ host: z.string(), slowdown: z.number() })
const LeadCheckRow = z.object({ ok: z.boolean(), failed: z.string().nullable() })
const HostErrorRow = z.object({ host: z.string(), at: z.date(), project: z.string(), error: z.string() })

/** Capacity's tables on one transaction's connection. */
const RunSizeRow = RunRow.pick({ cpu_seconds: true, peak_rss_mib: true })

const LeadPlaceRow = z.object({ host: z.string().nullable(), worktree: z.string().nullable() })

const HostDrainRow = z
  .object({ host: z.string(), reason: z.string(), drained_at: z.date(), interrupt_at: z.date().nullable() })
  .transform((r) => ({ host: r.host, reason: r.reason, drainedAt: r.drained_at, interruptAt: r.interrupt_at }))

export function postgresCapacityStore(tx: SQL): CapacityStore {
  return {
    async lock() {
      await tx`SELECT pg_advisory_xact_lock(${LOCKS.capacity})`
    },

    async recordReadings(readings) {
      for (const r of readings) {
        await tx`
          INSERT INTO factory.capacity_readings
            (account, read_at, sampled_at, enabled, auth_ok, five_hour_used, weekly_used, five_hour_resets_at,
             weekly_resets_at, exhausted_until, bulk_open, bulk_position, bulk_reason, closed_why, opens_at, wall_reset_at)
          VALUES (${r.account}, ${r.readAt}, ${r.sampledAt}, ${r.enabled}, ${r.authOk}, ${r.fiveHourUsed}, ${r.weeklyUsed},
                  ${r.fiveHourResetsAt}, ${r.weeklyResetsAt}, ${r.exhaustedUntil}, ${r.open}, ${r.position}, ${r.reason},
                  ${r.closedWhy}, ${r.opensAt}, ${r.wallResetAt})`
      }
      // The table stays small enough to scan: a week of history, and always the newest reading of each account.
      const newest = readings.reduce((latest, r) => Math.max(latest, r.readAt.getTime()), 0)
      if (newest > 0) {
        const before = new Date(newest - 7 * 24 * 3_600_000)
        await tx`
          DELETE FROM factory.capacity_readings
          WHERE read_at < ${before} AND id NOT IN (SELECT max(id) FROM factory.capacity_readings GROUP BY account)`
      }
    },

    async latestReadings() {
      // An account the API-error path marked (a lead's turn ended on a 401) is not signed in whatever the picker says, until
      // the owner's login Errand closes: it takes no new lead, so `open` and `auth_ok` are false while the mark is open.
      const rows: unknown[] = await tx`
        WITH RECURSIVE newest AS (
          (SELECT account, id FROM factory.capacity_readings ORDER BY account, id DESC LIMIT 1)
          UNION ALL
          SELECT n.account, n.id FROM newest m CROSS JOIN LATERAL (
            SELECT x.account, x.id FROM factory.capacity_readings x WHERE x.account > m.account ORDER BY x.account, x.id DESC LIMIT 1) n)
        SELECT r.account, r.read_at, r.sampled_at, r.enabled, r.auth_ok,
          r.five_hour_used, r.weekly_used, r.five_hour_resets_at, r.weekly_resets_at, r.exhausted_until,
          r.bulk_open, r.bulk_position, r.bulk_reason, r.closed_why, r.opens_at, r.wall_reset_at,
          EXISTS (
            SELECT 1 FROM factory.account_auth_marks m WHERE m.account = r.account AND m.cleared_at IS NULL
          ) AS auth_marked
        FROM newest JOIN factory.capacity_readings r ON r.id = newest.id ORDER BY r.account`
      return rows.map((raw): AccountReading => {
        const r = ReadingRow.parse(raw)
        const open = r.bulk_open && !r.auth_marked
        return {
          account: r.account,
          readAt: r.read_at,
          sampledAt: r.sampled_at,
          enabled: r.enabled,
          authOk: r.auth_ok && !r.auth_marked,
          fiveHourUsed: r.five_hour_used,
          weeklyUsed: r.weekly_used,
          fiveHourResetsAt: r.five_hour_resets_at,
          weeklyResetsAt: r.weekly_resets_at,
          exhaustedUntil: r.exhausted_until,
          open,
          position: open ? r.bulk_position : null,
          reason: open ? r.bulk_reason : null,
          closedWhy: open ? null : r.auth_marked ? 'not signed in' : r.closed_why,
          opensAt: open || r.auth_marked ? null : r.opens_at,
          wallResetAt: r.wall_reset_at,
        }
      })
    },

    async claims() {
      const rows: unknown[] = await tx`SELECT * FROM factory.capacity_claims ORDER BY taken_at, issue_id`
      return rows.map((raw): Claim => {
        const row = ClaimRow.parse(raw)
        return {
          issue: idOf(row.issue_id),
          repo: row.repo,
          urgent: row.urgent,
          account: row.account,
          takenAt: row.taken_at,
          lent: row.lent,
          host: row.host,
        }
      })
    },

    async claimedWorktrees() {
      const rows: unknown[] = await tx`
        SELECT a.worktree_path FROM factory.capacity_claims c
        JOIN factory.issues i ON i.id = c.issue_id AND i.state = 'working'
        CROSS JOIN LATERAL (SELECT worktree_path FROM factory.lead_attempts
          WHERE issue_id = c.issue_id ORDER BY attempt DESC LIMIT 1) a
        WHERE a.worktree_path IS NOT NULL`
      return rows.map((raw) => WorktreeRow.parse(raw).worktree_path)
    },

    async restingLeads(now, landing) {
      const before = new Date(now.getTime() - RESTING_AFTER_MS)
      const rows: unknown[] = await tx`
        SELECT c.issue_id FROM factory.capacity_claims c
        JOIN factory.issues i ON i.id = c.issue_id AND i.state = 'working'
        CROSS JOIN LATERAL (SELECT attempt, worktree_path FROM factory.lead_attempts
          WHERE issue_id = c.issue_id ORDER BY attempt DESC LIMIT 1) a
        LEFT JOIN LATERAL (SELECT kind, at FROM factory.lead_hook_events
          WHERE issue_id = c.issue_id AND attempt = a.attempt ORDER BY at DESC, seq DESC LIMIT 1) e ON true
        WHERE a.worktree_path IS NOT NULL
          AND ((e.kind = 'turn_ended' AND e.at <= ${before})
            OR a.worktree_path IN (SELECT jsonb_array_elements_text(${JSON.stringify([...landing])}::text::jsonb)))
          AND NOT EXISTS (SELECT 1 FROM factory.capacity_slots s
            WHERE s.cwd = a.worktree_path OR starts_with(s.cwd, a.worktree_path || '/'))`
      return new Set(rows.map((raw) => idOf(IssueIdRow.parse(raw).issue_id)))
    },

    async takeClaim(claim) {
      await tx`
        INSERT INTO factory.capacity_claims (issue_id, repo, urgent, account, taken_at, lent, host)
        VALUES (${claim.issue}, ${claim.repo}, ${claim.urgent}, ${claim.account}, ${claim.takenAt}, ${claim.lent ?? false}, ${claim.host ?? null})
        ON CONFLICT (issue_id) DO NOTHING`
    },

    async releaseClaims(issues) {
      if (issues.length === 0) return []
      const rows: unknown[] = await tx`
        DELETE FROM factory.capacity_claims WHERE issue_id IN ${tx([...issues])} RETURNING issue_id`
      return rows.map((raw) => idOf(IssueIdRow.parse(raw).issue_id))
    },

    async wakingIssues() {
      const rows: unknown[] = await tx`
        SELECT DISTINCT issue_id FROM factory.issue_effects
        WHERE kind = 'note_lead' AND done_at IS NULL AND cancelled_at IS NULL`
      return rows.map((raw) => idOf(IssueIdRow.parse(raw).issue_id))
    },

    async assign(assignment) {
      await tx`
        INSERT INTO factory.capacity_assignments (issue_id, attempt, account, repo, assigned_at, host)
        VALUES (${assignment.issue}, ${assignment.attempt}, ${assignment.account}, ${assignment.repo}, ${assignment.assignedAt}, ${assignment.host ?? null})
        ON CONFLICT (issue_id, attempt) DO NOTHING`
    },

    async reassign(issue, attempt, account, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.capacity_assignments SET account = ${account}, assigned_at = ${at}
        WHERE issue_id = ${issue} AND attempt = ${attempt} RETURNING issue_id`
      if (rows.length === 0) return false
      await tx`UPDATE factory.capacity_claims SET account = ${account} WHERE issue_id = ${issue}`
      return true
    },

    async recentAssignments() {
      const rows: unknown[] = await tx`SELECT * FROM factory.capacity_assignments ORDER BY assigned_at DESC LIMIT 200`
      return rows.map(assignmentOf)
    },

    async assignmentOf(issue, attempt) {
      const [row] = await tx`
        SELECT * FROM factory.capacity_assignments WHERE issue_id = ${issue} AND attempt = ${attempt}`
      return row ? assignmentOf(row) : null
    },

    async latestAssignment(issue) {
      const [row] = await tx`
        SELECT * FROM factory.capacity_assignments WHERE issue_id = ${issue} ORDER BY attempt DESC LIMIT 1`
      return row ? assignmentOf(row) : null
    },

    async latestAssignments(issues) {
      if (issues.length === 0) return []
      const rows: unknown[] = await tx`
        SELECT DISTINCT ON (issue_id) * FROM factory.capacity_assignments
        WHERE issue_id IN ${tx([...issues])} ORDER BY issue_id, attempt DESC`
      return rows.map(assignmentOf)
    },

    async away() {
      const [row] = await tx`SELECT * FROM factory.away`
      return row ? awayOf(AwayRow.parse(row)) : null
    },

    async replaceAway(away) {
      await tx`
        INSERT INTO factory.away (one, from_at, until_at, reach, work_repos, frozen, credit_cap_usd, credit_baseline_usd, signed, letter_tz, set_by, set_at, reason, ended_at, ended_by)
        VALUES (true, ${away.from}, ${away.until}, ${away.reach}, ${away.workRepos}, ${JSON.stringify(away.freeze)}::text::jsonb,
          ${away.creditCapUsd}, ${away.creditBaselineUsd}, ${JSON.stringify(away.signed)}::text::jsonb, ${away.letterTz}, ${away.setBy}, ${away.setAt}, ${away.reason},
          ${away.endedAt}, ${away.endedBy})
        ON CONFLICT (one) DO UPDATE SET from_at = EXCLUDED.from_at, until_at = EXCLUDED.until_at, reach = EXCLUDED.reach,
          work_repos = EXCLUDED.work_repos, frozen = EXCLUDED.frozen, credit_cap_usd = EXCLUDED.credit_cap_usd,
          credit_baseline_usd = EXCLUDED.credit_baseline_usd, signed = EXCLUDED.signed, letter_tz = EXCLUDED.letter_tz, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at,
          reason = EXCLUDED.reason, ended_at = EXCLUDED.ended_at, ended_by = EXCLUDED.ended_by`
    },

    async markAwayEnded(at, by) {
      const rows: unknown[] = await tx`UPDATE factory.away SET ended_at = ${at}, ended_by = ${by} RETURNING one`
      return rows.length > 0
    },

    async appendAwayLog({ at, kind, by, record, projects }) {
      await tx`
        INSERT INTO factory.away_log (at, kind, by, record, projects)
        VALUES (${at}, ${kind}, ${by}, ${JSON.stringify(awayToRecord(record))}::text::jsonb, ${JSON.stringify(projects)}::text::jsonb)`
    },

    async awayLog() {
      const rows: unknown[] =
        await tx`SELECT at, kind, by, record, projects FROM factory.away_log ORDER BY at DESC, id DESC`
      return rows.map((raw): AwayLog => {
        const r = AwayLogRow.parse(raw)
        return {
          at: r.at,
          kind: r.kind,
          by: r.by,
          record: awayFromRecord(AwayRecord.parse(parsed(r.record))),
          projects: words.parse(parsed(r.projects)),
        }
      })
    },

    async queueStates(now) {
      const rows: unknown[] = await tx`
        SELECT project, state, prio, set_at, set_by, reason, until, paused FROM factory.capacity_queue_states`
      const stored = rows.map((raw) => QueueStateRow.parse(raw))
      // a drain past its end holds nothing: it reads as run, with its switch kept for the screens that say it passed
      const parsed = stored
        .map((r) => ({ ...r, lapsed: drainLapsed(r, now) }))
        .map((r) => (r.lapsed ? { ...r, state: 'run' as const } : r))
      const projectRows = parsed.filter((r) => r.project !== WHOLE_QUEUE)
      const states: QueueStates = {
        global: parsed.find((r) => r.project === WHOLE_QUEUE)?.state ?? 'run',
        projects: new Map(projectRows.map((r) => [r.project, r.state])),
        prios: new Map(projectRows.filter((r) => r.prio !== 0).map((r) => [r.project, r.prio])),
        // a `run` row with no setter exists for a priority alone: nobody set its switch
        switches: new Map(
          parsed
            .filter((r) => r.state !== 'run' || r.set_by !== null)
            .map((r) => [
              r.project,
              {
                setAt: r.set_at,
                setBy: r.set_by,
                reason: r.reason,
                until: r.until,
                lapsed: r.lapsed,
                paused: isPaused(r),
              },
            ]),
        ),
      }
      const quiet: unknown[] = await tx`
        SELECT project, starts_at, ends_at, set_at, set_by, reason, opened_at, quiet_since, ran_at, idle_since, ended_at
        FROM factory.quiet_window WHERE ends_at > ${now}`
      const [window] = quiet.map((raw) => QuietWindowRow.parse(raw))
      return { ...states, quiet: window ?? null }
    },

    async placeOverrides() {
      const rows: unknown[] = await tx`SELECT project, places, until, by, why, at FROM factory.queue_places`
      return new Map(
        rows.map((raw) => {
          const { project, ...override } = PlaceOverrideRow.parse(raw)
          return [project, override]
        }),
      )
    },

    async savePlaceOverride(project, { places, until, by, why, at }) {
      await tx`
        INSERT INTO factory.queue_places (project, places, until, by, why, at)
        VALUES (${project}, ${places}, ${until}, ${by}, ${why}, ${at})
        ON CONFLICT (project) DO UPDATE SET places = EXCLUDED.places, until = EXCLUDED.until, by = EXCLUDED.by,
          why = EXCLUDED.why, at = EXCLUDED.at`
    },

    async dropPlaceOverride(project) {
      await tx`DELETE FROM factory.queue_places WHERE project = ${project}`
    },

    async lendSwitches() {
      const rows: unknown[] = await tx`SELECT project, lending AS on, by, why, at FROM factory.queue_lending`
      return new Map(
        rows.map((raw) => {
          const { project, ...set } = LendSwitchRow.parse(raw)
          return [project, set]
        }),
      )
    },

    async setLendSwitch(project, { on, by, why, at }) {
      // the orchestrator switching off what the owner already switched off leaves his row: it is his No, by his date
      const repeat = !on && by === 'orchestrator'
      if (project === EVERY_PROJECT)
        await tx`DELETE FROM factory.queue_lending WHERE NOT ${repeat} OR lending OR by = 'orchestrator'`
      await tx`
        INSERT INTO factory.queue_lending (project, lending, by, why, at)
        VALUES (${project}, ${on}, ${by}, ${why}, ${at})
        ON CONFLICT (project) DO UPDATE SET lending = EXCLUDED.lending, by = EXCLUDED.by, why = EXCLUDED.why,
          at = EXCLUDED.at
        WHERE NOT ${repeat} OR queue_lending.lending OR queue_lending.by = 'orchestrator'`
    },

    async lendStretches() {
      const rows: unknown[] = await tx`SELECT project, since FROM factory.queue_lend_stretches`
      return rows.map((raw) => ProjectSinceRow.parse(raw))
    },

    async openLendStretch({ project, since }) {
      await tx`
        INSERT INTO factory.queue_lend_stretches (project, since) VALUES (${project}, ${since})
        ON CONFLICT (project) DO NOTHING`
    },

    async endLendStretch(project) {
      await tx`DELETE FROM factory.queue_lend_stretches WHERE project = ${project}`
    },

    async setQuietWindow(window) {
      if (window === null) {
        await tx`DELETE FROM factory.quiet_window`
        return
      }
      const { project, startsAt, endsAt, setAt, setBy, reason } = window
      const { openedAt, quietSince, ranAt, idleSince, endedAt } = window
      await tx`
        INSERT INTO factory.quiet_window
          (project, starts_at, ends_at, set_at, set_by, reason, opened_at, quiet_since, ran_at, idle_since, ended_at)
        VALUES (${project}, ${startsAt}, ${endsAt}, ${setAt}, ${setBy}, ${reason},
          ${openedAt}, ${quietSince}, ${ranAt}, ${idleSince}, ${endedAt})
        ON CONFLICT (id) DO UPDATE
        SET project = EXCLUDED.project, starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at,
          set_at = EXCLUDED.set_at, set_by = EXCLUDED.set_by, reason = EXCLUDED.reason,
          opened_at = EXCLUDED.opened_at, quiet_since = EXCLUDED.quiet_since, ran_at = EXCLUDED.ran_at,
          idle_since = EXCLUDED.idle_since, ended_at = EXCLUDED.ended_at`
    },

    async setQueueState(project, state, { setAt, setBy, reason, until, paused = false }) {
      await tx`
        INSERT INTO factory.capacity_queue_states (project, state, set_at, set_by, reason, until, paused)
        VALUES (${project ?? WHOLE_QUEUE}, ${state}, ${setAt}, ${setBy}, ${reason}, ${until}, ${paused})
        ON CONFLICT (project) DO UPDATE
        SET state = EXCLUDED.state, set_at = EXCLUDED.set_at, set_by = EXCLUDED.set_by, reason = EXCLUDED.reason,
          until = EXCLUDED.until, paused = EXCLUDED.paused`
    },

    async setProjectPrio(project, prio, at) {
      await tx`
        INSERT INTO factory.capacity_queue_states (project, state, prio, set_at) VALUES (${project}, 'run', ${prio}, ${at})
        ON CONFLICT (project) DO UPDATE SET prio = EXCLUDED.prio`
    },

    async removeQueueState(project) {
      await tx`DELETE FROM factory.capacity_queue_states WHERE project = ${project} AND project <> ${WHOLE_QUEUE}`
    },

    async leadPlace(issue, attempt) {
      const [row] = await tx`
        SELECT host, worktree_path AS worktree FROM factory.lead_attempts WHERE issue_id = ${issue} AND attempt = ${attempt}`
      return row === undefined ? { host: null, worktree: null } : LeadPlaceRow.parse(row)
    },

    slots: () => storedSlots(tx),

    async saveSlots(rows, at) {
      // A handful of rows, under the capacity lock: only those the call changed are written, a touch of one waiter leaves the rest.
      const stored = new Map((await storedSlots(tx)).map((r) => [r.id, r]))
      const kept = new Set(rows.map((r) => r.id))
      const gone = [...stored.keys()].filter((id) => !kept.has(id))
      if (gone.length > 0) await tx`DELETE FROM factory.capacity_slots WHERE id = ANY(${tx.array(gone, 'TEXT')})`
      // a hold ends only when its row goes or gets another grant: a renewal closes none
      let ends = gone.length > 0
      for (const r of rows) {
        const before = stored.get(r.id)
        if (
          before &&
          isDeepStrictEqual(before, {
            ...r,
            host: r.host ?? null,
            window: r.window ?? false,
            short: r.short ?? false,
            mayLeave: r.mayLeave ?? false,
            under: r.under ?? null,
          })
        )
          continue
        if (before && (before.slot !== r.slot || before.grantedAt?.getTime() !== r.grantedAt?.getTime())) ends = true
        await tx`
          INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, slot, leased_until, granted_at, run_ms, rss_mib,
             peak_rss_mib, why, cwd, passed_at, passed_by, why_kind, wait_split, host, window_step, short_step, may_leave,
             under_id)
          VALUES (${r.id}, ${r.name}, ${r.requestedAt}, ${r.seenAt}, ${r.slot}, ${r.leasedUntil}, ${r.grantedAt}, ${r.runMs},
                  ${r.rssMib}, ${r.peakRssMib}, ${r.why}, ${r.cwd}, ${r.passedAt}, ${r.passedBy}, ${r.whyKind},
                  ${JSON.stringify(r.waitSplit)}::text::jsonb, ${r.host}, ${r.window ?? false},
                  ${r.short ?? false}, ${r.mayLeave ?? false}, ${r.under ?? null})
          ON CONFLICT (id) DO UPDATE
          SET name = EXCLUDED.name, requested_at = EXCLUDED.requested_at, seen_at = EXCLUDED.seen_at,
            slot = EXCLUDED.slot, leased_until = EXCLUDED.leased_until, granted_at = EXCLUDED.granted_at,
            run_ms = EXCLUDED.run_ms, rss_mib = EXCLUDED.rss_mib, peak_rss_mib = EXCLUDED.peak_rss_mib,
            why = EXCLUDED.why, cwd = EXCLUDED.cwd, passed_at = EXCLUDED.passed_at, passed_by = EXCLUDED.passed_by,
            why_kind = EXCLUDED.why_kind, wait_split = EXCLUDED.wait_split, host = EXCLUDED.host,
            window_step = EXCLUDED.window_step, short_step = EXCLUDED.short_step,
            may_leave = EXCLUDED.may_leave, under_id = EXCLUDED.under_id`
        if (r.slot === null || r.grantedAt === null || r.leasedUntil === null) continue
        await tx`
          INSERT INTO factory.slot_holds (slot_id, granted_at, name, cwd, host, leased_until)
          VALUES (${r.id}, ${r.grantedAt}, ${r.name}, ${r.cwd}, ${r.host}, ${r.leasedUntil})
          ON CONFLICT (slot_id, granted_at) DO UPDATE SET leased_until = EXCLUDED.leased_until`
      }
      if (!ends) return
      await tx`
        UPDATE factory.slot_holds h SET released_at = LEAST(${at}::timestamptz, h.leased_until)
        WHERE h.released_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM factory.capacity_slots s
          WHERE s.id = h.slot_id AND s.granted_at = h.granted_at AND s.slot IS NOT NULL)`
    },

    async slotHolds(since) {
      // a hold ends at the latest with its lease, so the first condition lets the index on it narrow the rows
      const rows: unknown[] = await tx`
        SELECT name, cwd, host, granted_at, leased_until, released_at FROM factory.slot_holds
        WHERE leased_until >= ${since} AND coalesce(released_at, leased_until) >= ${since}
        ORDER BY granted_at, slot_id`
      return rows.map((raw) => {
        const r = SlotHoldDbRow.parse(raw)
        return {
          name: r.name,
          cwd: r.cwd,
          host: r.host,
          grantedAt: r.granted_at,
          leasedUntil: r.leased_until,
          releasedAt: r.released_at,
        }
      })
    },

    async recordSlotWait(w) {
      await tx`
        INSERT INTO factory.slot_waits (at, name, repo, cwd, outcome, wait_ms, split, host)
        VALUES (${w.at}, ${w.name}, ${w.repo}, ${w.cwd}, ${w.outcome}, ${Math.round(w.waitMs)}, ${JSON.stringify(w.split)}::text::jsonb,
                ${w.host ?? null})`
    },

    async recordStepCost(c) {
      const tests = c.tests ?? []
      const [row] = await tx`
        INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code,
           vcs_ref_head_revision, dirty, cwd, host, tree, disagreed, disagreement,
           placement_fault, disagreed_with, phases, branch, command_key, red_trusted, call_id, test_results, stopped,
           lead_container)
        VALUES (${c.at}, ${c.name}, ${c.repo}, ${c.peakRssMib}, ${c.cpuSeconds}, ${c.durationMs}, ${c.waitMs}, ${c.exitCode},
           ${c.commit ?? null}, ${c.dirty ?? null}, ${c.cwd}, ${c.host ?? null}, ${c.tree ?? null}, ${c.disagreed ?? null},
           ${c.disagreement === undefined ? null : JSON.stringify(c.disagreement)}::text::jsonb, ${c.placementFault ?? null},
           ${c.disagreedWith ?? null}, ${c.phases === undefined ? null : JSON.stringify(c.phases)}::text::jsonb, ${c.branch ?? null},
           ${c.commandKey ?? null}, ${c.redTrusted ?? null}, ${c.call ?? null}, ${tests.length}, ${c.stopped ?? null},
           ${c.leadContainer ?? null})
        RETURNING id`
      if (tests.length === 0) return
      const { id } = z.object({ id: z.coerce.number() }).parse(row)
      const run = { id, at: c.at, repo: c.repo, commit: c.commit ?? null, dirty: c.dirty ?? null }
      await storeTestResults(tx, run, tests)
    },

    async latestRun({ name, cwd, since }) {
      const [row] = await tx`
        SELECT id, at, exit_code, host, tree, command_key, red_trusted FROM factory.step_costs
        WHERE name = ${name} AND at >= ${since} AND cwd = ${cwd}
        ORDER BY at DESC, id DESC
        LIMIT 1`
      if (row === undefined) return null
      const found = z
        .object({
          id: z.coerce.number(),
          at: z.date(),
          exit_code: z.number().nullable(),
          host: z.string().nullable(),
          tree: z.string().nullable(),
          command_key: z.string().nullable(),
          red_trusted: z.boolean().nullable(),
        })
        .parse(row)
      const { id, at, host, tree } = found
      const redTrusted = found.red_trusted === true
      return { id, at, exitCode: found.exit_code, host, tree, commandKey: found.command_key, redTrusted }
    },

    async failedTests(run, limit) {
      const rows: unknown[] = await tx`
        SELECT test_suite_name AS suite, test_case_name AS name, test_case_file AS file, count(*) OVER () AS failures
        FROM factory.test_result_rows
        WHERE step_cost_id = ${run} AND test_case_result_status = 'fail'
        ORDER BY id LIMIT ${limit}`
      const found = rows.map((row) => FailedTestRow.parse(row))
      return {
        failures: found[0]?.failures ?? 0,
        failed: found.map(({ suite, name, file }) => ({ suite, name, file: file ?? undefined })),
      }
    },

    async recordStepAnswer(run, at) {
      const rows = await tx`
        INSERT INTO factory.step_answers (at, step_cost_id, name, repo, cwd)
        SELECT ${at}, id, name, repo, cwd FROM factory.step_costs WHERE id = ${run}
        RETURNING id`
      return rows.length > 0
    },

    async recordMergeWindow(w) {
      await tx`
        INSERT INTO factory.merge_windows
          (project, cwd, requested_at, acquired_at, released_at, exit_code, step, head, allow_red, no_ci, entered_green, ci)
        VALUES (${w.project}, ${w.cwd}, ${w.requestedAt}, ${w.acquiredAt}, ${w.releasedAt}, ${w.exitCode},
          ${w.step}, ${w.head}, ${w.allowRed}, ${w.noCi}, ${w.enteredGreen}, ${w.ci})`
    },

    async places() {
      const rows: unknown[] =
        await tx`SELECT project, places, checked_at, stepped_at, reason, wanted_at FROM factory.repo_places`
      return new Map(
        rows.map((raw) => {
          const row = PlacesRow.parse(raw)
          const places = { count: row.places, checkedAt: row.checked_at, steppedAt: row.stepped_at, reason: row.reason }
          return [row.project, { ...places, wantedAt: row.wanted_at }]
        }),
      )
    },

    async savePlaces(project, p) {
      await tx`
        INSERT INTO factory.repo_places (project, places, checked_at, stepped_at, reason)
        VALUES (${project}, ${p.count}, ${p.checkedAt}, ${p.steppedAt}, ${p.reason})
        ON CONFLICT (project) DO UPDATE SET places = EXCLUDED.places, checked_at = EXCLUDED.checked_at,
          stepped_at = EXCLUDED.stepped_at, reason = EXCLUDED.reason`
    },

    async dropPlaces(project) {
      await tx`DELETE FROM factory.repo_places WHERE project = ${project}`
    },

    async notePlacesWanted(projects, at) {
      if (projects.length === 0) return
      await tx`UPDATE factory.repo_places SET wanted_at = ${at} WHERE project IN ${tx([...new Set(projects)])}`
    },

    async mergeFigures(project, since) {
      const [raw] = await tx`
        WITH merged AS (
          SELECT id, released_at, extract(epoch FROM acquired_at - requested_at) / 60 AS waited,
            extract(epoch FROM released_at - acquired_at) / 60 AS held
          FROM factory.merge_windows
          WHERE project = ${project} AND released_at >= ${since} AND exit_code = 0 AND acquired_at IS NOT NULL)
        SELECT count(*)::int AS merges, avg(held)::float8 AS hold,
          avg(held) FILTER (WHERE held >= ${TURN_MIN_MINUTES})::float8 AS turn,
          (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY waited)::float8
            FROM (SELECT waited FROM merged ORDER BY released_at DESC, id DESC LIMIT ${PLACES_MERGES}) newest) AS wait
        FROM merged`
      const row = FiguresRow.parse(raw)
      return { merges: row.merges, waitMinutes: row.wait, holdMinutes: row.hold, turnMinutes: row.turn }
    },

    async recentRuns(name, limit, swapoutCeilingMb) {
      // A run that ended while the host was under pressure (level above normal, or swapout above the ceiling in a sample
      // within 90 s of its end) measured a thrashing host, not the step.
      // `limit` newest green and `limit` newest failed runs per host, so the VPS's few runs are not crowded out by the mini's
      // many, nor a step's green runs by a lead's string of reds (`measuringPeaks`). The mini's pressure
      // samples say nothing of a run on the VPS, so they filter only the mini's runs.
      const rows: unknown[] = await tx`
        SELECT at, peak_rss_mib, cpu_seconds, duration_ms, host, coalesce(exit_code = 0, false) AS ok FROM (
          SELECT c.*, row_number() OVER (PARTITION BY coalesce(c.host, 'mini'), coalesce(c.exit_code = 0, false)
                                         ORDER BY c.at DESC, c.id DESC) AS rn
          FROM factory.step_costs c
          WHERE name = ${name}
            -- a part ended for another's red (no exit code) measured no run of the step, green or failed
            AND (c.call_id IS NULL OR c.exit_code IS NOT NULL) AND c.stopped IS NOT TRUE
            AND (coalesce(c.host, 'mini') <> 'mini' OR NOT EXISTS (
              SELECT 1 FROM factory.host_samples h
              WHERE h.at BETWEEN c.at - interval '90 seconds' AND c.at + interval '90 seconds'
                AND (h.pressure_level > 1 OR h.swapout_mb_per_300s > ${swapoutCeilingMb})))
        ) runs WHERE rn <= ${limit}
        ORDER BY at DESC, id DESC`
      return rows.map((raw) => {
        const row = RunRow.parse(raw)
        return {
          peakRssMib: row.peak_rss_mib,
          ok: row.ok,
          cores: row.cpu_seconds === null || row.duration_ms <= 0 ? null : row.cpu_seconds / (row.duration_ms / 1000),
          durationMs: row.duration_ms,
          host: row.host ?? 'mini',
          at: row.at,
        }
      })
    },

    async miniRunSizes(name, since) {
      const rows: unknown[] = await tx`
        SELECT cpu_seconds, peak_rss_mib FROM factory.step_costs
        WHERE name = ${name} AND at >= ${since} AND coalesce(host, 'mini') = 'mini'
          AND (call_id IS NULL OR exit_code IS NOT NULL) AND stopped IS NOT TRUE`
      return rows.map((raw) => {
        const row = RunSizeRow.parse(raw)
        return { cpuSeconds: row.cpu_seconds, peakRssMib: row.peak_rss_mib }
      })
    },

    async ledgerEvents(name, since) {
      const rows = await tx`
        SELECT at, coalesce(disagreed, false) AS disagreed,
          CASE WHEN disagreed THEN coalesce(disagreed_with, ${LEGACY_HOST}) ELSE host END AS host,
          CASE WHEN disagreed THEN disagreement->'wrote' END AS wrote,
          CASE WHEN disagreed THEN disagreement->>'offline' END AS offline,
          CASE WHEN disagreed THEN (disagreement->>'imageRevision')::int END AS image_revision,
          CASE WHEN disagreed THEN jsonb_path_query_array(disagreement, '$.tests[*].name') END AS tests,
          CASE WHEN disagreed THEN branch END AS branch
        FROM factory.step_costs
        WHERE name = ${name} AND at >= ${since}
          AND (disagreed OR (host <> ${MINI} AND exit_code = 0 AND lead_container IS NOT TRUE))`
      return rows.map((raw: unknown) => {
        const r = LedgerEventRow.parse(raw)
        return {
          at: r.at,
          host: r.host,
          ...(r.branch ? { branch: r.branch } : {}),
          kind: r.disagreed ? ('disagreed' as const) : ('green' as const),
          ...(r.wrote ? { wrote: r.wrote } : {}),
          ...(r.offline ? { offline: r.offline } : {}),
          ...(r.tests?.length ? { tests: r.tests } : {}),
          ...(r.image_revision === null ? {} : { imageRevision: r.image_revision }),
        }
      })
    },

    async redRecord({ name, host, since, limit }) {
      // a run that only wrote files (`wrote`) was green off the mini: it judges no red
      const rows: unknown[] = await tx`
        SELECT at, disagreed FROM factory.step_costs
        WHERE name = ${name} AND at >= ${since} AND disagreed IS NOT NULL
          AND coalesce(disagreed_with, ${LEGACY_HOST}) = ${host} AND disagreement->'wrote' IS NULL
        ORDER BY at DESC, id DESC
        LIMIT ${limit}`
      const judged = rows.map((raw) => JudgedRow.parse(raw))
      const [count] = await tx`
        SELECT count(*) AS n FROM factory.step_costs
        WHERE name = ${name} AND at >= ${judged[0]?.at ?? since} AND host = ${host} AND red_trusted`
      return { agreed: judged.map((r) => !r.disagreed), unconfirmed: z.object({ n: z.coerce.number() }).parse(count).n }
    },

    async hostSlowdowns(since, minSteps) {
      const rows: unknown[] = await tx`
        WITH runs AS (
          SELECT name, coalesce(host, ${MINI}) AS host,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::float8 AS ms
          FROM factory.step_costs
          WHERE at >= ${since} AND exit_code = 0 AND placement_fault IS NOT TRUE
          GROUP BY 1, 2)
        SELECT away.host, percentile_cont(0.5) WITHIN GROUP (ORDER BY away.ms / mini.ms)::float8 AS slowdown
        FROM runs away JOIN runs mini ON mini.name = away.name AND mini.host = ${MINI}
        WHERE away.host <> ${MINI} AND mini.ms > 0 AND away.ms > 0
        GROUP BY away.host HAVING count(*) >= ${minSteps}`
      return new Map(
        rows.map((raw) => {
          const r = HostSlowdownRow.parse(raw)
          return [r.host, r.slowdown]
        }),
      )
    },

    async miniLoadWaitMs(since) {
      const [raw] = await tx`
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY (split->>'load')::float8)::float8 AS ms
        FROM factory.slot_waits
        WHERE at >= ${since} AND outcome = 'granted' AND coalesce(host, ${MINI}) = ${MINI}
          AND coalesce((split->>'load')::float8, 0) > 0`
      const ms = z.object({ ms: z.number().nullable() }).parse(raw ?? { ms: null }).ms
      return ms === null ? 0 : Math.round(ms)
    },

    async disagreementsOfTest(name, test) {
      const [raw] = await tx`
        SELECT count(*) AS n FROM factory.step_costs
        WHERE name = ${name} AND disagreed AND disagreement->'tests' @> ${JSON.stringify([{ name: test }])}::text::jsonb`
      return z.object({ n: z.coerce.number() }).parse(raw).n
    },

    async disagreementsOfFile(name, file) {
      const [raw] = await tx`
        SELECT count(*) AS n FROM factory.step_costs
        WHERE name = ${name} AND disagreed AND disagreement->'files' @> ${JSON.stringify([file])}::text::jsonb`
      return z.object({ n: z.coerce.number() }).parse(raw).n
    },

    async recordRemoteSample(sample) {
      await tx`
        INSERT INTO factory.remote_samples (host, at, memory_pressure, io_pressure, steps_running)
        VALUES (${sample.host}, ${sample.at}, ${sample.memoryPressure}, ${sample.ioPressure}, ${sample.stepsRunning})
        ON CONFLICT (at) DO NOTHING`
    },

    async pressureBaseline(now, host) {
      const since = new Date(now.getTime() - BASELINE_WINDOW_MS)
      await tx`DELETE FROM factory.remote_samples WHERE at < ${since}`
      const [raw] = await tx`
        SELECT count(*) AS n, extract(epoch FROM max(at) - min(at)) * 1000 AS span_ms,
          percentile_cont(0.99) WITHIN GROUP (ORDER BY memory_pressure)::float8 AS memory_p99,
          percentile_cont(0.99) WITHIN GROUP (ORDER BY io_pressure)::float8 AS io_p99
        FROM factory.remote_samples
        WHERE host = ${host} AND steps_running = 0 AND memory_pressure IS NOT NULL AND io_pressure IS NOT NULL
          AND at >= ${since}`
      const r = z
        .object({
          n: z.coerce.number(),
          span_ms: z.coerce.number().nullable(),
          memory_p99: z.number().nullable(),
          io_p99: z.number().nullable(),
        })
        .parse(raw)
      if (r.n === 0 || r.span_ms === null || r.memory_p99 === null || r.io_p99 === null) return null
      return { samples: r.n, spanMs: Math.round(r.span_ms), memoryP99: r.memory_p99, ioP99: r.io_p99 }
    },

    async drains() {
      const rows = await tx`SELECT host, reason, drained_at, interrupt_at FROM factory.host_drains ORDER BY host`
      return rows.map((raw: unknown) => HostDrainRow.parse(raw))
    },

    async drain(d) {
      await tx`
        INSERT INTO factory.host_drains (host, reason, drained_at, interrupt_at)
        VALUES (${d.host}, ${d.reason}, ${d.drainedAt}, ${d.interruptAt})
        ON CONFLICT (host) DO UPDATE SET reason = excluded.reason, interrupt_at = excluded.interrupt_at`
    },

    async undrain(host) {
      const gone = await tx`DELETE FROM factory.host_drains WHERE host = ${host} RETURNING host`
      return gone.length > 0
    },

    async recordPlacement(p) {
      await tx`
        INSERT INTO factory.step_placements (at, name, host, reason, why)
        VALUES (${p.at}, ${p.name}, ${p.host}, ${p.reason}, ${p.why ?? null})`
    },

    async miniRuns(since) {
      const rows = await tx`
        SELECT name AS step, coalesce(why, reason) AS why, count(*)::int AS runs FROM factory.step_placements
        WHERE host = 'mini' AND at >= ${since} GROUP BY 1, 2 ORDER BY 3 DESC, 1 LIMIT 100`
      return rows.map((raw: unknown) => MiniRunRow.parse(raw))
    },

    async recordLeadCheck(c) {
      await tx`
        INSERT INTO factory.lead_checks (host, kit, image, ok, failed, probes, checked_at)
        VALUES (${c.host}, ${c.kit}, ${c.image}, ${c.ok}, ${c.failed}, ${JSON.stringify(c.probes)}::text::jsonb, ${c.checkedAt})
        ON CONFLICT (host, kit) DO UPDATE
        SET image = EXCLUDED.image, ok = EXCLUDED.ok, failed = EXCLUDED.failed, probes = EXCLUDED.probes,
          checked_at = EXCLUDED.checked_at`
    },

    async leadCheck(host, kit, image) {
      const [raw] = await tx`
        SELECT ok, failed FROM factory.lead_checks WHERE host = ${host} AND kit = ${kit} AND image = ${image}`
      return raw ? LeadCheckRow.parse(raw) : null
    },

    async hostStartFaults() {
      const rows = await tx`
        SELECT host, at, project, error FROM factory.step_host_start_faults ORDER BY at, id`
      return rows.map((raw: unknown) => HostErrorRow.parse(raw))
    },

    async recordHostStartFault(f) {
      await tx`
        INSERT INTO factory.step_host_start_faults (host, at, project, error)
        VALUES (${f.host}, ${f.at}, ${f.project}, ${f.error})`
    },

    async clearHostStartFaults(host, started) {
      await tx`DELETE FROM factory.step_host_start_faults WHERE host = ${host} AND at <= ${started}`
    },

    async stepMedianMs(since) {
      const [raw] = await tx`
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::float8 AS ms FROM factory.step_costs
        WHERE at >= ${since} AND (call_id IS NULL OR exit_code IS NOT NULL) AND stopped IS NOT TRUE`
      const ms = z.object({ ms: z.number().nullable() }).parse(raw ?? { ms: null }).ms
      return ms === null ? null : Math.round(ms)
    },

    async stepShares(since) {
      const rows: unknown[] = await tx`
        SELECT repo, host, sum(cpu_seconds)::float8 AS cpu_seconds, count(cpu_seconds)::int AS runs FROM factory.step_costs
        WHERE at >= ${since} AND repo IS NOT NULL AND cpu_seconds IS NOT NULL
        GROUP BY repo, host`
      return rows.map((raw) => {
        const row = StepShareSqlRow.parse(raw)
        return { repo: row.repo, host: row.host, cpuSeconds: row.cpu_seconds, runs: row.runs }
      })
    },

    async projectPeaks(repo, project, since, limit, swapoutCeilingMb) {
      const rows: unknown[] = await tx`
        SELECT step, peak_rss_mib, ok FROM (
          SELECT c.at, c.id, regexp_replace(c.name, '^factory-[0-9]+-[0-9]+ ', ${`${project} `}) AS step, c.peak_rss_mib,
                 coalesce(c.exit_code = 0, false) AS ok,
                 row_number() OVER (PARTITION BY regexp_replace(c.name, '^factory-[0-9]+-[0-9]+ ', ${`${project} `}),
                                                 coalesce(c.exit_code = 0, false)
                                    ORDER BY c.at DESC, c.id DESC) AS rn
          FROM factory.step_costs c
          WHERE c.repo = ${repo} AND c.at >= ${since}
            AND (c.call_id IS NULL OR c.exit_code IS NOT NULL) AND c.stopped IS NOT TRUE
            AND NOT EXISTS (
              SELECT 1 FROM factory.host_samples h
              WHERE h.at BETWEEN c.at - interval '90 seconds' AND c.at + interval '90 seconds'
                AND (h.pressure_level > 1 OR h.swapout_mb_per_300s > ${swapoutCeilingMb}))
        ) newest WHERE rn <= ${limit}
        ORDER BY at DESC, id DESC`
      const peaks = new Map<string, PeakRun[]>()
      for (const raw of rows) {
        const row = ProjectPeakRow.parse(raw)
        peaks.set(row.step, [...(peaks.get(row.step) ?? []), { peakRssMib: row.peak_rss_mib, ok: row.ok }])
      }
      return peaks
    },

    async recentHostSamples(limit) {
      const rows: unknown[] = await tx`
        SELECT at, load, factory.share_pct(memory_used_bytes, ram_bytes) AS memory_used_pct,
          factory.share_pct(swap_used_bytes, ram_bytes) AS swap_used_pct, swapout_mb_per_300s, pressure_level, kernel_free_pct
        FROM factory.host_samples ORDER BY at DESC LIMIT ${limit}`
      return rows.map((raw): HostSampleFact => {
        const row = HostFactRow.parse(raw)
        return {
          at: row.at,
          load: row.load,
          memoryUsedPct: row.memory_used_pct,
          swapUsedPct: row.swap_used_pct,
          swapoutMbPer300s: row.swapout_mb_per_300s,
          pressureLevel: row.pressure_level,
          kernelFreePct: row.kernel_free_pct,
        }
      })
    },

    async nextEntries() {
      const rows: unknown[] = await tx`
        SELECT issue_id, at, by, why, auto FROM factory.queue_next WHERE ended_at IS NULL ORDER BY at, issue_id`
      return rows.map(nextOf)
    },

    async openNext(entry) {
      await tx`
        INSERT INTO factory.queue_next (issue_id, at, by, why, auto)
        VALUES (${entry.issue}, ${entry.at}, ${entry.by}, ${entry.why}, ${entry.auto})
        ON CONFLICT (issue_id) DO UPDATE SET at = EXCLUDED.at, by = EXCLUDED.by, why = EXCLUDED.why,
          auto = EXCLUDED.auto, ended_at = NULL, ended_how = NULL`
    },

    async addCure({ issue, kind, project, by, at }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.limit_cures (issue_id, limit_kind, project, by, at)
        VALUES (${issue}, ${kind}, ${project ?? ''}, ${by}, ${at})
        ON CONFLICT DO NOTHING RETURNING issue_id`
      return rows.length > 0
    },

    async endNext(issue, how, at) {
      const [raw] = (await tx`
        UPDATE factory.queue_next SET ended_at = ${at}, ended_how = ${how}
        WHERE issue_id = ${issue} AND ended_at IS NULL
        RETURNING issue_id, at, by, why, auto`) as unknown[]
      return raw === undefined ? null : nextOf(raw)
    },

    async reopenMoved() {
      // the latest `admitted` is the attempt's start: an entry that ended before it was spent on an earlier one
      const rows: unknown[] = await tx`
        UPDATE factory.queue_next q SET ended_at = NULL, ended_how = NULL
        FROM factory.issues i
        WHERE i.id = q.issue_id AND q.ended_how = 'started' AND i.state = 'queued'
          AND EXISTS (SELECT 1 FROM factory.issue_events m WHERE m.issue_id = i.id AND m.kind IN ('moved_up', 'moved_host')
            AND m.result = 'applied' AND (m.payload->>'attempt')::int = i.attempt)
          AND q.ended_at >= (SELECT max(a.at) FROM factory.issue_events a
            WHERE a.issue_id = i.id AND a.kind = 'admitted' AND a.result = 'applied')
        RETURNING q.issue_id, q.at, q.by, q.why, q.auto`
      return rows.map(nextOf)
    },

    async slotAim() {
      const [raw] =
        await tx`SELECT target, quiet_since, calm_since, depressed_from, lowered_at, blip_from, blip_back FROM factory.slot_aim WHERE id = 1`
      if (!raw) return null
      const row = AimRow.parse(raw)
      const from = row.depressed_from === null ? {} : { depressedFrom: row.depressed_from }
      const lowered = row.lowered_at === null ? {} : { loweredAt: row.lowered_at }
      const blip = row.blip_from === null ? {} : { blip: { from: row.blip_from, back: row.blip_back === true } }
      const calm = row.calm_since === null ? {} : { calmSince: row.calm_since }
      return {
        target: row.target,
        quietSince: row.quiet_since,
        ...calm,
        ...from,
        ...lowered,
        ...blip,
      } satisfies AimState
    },

    async saveSlotAim(state, at) {
      await tx`
        INSERT INTO factory.slot_aim (id, target, quiet_since, calm_since, depressed_from, lowered_at, blip_from, blip_back, changed_at)
        VALUES (1, ${state.target}, ${state.quietSince}, ${state.calmSince ?? null}, ${state.depressedFrom ?? null}, ${state.loweredAt ?? null},
          ${state.blip?.from ?? null}, ${state.blip?.back ?? null}, ${at})
        ON CONFLICT (id) DO UPDATE SET target = EXCLUDED.target, quiet_since = EXCLUDED.quiet_since,
          calm_since = EXCLUDED.calm_since, depressed_from = EXCLUDED.depressed_from, lowered_at = EXCLUDED.lowered_at,
          blip_from = EXCLUDED.blip_from, blip_back = EXCLUDED.blip_back,
          changed_at = CASE WHEN factory.slot_aim.target = EXCLUDED.target THEN factory.slot_aim.changed_at ELSE EXCLUDED.changed_at END`
    },

    async leadAim() {
      const [raw] = await tx`
        SELECT lead_target, lead_since, lead_return_to, lead_episode_began, lead_episode_last, lead_episode_until
        FROM factory.slot_aim WHERE id = 1`
      if (!raw) return null
      const row = LeadAimRow.parse(raw)
      if (row.lead_target === null) return null
      const back = row.lead_return_to === null ? {} : { returnTo: row.lead_return_to }
      const { lead_episode_began: began, lead_episode_last: last, lead_episode_until: until } = row
      const episode = began === null || last === null || until === null ? {} : { episode: { began, last, until } }
      return { target: row.lead_target, since: row.lead_since, ...back, ...episode } satisfies LeadAim
    },

    async saveLeadAim(state) {
      // the slot aim's row holds it; the slot pass has stored the row by the time this runs, and a missing row stores nothing
      await tx`
        UPDATE factory.slot_aim SET lead_target = ${state.target}, lead_since = ${state.since},
          lead_return_to = ${state.returnTo ?? null}, lead_episode_began = ${state.episode?.began ?? null},
          lead_episode_last = ${state.episode?.last ?? null}, lead_episode_until = ${state.episode?.until ?? null} WHERE id = 1`
    },

    async recordSlotShadow(r) {
      await tx`
        INSERT INTO factory.slot_shadow (at, live_slots, aim_slots, holders, waiters, class_waiters, pressure_level, swap_used_pct,
          swapout_mb_per_300s, swap_growing, load, load_tripped, reason, lead_aim, leads_running)
        VALUES (${r.at}, ${r.liveSlots}, ${r.aimSlots}, ${r.holders}, ${r.waiters}, ${r.classWaiters}, ${r.pressureLevel},
          ${r.swapUsedPct}, ${r.swapoutMbPer300s}, ${r.swapGrowing}, ${r.load}, ${r.loadTripped}, ${r.reason}, ${r.leadAim}, ${r.leadsRunning})
        ON CONFLICT (at) DO NOTHING`
    },

    async slotAimPressuredSince(since) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.slot_shadow WHERE at >= ${since} AND pressure_level >= 2 LIMIT 1`
      return rows.length > 0
    },

    async pruneSlotShadow(before) {
      const rows: unknown[] = await tx`DELETE FROM factory.slot_shadow WHERE at < ${before} RETURNING at`
      return rows.length
    },

    async worktreeSizes() {
      const rows: unknown[] = await tx`
        WITH ranked AS (
          SELECT repo, mib, row_number() OVER (PARTITION BY repo ORDER BY measured_at DESC, worktree) AS newest,
            count(*) OVER (PARTITION BY repo) AS n
          FROM factory.worktree_sizes
        )
        SELECT repo, mib, n FROM ranked WHERE newest <= 20 ORDER BY repo, newest`
      const byRepo = new Map<string, WorktreeSizes>()
      for (const raw of rows) {
        const row = SizeRow.parse(raw)
        const found = byRepo.get(row.repo) ?? { repo: row.repo, attempts: row.n, sizesMibNewestFirst: [] }
        found.sizesMibNewestFirst.push(row.mib)
        byRepo.set(row.repo, found)
      }
      return [...byRepo.values()]
    },

    async newestWaitSample() {
      const [raw] = (await tx`SELECT max(at) AS at FROM factory.wait_samples`) as unknown[]
      return z.object({ at: z.date().nullable() }).parse(raw).at
    },

    async recordWaitSample(at, rows, keepSince) {
      for (const row of rows) {
        await tx`
          INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
          VALUES (${at}, ${row.kind}, ${row.project}, ${row.first}, ${row.any})`
      }
      await tx`DELETE FROM factory.wait_samples WHERE at < ${keepSince}`
    },

    async openWaits(alone = false) {
      const rows: unknown[] = await tx`
        SELECT id, issue_id, kind, message FROM ${tx.unsafe(waitsTable(alone))} WHERE to_at IS NULL`
      return rows.map((raw) => {
        const row = OpenWaitRow.parse(raw)
        return { id: row.id, issue: row.issue_id, kind: row.kind, message: row.message }
      })
    },

    async applyWaits(at, plan, keepSince, alone = false) {
      const table = tx.unsafe(waitsTable(alone))
      if (plan.close.length > 0) {
        await tx`UPDATE ${table} SET to_at = ${at} WHERE id IN ${tx([...plan.close])}`
      }
      for (const w of plan.start) {
        await tx`
          INSERT INTO ${tx.unsafe(waitsTable(alone))} (issue_id, project, kind, message, from_at)
          VALUES (${w.issue}, ${w.project}, ${w.kind}, ${w.message}, ${at})`
      }
      await tx`DELETE FROM ${tx.unsafe(waitsTable(alone))} WHERE to_at IS NOT NULL AND to_at < ${keepSince}`
    },
  }
}

async function storedSlots(tx: SQL): Promise<SlotRow[]> {
  const rows: unknown[] = await tx`SELECT * FROM factory.capacity_slots`
  return rows.map((raw): SlotRow => {
    const r = SlotDbRow.parse(raw)
    return {
      id: r.id,
      name: r.name,
      requestedAt: r.requested_at,
      seenAt: r.seen_at,
      slot: r.slot,
      leasedUntil: r.leased_until,
      grantedAt: r.granted_at,
      runMs: r.run_ms,
      rssMib: r.rss_mib,
      peakRssMib: r.peak_rss_mib,
      why: r.why,
      cwd: r.cwd,
      window: r.window_step,
      short: r.short_step,
      mayLeave: r.may_leave,
      passedAt: r.passed_at,
      passedBy: r.passed_by,
      whyKind: r.why_kind,
      waitSplit: r.wait_split,
      host: r.host,
      under: r.under_id,
    }
  })
}
