import type { SQL } from 'bun'
import * as z from 'zod'
import { ISSUE_OUTCOMES, ISSUE_STATES } from '@software-factory/contract'
import type { FinderIssue, FindingLoop } from '../domains/improve/finders.ts'
import type { ClosedFinding } from '../domains/improve/ledger.ts'
import type { DigestIssue } from '../kernel/digest-scope.ts'
import type { IssueId } from '../kernel/ids.ts'
import type { ImproveReads } from '../domains/improve/ports.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'

const DigestRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.enum(ISSUE_STATES),
  title: z.string(),
  kind: z.string().nullable(),
  wait_reason: z.string().nullable(),
  outcome: z.string().nullable(),
  at: z.date(),
  after: z.array(z.string()),
})

const UnfiguredRow = z.object({ key: z.string(), issue: z.string(), title: z.string(), repo: z.string() })

const ClassRow = z.object({
  loop: z.enum(['friction', 'hygiene', 'selfwatch', 'throughput', 'retro', 'telemetry', 'basalt']),
  repo: z.string(),
  class: z.string(),
  issue: z.string(),
  filed_at: z.date(),
  closed_at: z.date().nullable(),
  outcome: z.enum(ISSUE_OUTCOMES).nullable(),
  verdict: z.enum(['moved', 'flat', 'worse', 'unmeasured']).nullable(),
  keys: z.array(z.string()),
})

const FailingStartRow = z.object({
  issue_id: z.string(),
  repo: z.string(),
  first_try_at: z.date(),
  at: z.date(),
  detail: z.string().nullable(),
})

const HostMinuteRow = z.object({
  at: z.date(),
  swap_used_pct: z.number().nullable(),
  processes: z.number().int().nullable(),
})

const CapacityMinuteRow = z.object({
  at: z.date(),
  load: z.number().nullable(),
  load_ceiling: z.number().nullable(),
  leads: z.number().int().nullable(),
  memory_used_pct: z.number().nullable(),
  swap_used_pct: z.number().nullable(),
  swapout_mb_per_300s: z.number().nullable(),
  compressor_mib: z.number().int().nullable(),
  pressure_level: z.number().int().nullable(),
  capacity_lock_waiters: z.number().int().nullable(),
})

const AdmissionRow = z.object({
  at: z.date(),
  issue_id: z.string(),
  load: z.coerce.number().nullable(),
  swapout_mb: z.coerce.number().nullable(),
  swap_used_pct: z.coerce.number().nullable(),
  exempt: z.enum(['lead_host', 'landing']).nullable(),
})

const SlotMinuteRow = z.object({
  at: z.date(),
  live_slots: z.number().int(),
  aim_slots: z.number().int(),
  holders: z.number().int(),
  waiters: z.number().int(),
  class_waiters: z.number().int(),
  load_tripped: z.boolean(),
})

const ClassCpuRow = z.object({
  class: z.string(),
  repo: z.string().nullable(),
  cpu_ms: z.coerce.number(),
  minutes: z.coerce.number().int(),
})

const HostCpuSplitRow = z.object({
  samples: z.coerce.number().int(),
  idle: z.coerce.number().nullable(),
  usr: z.coerce.number().nullable(),
  sys: z.coerce.number().nullable(),
})

const CountRow = z.object({ count: z.coerce.number() })
const OpenRowText = z.object({ paths: z.array(z.string()), what: z.string() })

const EndedWatchRow = z.object({
  issue_id: z.string(),
  repo: z.string(),
  shipped_at: z.date(),
  ended_at: z.date(),
  payload: z.unknown(),
})

const ShipCommits = z.object({
  commits: z.array(z.string()).default([]),
  mergedSha: z.string().nullish(),
  repo: z.string().optional(),
})

const QueueReasonRow = z.object({ kind: z.string(), count: z.coerce.number().int(), since: z.date() })

const WaitRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  reason: z.enum(['timer', 'dependency']),
  wait: z.object({
    since: z.number().int(),
    until: z.string().optional(),
    after: z.array(z.string()).optional(),
    gates: z.array(z.string()).optional(),
  }),
  since_at: z.date().nullable(),
})

const WaitSinceRow = z.object({ id: z.string(), reason: z.string(), since_at: z.date() })

