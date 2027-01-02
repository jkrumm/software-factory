import { amendedText, type SheetRecord } from '../../kernel/sheet.ts'
import { EFFORTS, TIERS } from '@software-factory/contract'
import { EVENT_KINDS, isRetiredKind } from '@software-factory/contract/spool'
import type { SQL } from 'bun'
import * as z from 'zod'
import {
  FINALIZE_STEPS,
  type AuthMarkRow,
  type Delivery,
  type Finalization,
  type FinalizeStep,
  type LeadAttempt,
  type RemoteAttempt,
  type LeadStore,
} from '../../domains/leads/ports.ts'
import { INCIDENT_GAP_MS } from '../../domains/leads/apierror.ts'
import type { HookFact } from '../../domains/leads/session.ts'
import { type IssueId } from '../../kernel/ids.ts'

const AttemptRow = z.object({
  issue_id: z.string(),
  attempt: z.number().int(),
  branch: z.string(),
  account: z.string().nullable(),
  moved_from: z.string().nullable(),
  host: z.string().nullable(),
  repo_path: z.string().nullable(),
  worktree_path: z.string().nullable(),
  base_sha: z.string().nullable(),
  terminal: z.string().nullable(),
  tab: z.string().nullable(),
  space: z.string().nullable(),
  first_try_at: z.date(),
  tries: z.number().int(),
  started_at: z.date().nullable(),
  gone_at: z.date().nullable(),
  dormant_at: z.date().nullable(),
  revive_tries: z.number().int(),
  tier: z.enum(TIERS).nullable(),
  effort: z.enum(EFFORTS).nullable(),
  program: z.string().nullable(),
  outlived_at: z.date().nullable(),
})

const RemoteRow = z.object({
  issue_id: z.string(),
  attempt: z.number().int(),
  host: z.string(),
  repo: z.string(),
  branch: z.string(),
})

const remoteOf = (raw: unknown): RemoteAttempt => {
  const row = RemoteRow.parse(raw)
  return {
    issueId: row.issue_id as IssueId,
    attempt: row.attempt,
    host: row.host,
    repo: row.repo,
    branch: row.branch,
  }
}

const FiledReportRow = z.object({
  id: z.string(),
  title: z.string(),
})

const attemptOf = (raw: unknown): LeadAttempt => {
  const row = AttemptRow.parse(raw)
  return {
    issueId: row.issue_id as IssueId,
    attempt: row.attempt,
    branch: row.branch,
    account: row.account,
    movedFrom: row.moved_from,
    host: row.host,
    repoPath: row.repo_path,
    worktreePath: row.worktree_path,
    baseSha: row.base_sha,
    terminal: row.terminal,
    tab: row.tab,
    space: row.space,
    firstTryAt: row.first_try_at,
    tries: row.tries,
    startedAt: row.started_at,
    goneAt: row.gone_at,
    dormantAt: row.dormant_at,
    reviveTries: row.revive_tries,
    program: row.program,
    outlivedAt: row.outlived_at,
    seat: row.tier && row.effort ? { tier: row.tier, effort: row.effort } : null,
  }
}

const HookRow = z.object({
  key: z.string(),
  kind: z.enum(EVENT_KINDS),
  at: z.date(),
  seq: z.coerce.number(),
  payload: z.record(z.string(), z.unknown()),
})

const DeliveryRow = z.object({
  key: z.string(),
  issue_id: z.string(),
  attempt: z.number().int(),
  kind: z.enum(['brief', 'note', 'resume']),
  text: z.string(),
  claimed_at: z.date(),
  sent_at: z.date().nullable(),
  typed_at: z.date().nullable(),
  forced: z.boolean(),
})

const MarkRow = z.object({
  account: z.string(),
  marked_at: z.date(),
  cleared_at: z.date().nullable(),
  errand_key: z.string(),
  label: z.string(),
})

const deliveryOf = (raw: unknown): Delivery => {
  const parsed = DeliveryRow.parse(raw)
  return {
    key: parsed.key,
    issueId: parsed.issue_id as IssueId,
    attempt: parsed.attempt,
    kind: parsed.kind,
    text: parsed.text,
    claimedAt: parsed.claimed_at,
    sentAt: parsed.sent_at,
    typedAt: parsed.typed_at,
    forced: parsed.forced,
  } satisfies Delivery
}

