import type { SQL } from 'bun'
import * as z from 'zod'
import type { AcceptanceEvidence, CiEvidence, CommitsEvidence, ReviewEvidence } from '../../domains/quality/evidence.ts'
import type {
  OpenWatch,
  QualityStore,
  QualityView,
  StoredEvidence,
  WatchAnswer,
  WatchRecord,
} from '../../domains/quality/store.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'
import { unansweredMarks } from '../postgres/mark-store.ts'

/** How long a regression of another Issue's watch is taken as a red its lead still owns, unless a pass answered it. */
const OPEN_REGRESSION_MS = 24 * 60 * 60_000

const OUTCOME = z.enum(['green', 'red', 'blocked'])
const CheckList = z.array(
  z.object({
    name: z.string(),
    ok: z.boolean(),
    detail: z.string(),
    inherited: z.boolean().optional(),
    unread: z.boolean().optional(),
    unreadCode: z.string().optional(),
  }),
)

const WatchRow = z.object({
  key: z.string(),
  issue_id: z.string(),
  attempt: z.number().int(),
  watch: z.number().int(),
  started_at: z.date(),
  // bigint arrives as a string
  window_ms: z.coerce.number().int(),
  answer: z.enum(['passed', 'regressed', 'ended']).nullable(),
})

const watchOf = (raw: unknown): WatchRecord => {
  const row = WatchRow.parse(raw)
  return {
    key: row.key as Key,
    issueId: row.issue_id as IssueId,
    attempt: row.attempt,
    watch: row.watch,
    startedAt: row.started_at,
    windowMs: row.window_ms,
    answer: row.answer,
  }
}

const ShipRow = z.object({
  id: z.string(),
  attempt: z.number().int(),
  event_key: z.string(),
  at: z.date(),
  result: z.enum(['accepted', 'refused']),
  detail: z.string().nullable(),
  reported: z.array(z.string()),
  live_seen_at: z.date().nullable(),
  live_seen_by: z.enum(['ship', 'watch', 'verify']).nullable(),
  live_commit: z.string().nullable(),
})

const EvidenceRow = z.object({
  id: z.string(),
  source_key: z.string(),
  kind: z.enum(['commits', 'review', 'acceptance', 'ci']),
  payload: z.unknown(),
})

const UndisposedRow = z.object({
  id: z.string(),
  artifact_id: z.string(),
  revision: z.number().int(),
  quote: z.string(),
})

/** The payloads are this adapter's own writes: checked for their shape only, as `work-store` does for waits. */
const evidenceOf = (raw: unknown): StoredEvidence => {
  const row = EvidenceRow.parse(raw)
  switch (row.kind) {
    case 'commits':
      return { id: row.id, kind: 'commits', payload: row.payload as CommitsEvidence }
    case 'review':
      return { id: row.id, kind: 'review', payload: row.payload as ReviewEvidence }
    case 'acceptance':
      return { id: row.id, kind: 'acceptance', payload: row.payload as AcceptanceEvidence }
    case 'ci':
      return { id: row.id, kind: 'ci', payload: row.payload as CiEvidence }
  }
}

/** A `factory.loop_findings` row that is upkeep: a library bump or a dependency update. */
export const UPKEEP_FINDING = "loop = 'basalt' OR (loop = 'hygiene' AND key = 'deps')"