const ClosedRow = z.object({
  issue: z.string(),
  loop: z.enum(['friction', 'hygiene', 'selfwatch', 'throughput', 'retro', 'telemetry', 'basalt']),
  repo: z.string(),
  key: z.string(),
  figure: z.coerce.number().nullable(),
  direction: z.enum(['up', 'down']).nullable(),
  verdict: z.enum(['moved', 'flat', 'worse', 'unmeasured']).nullable(),
  outcome: z.enum(ISSUE_OUTCOMES),
  filed_at: z.date(),
  closed_at: z.date(),
})

const classRows = (rows: unknown[]) =>
  rows.map((raw) => {
    const row = ClassRow.parse(raw)
    const issue: FinderIssue = {
      issue: row.issue,
      filedAt: row.filed_at,
      closedAt: row.closed_at,
      outcome: row.outcome,
      verdict: row.verdict,
      repo: row.repo,
      keys: row.keys,
    }
    return { loop: row.loop, class: row.class, issue }
  })

const NameRepoRow = z.object({ name: z.string(), repo: z.string().nullable() })

/** What the loops that watch the factory read across the work, capacity and host tables. Read-only SQL on the caller's transaction. */
export function improveReads(tx: SQL): ImproveReads {
  // A finding's Issues: filed at its `filed` event, closed at the applied event that moved it to `closed`. An Issue carrying several
  // keys of the class is one row: its verdict is the best of theirs (a figure that moved at one key moved).
  const classes = async (filter: { loop: string } | null) => {
    const rows: unknown[] = await tx`
      SELECT lf.loop, lf.repo, lf.class, i.id AS issue, f.at AS filed_at, i.outcome,
        (SELECT c.at FROM factory.issue_events c WHERE c.issue_id = i.id AND c.result = 'applied' AND c.to_state = 'closed' ORDER BY c.version DESC LIMIT 1) AS closed_at,
        CASE WHEN bool_or(lf.verdict = 'moved') THEN 'moved'
             WHEN bool_or(lf.verdict = 'flat') THEN 'flat'
             WHEN bool_or(lf.verdict = 'worse') THEN 'worse'
             WHEN bool_or(lf.verdict = 'unmeasured') THEN 'unmeasured' END AS verdict,
        array_agg(DISTINCT lf.key ORDER BY lf.key) AS keys
      FROM factory.loop_findings lf
      JOIN factory.issues i ON i.id = lf.issue_id
      JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
      WHERE ${filter === null ? tx`lf.loop IN ('friction', 'hygiene', 'selfwatch', 'throughput', 'retro', 'telemetry', 'basalt')` : tx`lf.loop = ${filter.loop}`}
      GROUP BY lf.loop, lf.repo, lf.class, i.id, f.at, i.outcome
      ORDER BY lf.loop, lf.class, i.id`
    return classRows(rows)
  }

  return {
    async digestIssues(since) {
      // An Issue's `at` is when it entered its state, a closed one's its `closed_at` (the applied event that closed it). The row's `kind`
      // and `closed_at` are read where the projection set them; a row without them takes the events' values, which is the same answer.
      // A closed Issue that closed before `since` is cut by its `closed_at`, so no lateral runs over the closed history.
      const rows: unknown[] = await tx`
        SELECT i.id, i.repo, i.state,
          (SELECT f.payload->>'title' FROM factory.issue_events f WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1) AS title,
          i.wait_reason, i.outcome,
          COALESCE(i.kind, (SELECT k.payload->>'kind' FROM factory.issue_events k WHERE k.issue_id = i.id AND k.kind = 'settled' AND k.result = 'applied' ORDER BY k.version DESC LIMIT 1),
            (SELECT f.payload->>'kind' FROM factory.issue_events f WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1)) AS kind,
          CASE WHEN i.state = 'closed' AND i.closed_at IS NOT NULL THEN i.closed_at
            ELSE COALESCE(s.at, (SELECT f.at FROM factory.issue_events f WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1)) END AS at,
          COALESCE((SELECT array_agg(e.after_issue ORDER BY e.after_issue) FROM factory.planning_edges e WHERE e.issue_id = i.id AND e.satisfied_at IS NULL AND e.kind IN ('after', 'needs')), '{}') AS after
        FROM factory.issues i
        LEFT JOIN LATERAL (
          SELECT x.at FROM factory.issue_events x
          WHERE (i.state <> 'closed' OR i.closed_at IS NULL) AND x.issue_id = i.id AND x.result = 'applied' AND x.to_state IS DISTINCT FROM x.from_state
          ORDER BY x.version DESC LIMIT 1
        ) s ON true
        WHERE (i.state <> 'closed' OR COALESCE(i.closed_at, s.at, (SELECT f.at FROM factory.issue_events f WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1)) >= ${since})
          AND EXISTS (SELECT 1 FROM factory.issue_events f WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1)
        ORDER BY i.id`
      return rows.map((raw): DigestIssue => {
        const row = DigestRow.parse(raw)
        return {
          id: row.id as IssueId,
          repo: row.repo,
          state: row.state,
          title: row.title,
          kind: row.kind ?? 'chore',
          waitReason: row.state === 'waiting' ? row.wait_reason : null,
          outcome: row.outcome,
          at: row.at,
          after: row.after as IssueId[],
        }
      })
    },

    async openWaits(repo) {
      // The wait is what the Issue's last applied event made (as planning reads it); the Issues it is after, with their close.
      const rows: unknown[] = await tx`
        SELECT i.id, f.payload->>'title' AS title, i.wait_reason AS reason, e.wait,
          (SELECT s.at FROM factory.issue_events s WHERE s.issue_id = i.id AND s.result = 'applied' AND s.version = (e.wait->>'since')::int LIMIT 1) AS since_at
        FROM factory.issues i
        JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
        JOIN LATERAL (
          SELECT wait FROM factory.issue_events x
          WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
        ) e ON true
        WHERE i.state = 'waiting' AND i.wait_reason IN ('timer', 'dependency') AND i.repo = ${repo}
        ORDER BY i.id`
      const waits = rows.map((raw) => WaitRowSchema.parse(raw))
      const afters = [...new Set(waits.flatMap((w) => w.wait.after ?? []))]
      const closed = new Map<string, Date>()
      if (afters.length > 0) {
        const closes: { id: string; closed_at: Date | null }[] = await tx`
          SELECT i.id,
            (SELECT c.at FROM factory.issue_events c WHERE c.issue_id = i.id AND c.result = 'applied' AND c.to_state = 'closed' ORDER BY c.version DESC LIMIT 1) AS closed_at
          FROM factory.issues i WHERE i.state = 'closed' AND i.id IN ${tx(afters)}`
        for (const row of closes) if (row.closed_at) closed.set(row.id, row.closed_at)
      }
      const gated = waits.filter((w) => w.wait.gates?.length).map((w) => w.id)
      const gates: { issue_id: string; name: string; passed_at: Date | null }[] =
        gated.length === 0
          ? []
          : await tx`
              SELECT issue_id, kind || ':' || ref AS name, passed_at FROM factory.planning_gates
              WHERE issue_id IN ${tx(gated)}`
      const passedAt = (issue: string, name: string): Date | null =>
        gates.find((g) => g.issue_id === issue && g.name === name)?.passed_at ?? null
      return waits.map((w) => ({
        issue: w.id,
        title: w.title,
        reason: w.reason,
        since: w.wait.since,
        sinceAt: w.since_at ?? new Date(0),
        until: w.wait.until ?? null,
        after: [
          ...(w.wait.after ?? []).map((id) => ({ issue: id, closedAt: closed.get(id) ?? null })),
          ...(w.wait.gates ?? []).map((name) => ({ issue: name, closedAt: passedAt(w.id, name) })),
        ],
      }))
    },

    async waitingSince(repo) {
      // as `openWaits`: the wait of the last applied event, begun at the time of the event it names
      const rows: unknown[] = await tx`
        SELECT i.id, i.wait_reason AS reason, s.at AS since_at
        FROM factory.issues i
        JOIN LATERAL (
          SELECT wait FROM factory.issue_events x
          WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
        ) e ON true
        JOIN factory.issue_events s ON s.issue_id = i.id AND s.result = 'applied' AND s.version = (e.wait->>'since')::int
        WHERE i.state = 'waiting' AND i.repo = ${repo}
        ORDER BY i.id`
      return rows.map((raw) => {
        const row = WaitSinceRow.parse(raw)
        return { issue: row.id, reason: row.reason, since: row.since_at }
      })
    },

    async failingStarts() {
      // as the Issue's summary reads it (`read/issues.ts`): an attempt with no lead whose open start failed last
      const rows: unknown[] = await tx`
        SELECT a.issue_id, i.repo, a.first_try_at, r.at, r.detail
        FROM factory.lead_attempts a
        JOIN factory.issues i ON i.id = a.issue_id AND i.state <> 'closed'
        JOIN factory.issue_effects e ON e.issue_id = a.issue_id AND e.kind = 'start_lead'
          AND (e.payload->>'attempt')::int = a.attempt AND e.done_at IS NULL AND e.cancelled_at IS NULL
        JOIN LATERAL (
          SELECT x.at, x.ok, x.detail FROM factory.issue_effect_runs x WHERE x.effect_key = e.key ORDER BY x.id DESC LIMIT 1
        ) r ON NOT r.ok
        WHERE a.started_at IS NULL AND a.gone_at IS NULL
        ORDER BY a.first_try_at, a.issue_id`
      return rows.map((raw) => {
        const row = FailingStartRow.parse(raw)
        return { issue: row.issue_id, repo: row.repo, since: row.first_try_at, at: row.at, detail: row.detail ?? '' }
      })
    },

    async hostMinutes(since) {
      const rows: unknown[] = await tx`
        SELECT at, factory.share_pct(swap_used_bytes, ram_bytes) AS swap_used_pct, processes FROM factory.host_samples WHERE at >= ${since} ORDER BY at`
      return rows.map((raw) => {
        const row = HostMinuteRow.parse(raw)
        return { at: row.at, swapUsedPct: row.swap_used_pct, processes: row.processes }
      })
    },

    async capacityMinutes(since) {
      const rows: unknown[] = await tx`
        SELECT at, load, load_ceiling, leads, factory.share_pct(memory_used_bytes, ram_bytes) AS memory_used_pct,
          factory.share_pct(swap_used_bytes, ram_bytes) AS swap_used_pct, swapout_mb_per_300s, compressor_mib, pressure_level, capacity_lock_waiters
        FROM factory.host_samples WHERE at >= ${since} ORDER BY at`
      return rows.map((raw) => {
        const row = CapacityMinuteRow.parse(raw)
        return {
          at: row.at,
          load: row.load,
          loadCeiling: row.load_ceiling,
          leads: row.leads,
          memoryUsedPct: row.memory_used_pct,
          swapUsedPct: row.swap_used_pct,
          swapoutMbPer300s: row.swapout_mb_per_300s,
          compressorMib: row.compressor_mib,
          pressureLevel: row.pressure_level,
          lockWaiters: row.capacity_lock_waiters,
        }
      })
    },

    async admissions(since) {
      const rows: unknown[] = await tx`
        SELECT at, issue_id, payload->>'load' AS load, payload->'memory'->>'swapoutMbPer300s' AS swapout_mb,
          payload->'memory'->>'swapUsedPct' AS swap_used_pct, payload->>'exempt' AS exempt
        FROM factory.issue_events WHERE kind = 'admitted' AND result = 'applied' AND at >= ${since} ORDER BY at`
      return rows.map((raw) => {
        const row = AdmissionRow.parse(raw)
        const memory =
          row.swapout_mb === null || row.swap_used_pct === null
            ? null
            : { swapoutMbPer300s: row.swapout_mb, swapUsedPct: row.swap_used_pct }
        return { at: row.at, issue: row.issue_id, load: row.load, memory, exempt: row.exempt }
      })
    },

    async slotMinutes(since) {
      const rows: unknown[] = await tx`
        SELECT at, live_slots, aim_slots, holders, waiters, class_waiters, load_tripped FROM factory.slot_shadow WHERE at >= ${since} ORDER BY at`
      return rows.map((raw) => {
        const row = SlotMinuteRow.parse(raw)
        return {
          at: row.at,
          liveSlots: row.live_slots,
          aimSlots: row.aim_slots,
          holders: row.holders,
          waiters: row.waiters,
          classWaiters: row.class_waiters,
          loadTripped: row.load_tripped,
        }
      })
    },

    async queueReasons() {
      const rows: unknown[] = await tx`
        SELECT kind, count(*) AS count, min(from_at) AS since FROM factory.queue_intervals WHERE to_at IS NULL
        GROUP BY kind ORDER BY count(*) DESC, kind`
      return rows.map((raw) => QueueReasonRow.parse(raw))
    },

    async endedWatches(span, limit) {
      // A watch that ended with a verdict, the newest accepted ship of its attempt and that ship's commits evidence (as `lastShip` reads it).
      const rows: unknown[] = await tx`
        SELECT w.issue_id, i.repo, s.at AS shipped_at, w.answered_at AS ended_at, e.payload
        FROM factory.quality_watches w
        JOIN factory.issues i ON i.id = w.issue_id
        JOIN LATERAL (
          SELECT q.event_key, q.at FROM factory.quality_ships q
          WHERE q.issue_id = w.issue_id AND q.attempt = w.attempt AND q.result = 'accepted'
          ORDER BY q.at DESC, q.id DESC LIMIT 1
        ) s ON true
        LEFT JOIN factory.quality_evidence e ON e.source_key = s.event_key AND e.kind = 'commits'
        WHERE w.answer IN ('passed', 'regressed') AND w.answered_at >= ${span.from} AND w.answered_at <= ${span.to}
        ORDER BY w.answered_at DESC LIMIT ${limit}`
      return rows.map((raw) => {
        const row = EndedWatchRow.parse(raw)
        const shipped = ShipCommits.safeParse(row.payload)
        const commit = shipped.success ? (shipped.data.mergedSha ?? shipped.data.commits.at(-1) ?? null) : null
        return {
          issue: row.issue_id,
          // a ship that named another repo landed there
          repo: (shipped.success && shipped.data.repo) || row.repo,
          commit,
          shippedAt: row.shipped_at,
          endedAt: row.ended_at,
        }
      })
    },

    async filedIntoPlan(plan, actor, since) {
      const rows: unknown[] = await tx`
        SELECT count(*) AS count FROM factory.issue_events
        WHERE kind = 'filed' AND result = 'applied' AND actor = ${actor} AND payload->>'plan' = ${plan} AND at >= ${since}`
      return CountRow.parse(rows[0]).count
    },

    async openRowTexts(project, exceptPlan) {
      // the plan folder's open rows, and the rows of docs/plan.yaml whose Issue (the adopted one, else the filed one) is not closed
      const rows: unknown[] = await tx`
        SELECT to_json(r.paths) AS paths, concat_ws(' ', r.facts->>'what', r.facts->>'change') AS what
        FROM factory.plan_rows r WHERE r.project = ${project} AND r.plan <> ${exceptPlan} AND r.open
        UNION ALL
        SELECT '[]'::json, concat_ws(' ', l.row->'facts'->>'what', l.row->'facts'->>'change')
        FROM factory.planning_projects p
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p.plan->'rows', '[]'::jsonb)) AS l(row)
        LEFT JOIN factory.planning_filed_rows f ON f.project = p.name AND f.row_key = l.row->>'key'
        LEFT JOIN factory.issues i ON i.id = COALESCE('issue_' || (l.row->>'issue'), f.issue_id)
        WHERE p.name = ${project} AND (i.id IS NULL OR i.state <> 'closed')`
      return rows.map((raw) => OpenRowText.parse(raw))
    },

    async classCpu(since) {
      // one minute set for the groups, the divisor and the host split: the minutes with a class CPU figure (none at the first
      // snapshot after a restart) and a parsed `top` header, so the CPU accounting nets one against the other over the same minutes
      const rows: unknown[] = await tx`
        WITH covered AS (
          SELECT h.at, h.cpu_idle_pct, h.cpu_user_pct, h.cpu_sys_pct FROM factory.host_samples h
          WHERE h.at >= ${since} AND h.cpu_idle_pct IS NOT NULL AND h.cpu_user_pct IS NOT NULL AND h.cpu_sys_pct IS NOT NULL
            AND EXISTS (SELECT 1 FROM factory.host_class_samples c WHERE c.at = h.at AND c.cpu_ms IS NOT NULL)
        )
        SELECT c.class, c.repo, sum(c.cpu_ms) AS cpu_ms, (SELECT count(*) FROM covered) AS minutes
        FROM factory.host_class_samples c WHERE c.at IN (SELECT at FROM covered) AND c.cpu_ms IS NOT NULL
          AND c.class <> 'unseen'
        GROUP BY c.class, c.repo ORDER BY sum(c.cpu_ms) DESC`
      const parsed = rows.map((raw) => ClassCpuRow.parse(raw))
      const split: unknown[] = await tx`
        SELECT count(*) AS samples, avg(h.cpu_idle_pct) AS idle, avg(h.cpu_user_pct) AS usr, avg(h.cpu_sys_pct) AS sys
        FROM factory.host_samples h
        WHERE h.at >= ${since} AND h.cpu_idle_pct IS NOT NULL AND h.cpu_user_pct IS NOT NULL AND h.cpu_sys_pct IS NOT NULL
          AND EXISTS (SELECT 1 FROM factory.host_class_samples c WHERE c.at = h.at AND c.cpu_ms IS NOT NULL)`
      const header = HostCpuSplitRow.parse(split[0])
      return {
        minutes: parsed[0]?.minutes ?? 0,
        rows: parsed.map((row) => ({ class: row.class, repo: row.repo, cpuMs: row.cpu_ms })),
        host:
          header.samples === 0 || header.idle === null || header.usr === null || header.sys === null
            ? null
            : { samples: header.samples, idlePct: header.idle, userPct: header.usr, sysPct: header.sys },
      }
    },

    async closedFindings(loop, repo) {
      // a closed Issue's closing is its applied event into `closed`; the newest closed Issue of each key is what a signal says "last time" of
      const rows: unknown[] = await tx`
        WITH closed AS (
          SELECT lf.issue_id AS issue, lf.loop, lf.repo, lf.key, lf.figure, lf.direction, lf.verdict, i.outcome, lf.filed_at,
            (SELECT c.at FROM factory.issue_events c WHERE c.issue_id = i.id AND c.result = 'applied' AND c.to_state = 'closed'
              ORDER BY c.version DESC LIMIT 1) AS closed_at
          FROM factory.loop_findings lf JOIN factory.issues i ON i.id = lf.issue_id
          WHERE lf.loop = ${loop} AND i.state = 'closed' AND (${repo ?? null}::text IS NULL OR lf.repo = ${repo ?? null}))
        SELECT * FROM closed
        WHERE closed_at IS NOT NULL AND (verdict IS NULL OR issue IN (
          SELECT DISTINCT ON (key) issue FROM closed ORDER BY key, filed_at DESC, issue DESC))
        ORDER BY filed_at, issue`
      return rows.map((raw): ClosedFinding => {
        const row = ClosedRow.parse(raw)
        return {
          issue: row.issue,
          loop: row.loop,
          repo: row.repo,
          key: row.key,
          figure: row.figure,
          direction: row.direction,
          verdict: row.verdict,
          outcome: row.outcome,
          filedAt: row.filed_at,
          closedAt: row.closed_at,
        }
      })
    },

    async unfiguredFindings(loop, since) {
      const rows: unknown[] = await tx`
        SELECT lf.key, lf.issue_id AS issue, i.title, i.repo
        FROM factory.loop_findings lf JOIN factory.issues i ON i.id = lf.issue_id
        WHERE lf.loop = ${loop} AND lf.figure IS NULL AND lf.filed_at >= ${since}
        ORDER BY lf.filed_at DESC, lf.issue_id DESC, lf.key`
      const open = await loadOpenProjects(tx)
      return rows.map((raw) => {
        const { key, issue, title, repo } = UnfiguredRow.parse(raw)
        // the retro Issue is this repo's, which the read token reads: a work repo's title stays out of its text
        return { key, issue, title: isWorkRepo(repo, open) ? null : title }
      })
    },

    async pausedRepos() {
      const rows: unknown[] = await tx`
        SELECT s.project AS name, p.repo FROM factory.capacity_queue_states s
        LEFT JOIN factory.planning_projects p ON p.name = s.project
        WHERE s.paused AND s.state = 'drain' AND s.until IS NULL`
      return rows.flatMap((raw) => {
        const row = NameRepoRow.parse(raw)
        return row.repo === null ? [row.name] : [row.name, row.repo]
      })
    },

    async classIssues(loop) {
      const out: Record<string, FinderIssue[]> = {}
      for (const row of await classes({ loop })) (out[row.class] ??= []).push(row.issue)
      return out
    },

    async allClassIssues() {
      const groups = new Map<string, { loop: FindingLoop; class: string; issues: FinderIssue[] }>()
      for (const row of await classes(null)) {
        const id = `${row.loop}\u0000${row.class}`
        const group = groups.get(id) ?? { loop: row.loop, class: row.class, issues: [] }
        group.issues.push(row.issue)
        groups.set(id, group)
      }
      return [...groups.values()]
    },
  }
}