const FinalizationRow = z.object({
  issue_id: z.string(),
  attempt: z.number().int(),
  claim_at: z.date().nullable(),
  terminals_at: z.date().nullable(),
  transcripts_at: z.date().nullable(),
  worktree_at: z.date().nullable(),
  archived: z.number().int(),
  worktree_kept: z.string().nullable(),
  worktree_path: z.string().nullable(),
  done_at: z.date().nullable(),
})

const KeptRow = z.object({
  issue_id: z.string(),
  attempt: z.number().int(),
  worktree_path: z.string(),
  branch: z.string(),
  worktree_kept: z.string().nullable(),
  worktree_look: z.string().nullable(),
  repo: z.string(),
})

const SignalRow = z.object({
  link: z.string().nullable(),
  source: z.string(),
  title: z.string(),
  text: z.string(),
  facts: z.unknown(),
  received_at: z.date(),
})

const COLUMN = {
  claim: 'claim_at',
  terminals: 'terminals_at',
  transcripts: 'transcripts_at',
  worktree: 'worktree_at',
} as const satisfies Record<FinalizeStep, string>

const LeadAttemptRow = z.object({ issue_id: z.string(), attempt: z.number().int() })
const KeyRow = z.object({ key: z.string() })

/** The leads domain's tables on one transaction's connection. */
export function postgresLeadStore(tx: SQL): LeadStore {
  return {
    async signalsOf(issue, limit) {
      const rows: unknown[] = await tx`
        SELECT source, title, text, alert -> 'facts' AS facts, link, received_at
        FROM factory.intake_signals WHERE issue_id = ${issue} ORDER BY received_at, id LIMIT ${limit}`
      return rows.map((raw) => {
        const row = SignalRow.parse(raw)
        return {
          source: row.source,
          title: row.title,
          text: row.text,
          facts: row.facts ?? null,
          link: row.link,
          at: row.received_at,
        }
      })
    },

    async originOf(issue) {
      const [raw] = await tx`
        SELECT
          (SELECT key FROM factory.loop_findings WHERE issue_id = ${issue} AND loop = 'hygiene' ORDER BY key ~ '^probe:telemetry-lint(:|$)' DESC, key LIMIT 1) AS hygiene_key,
          EXISTS (SELECT 1 FROM factory.intake_door_unrouted WHERE filed_issue = ${issue}) AS unrouted,
          concat_ws(chr(10),
            (SELECT string_agg(s.title || chr(10) || s.text, chr(10) ORDER BY s.received_at, s.id)
              FROM factory.intake_signals s WHERE s.issue_id = ${issue}),
            (SELECT n.payload->>'text' FROM factory.issue_events n
              WHERE n.issue_id = ${issue} AND n.kind = 'noted' AND n.result = 'applied'
                AND NOT EXISTS (SELECT 1 FROM factory.issue_events a WHERE a.issue_id = ${issue} AND a.kind = 'amended' AND a.result = 'applied')
              ORDER BY n.version LIMIT 1)) AS text`
      const row = z
        .object({
          hygiene_key: z.string().nullable(),
          unrouted: z.boolean(),
          text: z.string().nullable(),
        })
        .parse(raw)
      const facts: SheetRecord[] = await tx`
        SELECT kind, payload, key, actor, at, version FROM factory.issue_events
        WHERE issue_id = ${issue} AND kind IN ('noted', 'amended') AND result = 'applied' ORDER BY version`
      return {
        hygieneKey: row.hygiene_key,
        unroutedMonitor: row.unrouted,
        text: row.text ?? '',
        amended: amendedText(facts),
      }
    },

    async filedReportOf(issue) {
      const [raw] = await tx`
        SELECT id, title FROM factory.artifacts WHERE issue_id = ${issue} AND key LIKE 'filed-spec:%'`
      if (!raw) return null
      const row = FiledReportRow.parse(raw)
      return { artifact: row.id, title: row.title }
    },

    async attempt(issue, attempt) {
      const [row] = await tx`SELECT * FROM factory.lead_attempts WHERE issue_id = ${issue} AND attempt = ${attempt}`
      return row ? attemptOf(row) : null
    },

    async relayMissed(issue, attempt, program) {
      await tx`
        UPDATE factory.lead_attempts
        SET relay_missed = jsonb_set(
          relay_missed, ARRAY[${program}::text], to_jsonb(COALESCE((relay_missed ->> ${program}::text)::int, 0) + 1))
        WHERE issue_id = ${issue} AND attempt = ${attempt}`
    },

    async tried(issue, attempt, branch, at) {
      const [row] = await tx`
        INSERT INTO factory.lead_attempts (issue_id, attempt, branch, first_try_at, host)
        VALUES (${issue}, ${attempt}, ${branch}, ${at},
          (SELECT host FROM factory.capacity_assignments WHERE issue_id = ${issue} AND attempt = ${attempt}))
        ON CONFLICT (issue_id, attempt) DO UPDATE SET tries = factory.lead_attempts.tries + 1
        RETURNING *`
      return attemptOf(row)
    },

    async saveWorktree(issue, attempt, input) {
      await tx`
        UPDATE factory.lead_attempts
        SET account = ${input.account}, repo_path = ${input.repoPath}, worktree_path = ${input.worktreePath}, base_sha = ${input.baseSha}
        WHERE issue_id = ${issue} AND attempt = ${attempt}`
    },

    async saveStarted(issue, attempt, input) {
      await tx`
        UPDATE factory.lead_attempts
        SET terminal = ${input.terminal}, tab = ${input.tab}, space = ${input.space}, started_at = ${input.at},
            tier = ${input.seat.tier}, effort = ${input.seat.effort}, program = ${input.seat.program ?? null}
        WHERE issue_id = ${issue} AND attempt = ${attempt}`
    },

    async markGone(issue, attempt, at) {
      await tx`
        UPDATE factory.lead_attempts SET gone_at = ${at}
        WHERE issue_id = ${issue} AND attempt = ${attempt} AND gone_at IS NULL`
    },

    async markDormant(issue, attempt, at) {
      await tx`
        UPDATE factory.lead_attempts SET dormant_at = ${at}
        WHERE issue_id = ${issue} AND attempt = ${attempt} AND dormant_at IS NULL`
    },

    async saveAccount(issue, attempt, account, movedFrom) {
      await tx`
        UPDATE factory.lead_attempts SET account = ${account}, moved_from = ${movedFrom}
        WHERE issue_id = ${issue} AND attempt = ${attempt}`
    },

    async markRevived(issue, attempt, terminal) {
      await tx`
        UPDATE factory.lead_attempts SET dormant_at = NULL, revive_tries = 0, moved_from = NULL
        WHERE issue_id = ${issue} AND attempt = ${attempt}`
      // The session runs in a new terminal: what the API serves as the lead's address must be that one.
      if (terminal) {
        await tx`
          UPDATE factory.lead_attempts SET terminal = ${terminal.address}, tab = ${terminal.tab}, space = ${terminal.space}
          WHERE issue_id = ${issue} AND attempt = ${attempt}`
        // A session started again on another account runs on that one from now on.
        if (terminal.account) {
          await tx`
            UPDATE factory.lead_attempts SET account = ${terminal.account}
            WHERE issue_id = ${issue} AND attempt = ${attempt}`
        }
      }
    },

    async reviveFailed(issue, attempt) {
      const [row] = await tx`
        UPDATE factory.lead_attempts SET revive_tries = revive_tries + 1
        WHERE issue_id = ${issue} AND attempt = ${attempt}
        RETURNING revive_tries`
      return z.object({ revive_tries: z.number().int() }).parse(row).revive_tries
    },

    async followed() {
      const rows: unknown[] = await tx`
        SELECT a.* FROM factory.lead_attempts a JOIN factory.issues i ON i.id = a.issue_id
        WHERE a.started_at IS NOT NULL AND a.gone_at IS NULL AND i.state <> 'closed'
        ORDER BY a.issue_id, a.attempt`
      return rows.map(attemptOf)
    },

    async remote() {
      const rows: unknown[] = await tx`
        SELECT a.issue_id, a.attempt, a.host, a.branch, i.repo
        FROM factory.lead_attempts a JOIN factory.issues i ON i.id = a.issue_id
        WHERE a.host IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM factory.lead_finalizations f
          WHERE f.issue_id = a.issue_id AND f.attempt = a.attempt AND f.terminals_at IS NOT NULL)
        ORDER BY a.issue_id, a.attempt`
      return rows.map(remoteOf)
    },

    async outlived() {
      const rows: unknown[] = await tx`
        SELECT a.issue_id, a.attempt, a.host, a.branch, i.repo
        FROM factory.lead_attempts a JOIN factory.issues i ON i.id = a.issue_id
        WHERE a.outlived_at IS NOT NULL AND a.host IS NOT NULL AND EXISTS (
          SELECT 1 FROM factory.lead_finalizations f
          WHERE f.issue_id = a.issue_id AND f.attempt = a.attempt AND f.done_at IS NOT NULL)
        ORDER BY a.issue_id, a.attempt`
      return rows.map(remoteOf)
    },

    async markOutlived(issue, attempt, at) {
      await tx`UPDATE factory.lead_attempts SET outlived_at = ${at} WHERE issue_id = ${issue} AND attempt = ${attempt}`
    },

    async orphaned() {
      const rows: unknown[] = await tx`
        SELECT a.* FROM factory.lead_attempts a JOIN factory.issues i ON i.id = a.issue_id AND i.attempt = a.attempt
        WHERE a.gone_at IS NOT NULL AND i.state = 'working'
        ORDER BY a.issue_id`
      return rows.map(attemptOf)
    },

    async runningOn(program, apart) {
      const [row] = await tx`
        SELECT count(*)::int AS n FROM factory.lead_attempts a
        JOIN factory.issues i ON i.id = a.issue_id AND i.attempt = a.attempt
        WHERE a.program = ${program} AND a.started_at IS NOT NULL AND a.gone_at IS NULL AND a.dormant_at IS NULL
          AND i.state NOT IN ('queued', 'closed') AND NOT (a.issue_id = ${apart?.issue ?? ''} AND a.attempt = ${apart?.attempt ?? 0})
          AND NOT EXISTS (
            SELECT 1 FROM factory.lead_finalizations f
            WHERE f.issue_id = a.issue_id AND f.attempt = a.attempt
              AND (f.terminals_at IS NOT NULL OR f.done_at IS NOT NULL))`
      return z.object({ n: z.number().int() }).parse(row).n
    },

    async markAgentLost(issue, attempt, at) {
      await tx`
        INSERT INTO factory.lead_losses (issue_id, attempt, at) VALUES (${issue}, ${attempt}, ${at})
        ON CONFLICT DO NOTHING`
    },

    async markAgentFound(issue, attempt, at) {
      await tx`
        UPDATE factory.lead_attempts SET moved_from = NULL
        WHERE issue_id = ${issue} AND attempt = ${attempt}`
      await tx`
        UPDATE factory.lead_losses SET closed_at = ${at}
        WHERE issue_id = ${issue} AND attempt = ${attempt} AND closed_at IS NULL`
    },

    async openLosses() {
      const rows: unknown[] = await tx`SELECT issue_id, attempt FROM factory.lead_losses WHERE closed_at IS NULL`
      return rows.map((raw) => {
        const row = LeadAttemptRow.parse(raw)
        return { issueId: row.issue_id as IssueId, attempt: row.attempt }
      })
    },

    async appendHook({ issue, attempt, session, fact, receivedAt }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
        VALUES (${fact.key}, ${session}, ${issue}, ${attempt}, ${fact.kind}, ${fact.at}, ${receivedAt}, ${fact.payload})
        ON CONFLICT (key) DO NOTHING
        RETURNING seq`
      return rows.length === 1
    },

    async hookKeys(sessions) {
      if (sessions.length === 0) return new Set()
      const rows: unknown[] = await tx`
        SELECT key FROM factory.lead_hook_events WHERE session = ANY(${tx.array(sessions, 'TEXT')})`
      return new Set(rows.map((raw) => KeyRow.parse(raw).key))
    },

    async hookFacts(session) {
      const rows: unknown[] = await tx`
        SELECT key, kind, at, seq, payload FROM factory.lead_hook_events WHERE session = ${session} ORDER BY at, seq`
      // Rows of a kind a release removed stay stored; nothing reads them.
      return rows
        .filter((raw) => !isRetiredKind((raw as { kind?: unknown }).kind))
        .map((raw): HookFact => HookRow.parse(raw))
    },

    async delivery(key) {
      const [row] = await tx`SELECT * FROM factory.lead_deliveries WHERE key = ${key}`
      return row ? deliveryOf(row) : null
    },

    async resumesOf(issue, attempt) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.lead_deliveries
        WHERE issue_id = ${issue} AND attempt = ${attempt} AND kind = 'resume' ORDER BY claimed_at, key`
      return rows.map(deliveryOf)
    },

    async notesOf(issue, attempt) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.lead_deliveries
        WHERE issue_id = ${issue} AND attempt = ${attempt} AND kind = 'note' ORDER BY claimed_at, key`
      return rows.map(deliveryOf)
    },

    async authMarks() {
      const rows: unknown[] = await tx`SELECT * FROM factory.account_auth_marks ORDER BY account`
      return rows.map((raw): AuthMarkRow => {
        const row = MarkRow.parse(raw)
        return {
          account: row.account,
          markedAt: row.marked_at,
          clearedAt: row.cleared_at,
          errandKey: row.errand_key,
          label: row.label,
        }
      })
    },

    async markAuth({ account, at, errandKey, label }) {
      await tx`
        INSERT INTO factory.account_auth_marks (account, marked_at, errand_key, label)
        VALUES (${account}, ${at}, ${errandKey}, ${label})
        ON CONFLICT (account) DO UPDATE
          SET marked_at = EXCLUDED.marked_at, cleared_at = NULL, errand_key = EXCLUDED.errand_key, label = EXCLUDED.label
          WHERE factory.account_auth_marks.cleared_at IS NOT NULL`
    },

    async unclaimDelivery(key) {
      await tx`DELETE FROM factory.lead_deliveries WHERE key = ${key} AND kind IN ('resume', 'note') AND typed_at IS NULL`
    },

    async clearAuth(account, at) {
      await tx`
        UPDATE factory.account_auth_marks SET cleared_at = ${at} WHERE account = ${account} AND cleared_at IS NULL`
    },

    async recordEdge({ key, firstAt, lastAt, leads, plans, at }) {
      // The same outage again (the leads fail once more after a resume) starts within the incident gap of the row's end.
      const [same] = await tx`
        SELECT key FROM factory.api_edge_incidents
        WHERE last_at >= ${new Date(firstAt.getTime() - INCIDENT_GAP_MS)} AND first_at <= ${lastAt}
        ORDER BY first_at LIMIT 1`
      const into = same ? z.object({ key: z.string() }).parse(same).key : key
      await tx`
        INSERT INTO factory.api_edge_incidents (key, first_at, last_at, leads, plans, recorded_at)
        VALUES (${into}, ${firstAt}, ${lastAt}, ${leads}, ${plans}, ${at})
        ON CONFLICT (key) DO UPDATE
          SET leads = greatest(factory.api_edge_incidents.leads, EXCLUDED.leads),
              plans = greatest(factory.api_edge_incidents.plans, EXCLUDED.plans),
              last_at = greatest(factory.api_edge_incidents.last_at, EXCLUDED.last_at)`
    },

    async claimDelivery(delivery) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.lead_deliveries (key, issue_id, attempt, kind, text, claimed_at)
        VALUES (${delivery.key}, ${delivery.issueId}, ${delivery.attempt}, ${delivery.kind}, ${delivery.text}, ${delivery.claimedAt})
        ON CONFLICT (key) DO NOTHING
        RETURNING key`
      return rows.length === 1
    },

    async markSent(key, at, text) {
      await tx`UPDATE factory.lead_deliveries SET sent_at = ${at} WHERE key = ${key}`
      if (text !== undefined) await tx`UPDATE factory.lead_deliveries SET text = ${text} WHERE key = ${key}`
    },

    async markTyped(key, at, forced) {
      await tx`UPDATE factory.lead_deliveries SET typed_at = ${at}, forced = ${forced} WHERE key = ${key}`
    },

    async typedAt(issue, attempt) {
      const rows: { typed_at: Date }[] = await tx`
        SELECT typed_at FROM factory.lead_deliveries
        WHERE issue_id = ${issue} AND attempt = ${attempt} AND typed_at IS NOT NULL ORDER BY typed_at`
      return rows.map((row) => row.typed_at)
    },

    async sentUntyped(issue, attempt, since) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.lead_deliveries
        WHERE issue_id = ${issue} AND attempt = ${attempt} AND typed_at IS NULL AND sent_at > ${since} LIMIT 1`
      return rows.length > 0
    },

    async recordSendBack({ key, issue, attempt, turn, at }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.lead_sendbacks (key, issue_id, attempt, turn, at)
        VALUES (${key}, ${issue}, ${attempt}, ${turn}, ${at})
        ON CONFLICT (key) DO NOTHING
        RETURNING key`
      return rows.length === 1
    },

    async sentBack(key) {
      const rows: unknown[] = await tx`SELECT 1 FROM factory.lead_sendbacks WHERE key = ${key}`
      return rows.length === 1
    },

    async finalization(issue, attempt) {
      const [row] =
        await tx`SELECT * FROM factory.lead_finalizations WHERE issue_id = ${issue} AND attempt = ${attempt}`
      if (!row) return null
      const parsed = FinalizationRow.parse(row)
      const steps: Finalization['steps'] = {}
      for (const step of FINALIZE_STEPS) {
        const at = parsed[COLUMN[step]]
        if (at) steps[step] = at
      }
      return {
        issueId: parsed.issue_id as IssueId,
        attempt: parsed.attempt,
        steps,
        archived: parsed.archived,
        worktreeKept: parsed.worktree_kept,
        worktreePath: parsed.worktree_path,
        doneAt: parsed.done_at,
      }
    },

    async keptWorktrees() {
      const rows: unknown[] = await tx`
        SELECT f.issue_id, f.attempt, COALESCE(f.worktree_path, a.worktree_path) AS worktree_path, a.branch, f.worktree_kept, f.worktree_look, i.repo
        FROM factory.lead_finalizations f
        JOIN factory.issues i ON i.id = f.issue_id
        JOIN factory.lead_attempts a ON a.issue_id = f.issue_id AND a.attempt = f.attempt
        WHERE i.state = 'closed' AND f.done_at IS NOT NULL AND f.done_at >= now() - interval '90 days'
          AND COALESCE(f.worktree_path, a.worktree_path) IS NOT NULL
        ORDER BY f.issue_id DESC, f.attempt DESC`
      return rows.map((raw) => {
        const row = KeptRow.parse(raw)
        return {
          issue: row.issue_id as IssueId,
          attempt: row.attempt,
          repo: row.repo,
          path: row.worktree_path,
          branch: row.branch,
          kept: row.worktree_kept,
          look: row.worktree_look,
        }
      })
    },

    async markLook(issue, attempt, look) {
      await tx`UPDATE factory.lead_finalizations SET worktree_look = ${look} WHERE issue_id = ${issue} AND attempt = ${attempt}`
    },

    async markStep(issue, attempt, step, at, detail) {
      await tx`
        INSERT INTO factory.lead_finalizations (issue_id, attempt) VALUES (${issue}, ${attempt})
        ON CONFLICT (issue_id, attempt) DO NOTHING`
      switch (step) {
        case 'claim':
          await tx`UPDATE factory.lead_finalizations SET claim_at = ${at} WHERE issue_id = ${issue} AND attempt = ${attempt}`
          break
        case 'terminals':
          await tx`UPDATE factory.lead_finalizations SET terminals_at = ${at} WHERE issue_id = ${issue} AND attempt = ${attempt}`
          break
        case 'transcripts':
          await tx`
            UPDATE factory.lead_finalizations SET transcripts_at = ${at}, archived = ${detail?.archived ?? 0}
            WHERE issue_id = ${issue} AND attempt = ${attempt}`
          break
        case 'worktree':
          await tx`
            UPDATE factory.lead_finalizations
            SET worktree_at = ${at}, worktree_kept = ${detail?.kept ?? null}, worktree_path = ${detail?.path ?? null},
              worktree_look = NULL
            WHERE issue_id = ${issue} AND attempt = ${attempt}`
          break
      }
    },

    async markFinalized(issue, attempt, at) {
      await tx`
        INSERT INTO factory.lead_finalizations (issue_id, attempt, done_at) VALUES (${issue}, ${attempt}, ${at})
        ON CONFLICT (issue_id, attempt) DO UPDATE SET done_at = ${at}`
    },
  }
}