/** The quality domain's tables on one transaction's connection. */
export function postgresQualityStore(tx: SQL): QualityStore {
  return {
    async shipAccepted(eventKey) {
      const [row] = await tx`
        SELECT 1 AS found FROM factory.quality_ships WHERE event_key = ${eventKey} AND result = 'accepted'`
      return row !== undefined
    },

    async specSubmitted(issueId) {
      const [row] = await tx`
        SELECT 1 AS found FROM factory.artifacts WHERE issue_id = ${issueId} AND kind = 'spec' LIMIT 1`
      return row !== undefined
    },

    async undisposedAnnotations(issueId) {
      const rows: unknown[] = await tx`
        SELECT n.id, n.artifact_id, n.revision, n.quote
        FROM factory.annotations n
        JOIN factory.artifacts a ON a.id = n.artifact_id
        WHERE a.issue_id = ${issueId} AND a.kind IN ('spec', 'concept') AND n.author = 'owner' AND n.disposition IS NULL
        ORDER BY n.at, n.id`
      return rows.map((raw) => {
        const row = UndisposedRow.parse(raw)
        return { id: row.id, artifact: row.artifact_id, revision: row.revision, quote: row.quote }
      })
    },

    undisposedMarks: (issueId) => unansweredMarks(tx, issueId),

    async onlyUpkeepFindings(issueId) {
      const [row] = await tx`
        SELECT bool_and(${tx.unsafe(UPKEEP_FINDING)}) AS only
        FROM factory.loop_findings WHERE issue_id = ${issueId}`
      return row?.only === true
    },

    async recordShip(ship, evidence) {
      const rows = await tx`
        INSERT INTO factory.quality_ships (id, issue_id, attempt, event_key, at, result, detail, reported)
        VALUES (${ship.id}, ${ship.issueId}, ${ship.attempt}, ${ship.eventKey}, ${ship.at}, ${ship.result},
                ${ship.detail}, ${ship.reported})
        ON CONFLICT DO NOTHING
        RETURNING id`
      if (rows.length === 0) return
      for (const one of evidence) {
        await tx`
          INSERT INTO factory.quality_evidence (id, issue_id, attempt, source_key, kind, at, payload)
          VALUES (${one.id}, ${ship.issueId}, ${ship.attempt}, ${ship.eventKey}, ${one.kind}, ${ship.at},
                  ${one.payload})
          ON CONFLICT DO NOTHING`
      }
    },

    async stateAcceptance(eventKey, acceptance) {
      await tx`
        UPDATE factory.quality_evidence SET payload = ${acceptance}
        WHERE source_key = ${eventKey} AND kind = 'acceptance' AND jsonb_array_length(payload->'statements') = 0`
    },

    async refusedShips(issueId, attempt) {
      const [row] = await tx`
        SELECT count(*) AS n FROM factory.quality_ships
        WHERE issue_id = ${issueId} AND attempt = ${attempt} AND result = 'refused'
          -- an ordering slip (not deployed yet, shipped twice, a Decision still open) moves no lead up
          AND NOT coalesce(
            (starts_with(detail, 'ship refused: deployed ') AND strpos(detail, ' does not hold ') > 0)
              OR starts_with(detail, 'it shipped: the watch is on')
              OR starts_with(detail, 'it waits for the answer to a Decision'),
            false)`
      return z.object({ n: z.coerce.number().int() }).parse(row).n
    },

    async shippedPicture(issueId) {
      const [row] = await tx`
        SELECT payload->>'picture' AS picture FROM factory.issue_events
        WHERE issue_id = ${issueId} AND kind = 'shipped' AND result = 'applied' AND payload->>'picture' IS NOT NULL
        ORDER BY at DESC, id DESC LIMIT 1`
      return row ? z.object({ picture: z.string() }).parse(row).picture : null
    },

    async picturesNamedSince(since) {
      const rows: unknown[] = await tx`
        SELECT payload->>'picture' AS picture FROM factory.issue_events
        WHERE kind = 'shipped' AND result = 'applied' AND at >= ${since} AND payload->>'picture' IS NOT NULL`
      return rows.map((row) => z.object({ picture: z.string() }).parse(row).picture)
    },

    async lastShip(issueId, attempt) {
      const [ship] = await tx`
        SELECT event_key, at FROM factory.quality_ships
        WHERE issue_id = ${issueId} AND attempt = ${attempt} AND result = 'accepted'
        ORDER BY at DESC, id DESC LIMIT 1`
      if (!ship) return null
      const found = z.object({ event_key: z.string(), at: z.date() }).parse(ship)
      const [row] = await tx`
        SELECT id, source_key, kind, payload FROM factory.quality_evidence
        WHERE source_key = ${found.event_key} AND kind = 'commits'`
      return {
        eventKey: found.event_key as Key,
        at: found.at,
        commits: row ? (evidenceOf(row).payload as CommitsEvidence) : null,
      }
    },

    async sawLive(eventKey, live) {
      await tx`
        UPDATE factory.quality_ships
        SET live_seen_at = ${live.at}, live_seen_by = ${live.by}, live_commit = ${live.commit ?? null}
        WHERE event_key = ${eventKey} AND result = 'accepted' AND live_seen_at IS NULL`
    },

    async baselineChecks({ repo, before, exceptIssue }) {
      const [row] = await tx`
        SELECT c.checks FROM factory.quality_checks c
        JOIN factory.quality_watches w ON w.key = c.watch_key
        JOIN factory.issues i ON i.id = w.issue_id
        WHERE i.repo = ${repo} AND w.issue_id <> ${exceptIssue} AND c.at < ${before} AND c.outcome <> 'blocked'
          AND NOT EXISTS (
            SELECT 1 FROM factory.quality_evidence q
            WHERE q.kind = 'commits' AND q.payload->>'repo' IS NOT NULL AND q.source_key = (
              SELECT s.event_key FROM factory.quality_ships s
              WHERE s.issue_id = w.issue_id AND s.result = 'accepted' AND s.at <= w.started_at
              ORDER BY s.at DESC, s.id DESC LIMIT 1))
        ORDER BY c.at DESC LIMIT 1`
      return row ? CheckList.parse(z.object({ checks: z.unknown() }).parse(row).checks) : null
    },

    async pushOnlyWorkflow({ repo, branch, since }) {
      const [row] = await tx`
        SELECT EXISTS (SELECT 1 FROM factory.ci_runs WHERE repo = ${repo}) AS known,
          EXISTS (
            SELECT 1 FROM factory.ci_runs p
            WHERE p.repo = ${repo} AND p.event = 'push' AND p.head_branch = ${branch} AND p.finished_at >= ${since}
              AND NOT EXISTS (
                SELECT 1 FROM factory.ci_runs q
                WHERE q.repo = p.repo AND q.workflow = p.workflow AND q.event = 'pull_request')) AS push_only`
      const found = z.object({ known: z.boolean(), push_only: z.boolean() }).parse(row)
      return found.known ? found.push_only : null
    },

    async openRegressionChecks({ repo, exceptIssue, now }) {
      const rows = await tx`
        SELECT last.checks FROM factory.quality_watches w
        JOIN factory.issues i ON i.id = w.issue_id
        JOIN LATERAL (
          SELECT checks FROM factory.quality_checks WHERE watch_key = w.key ORDER BY n DESC LIMIT 1) last ON true
        WHERE i.repo = ${repo} AND w.issue_id <> ${exceptIssue} AND w.answer = 'regressed'
          AND NOT EXISTS (
            SELECT 1 FROM factory.quality_evidence q
            WHERE q.kind = 'commits' AND q.payload->>'repo' IS NOT NULL AND q.source_key = (
              SELECT s.event_key FROM factory.quality_ships s
              WHERE s.issue_id = w.issue_id AND s.result = 'accepted' AND s.at <= w.started_at
              ORDER BY s.at DESC, s.id DESC LIMIT 1))
          AND w.watch = (SELECT max(r.watch) FROM factory.quality_watches r WHERE r.issue_id = w.issue_id AND r.answer = 'regressed')
          AND w.answered_at <= ${now} AND w.answered_at > ${new Date(now.getTime() - OPEN_REGRESSION_MS)}
          AND NOT EXISTS (
            SELECT 1 FROM factory.quality_watches later
            WHERE later.issue_id = w.issue_id AND later.answer = 'passed' AND later.answered_at > w.answered_at)`
      return rows.flatMap((row: unknown) => CheckList.parse(z.object({ checks: z.unknown() }).parse(row).checks))
    },

    async openWatch(watch) {
      const rows = await tx`
        INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms)
        VALUES (${watch.key}, ${watch.issueId}, ${watch.attempt}, ${watch.watch}, ${watch.startedAt}, ${watch.windowMs})
        ON CONFLICT DO NOTHING
        RETURNING key`
      return rows.length > 0
    },

    async openWatches(now) {
      const rows = await tx`
        SELECT key, issue_id, attempt, watch, started_at, window_ms::text AS window_ms, answer
        FROM factory.quality_watches
        WHERE answer IS NULL AND (claimed_until IS NULL OR claimed_until <= ${now})
        ORDER BY started_at, key`
      const watches: OpenWatch[] = []
      for (const row of rows) {
        const watch = watchOf(row)
        const runs = await tx`
          SELECT at, outcome FROM factory.quality_checks WHERE watch_key = ${watch.key} ORDER BY n`
        watches.push({
          ...watch,
          ran: runs.map((run: unknown) => {
            const parsed = z.object({ at: z.date(), outcome: OUTCOME }).parse(run)
            return { at: parsed.at, outcome: parsed.outcome }
          }),
        })
      }
      return watches
    },

    async claimWatch(key, now, until) {
      const rows = await tx`
        UPDATE factory.quality_watches SET claimed_until = ${until}
        WHERE key = ${key} AND answer IS NULL AND (claimed_until IS NULL OR claimed_until <= ${now})
        RETURNING key`
      return rows.length > 0
    },

    async releaseWatch(key) {
      await tx`UPDATE factory.quality_watches SET claimed_until = NULL WHERE key = ${key}`
    },

    async releaseDeadClaims() {
      const rows: unknown[] = await tx`
        UPDATE factory.quality_watches SET claimed_until = NULL
        WHERE claimed_until IS NOT NULL AND answer IS NULL
        RETURNING key`
      return rows.length
    },

    async recordCheck(input) {
      const [next] = await tx`
        SELECT coalesce(max(n), 0) + 1 AS n FROM factory.quality_checks WHERE watch_key = ${input.watch}`
      const n = z.object({ n: z.coerce.number().int() }).parse(next).n
      await tx`
        INSERT INTO factory.quality_checks (watch_key, n, at, outcome, checks)
        VALUES (${input.watch}, ${n}, ${input.at}, ${input.outcome}, ${input.checks})`
    },

    async answerWatch(key, answer: WatchAnswer, at) {
      await tx`UPDATE factory.quality_watches SET answer = ${answer}, answered_at = ${at}, claimed_until = NULL WHERE key = ${key}`
    },

    async landedShas(issueId) {
      const rows = await tx`
        SELECT s.reported, e.id, e.source_key, e.kind, e.payload
        FROM factory.quality_ships s
        LEFT JOIN factory.quality_evidence e ON e.source_key = s.event_key AND e.issue_id = s.issue_id AND e.kind = 'commits'
        WHERE s.issue_id = ${issueId} AND s.result = 'accepted'`
      return rows.flatMap((row: unknown) => {
        const { reported, id } = z.object({ reported: z.array(z.string()), id: z.string().nullable() }).parse(row)
        if (id === null) return reported
        const { commits, branchCommits = [], mergedSha } = evidenceOf(row).payload as CommitsEvidence
        return [...reported, ...commits, ...branchCommits, ...(mergedSha ? [mergedSha] : [])]
      })
    },

    async view(issueId): Promise<QualityView> {
      const ships = await tx`
        SELECT id, attempt, event_key, at, result, detail, reported, live_seen_at, live_seen_by, live_commit
        FROM factory.quality_ships
        WHERE issue_id = ${issueId} ORDER BY at, id`
      const evidence = await tx`
        SELECT id, source_key, kind, payload FROM factory.quality_evidence WHERE issue_id = ${issueId} ORDER BY at, id`
      const stored = evidence.map((row: unknown) => ({
        source: EvidenceRow.parse(row).source_key,
        one: evidenceOf(row),
      }))
      const watchRows = await tx`
        SELECT key, issue_id, attempt, watch, started_at, window_ms::text AS window_ms, answer
        FROM factory.quality_watches WHERE issue_id = ${issueId} ORDER BY watch`
      const watches = []
      for (const row of watchRows) {
        const watch = watchOf(row)
        const runs = await tx`
          SELECT n, at, outcome, checks FROM factory.quality_checks WHERE watch_key = ${watch.key} ORDER BY n`
        watches.push({
          ...watch,
          checks: runs.map((run: unknown) => {
            const parsed = z
              .object({ n: z.number().int(), at: z.date(), outcome: OUTCOME, checks: CheckList })
              .parse(run)
            return { n: parsed.n, at: parsed.at, outcome: parsed.outcome, checks: parsed.checks }
          }),
        })
      }
      return {
        ships: ships.map((row: unknown) => {
          const ship = ShipRow.parse(row)
          return {
            id: ship.id,
            attempt: ship.attempt,
            eventKey: ship.event_key as Key,
            at: ship.at,
            result: ship.result,
            detail: ship.detail,
            reported: ship.reported,
            ...(ship.live_seen_at && ship.live_seen_by
              ? {
                  live: {
                    at: ship.live_seen_at,
                    by: ship.live_seen_by,
                    ...(ship.live_commit ? { commit: ship.live_commit } : {}),
                  },
                }
              : {}),
            evidence: stored
              .filter((e: { source: string }) => e.source === ship.event_key)
              .map((e: { one: StoredEvidence }) => e.one),
          }
        }),
        watches,
      }
    },
  }
}
