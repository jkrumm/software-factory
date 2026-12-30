import { SITTING_NOTICE } from '../../domains/checkpoints/page.ts'
import { issuePlanRows } from './issue-plan.ts'
import { documentIdsIn } from '../../kernel/document-refs.ts'
import { servedFolderRows } from '@software-factory/contract/plan-folder'
import type { SQL } from 'bun'
import { artifactTextStore } from './artifact-text-store.ts'
import * as z from 'zod'
import { readFolderRows } from '../../read/plan-rows.ts'
import { postgresPermissionStore } from './permission-store.ts'
import {
  ARTIFACT_KINDS,
  DISPOSITIONS,
  FORMATS,
  type ArtifactId,
  type CollectionId,
  VERDICTS,
} from '../../domains/checkpoints/artifact.ts'
import { type DecisionId, ANSWERERS, STEPS } from '../../domains/checkpoints/decision.ts'
import type { AskKind } from '../../domains/checkpoints/ask.ts'
import type { Page } from '../../domains/checkpoints/page.ts'
import { OPENED_BEFORE_HOURS, type ChangeFact, type SeenMark } from '../../domains/checkpoints/seen.ts'
import {
  type AnnotationRecord,
  type ArtifactRecord,
  type ArtifactStats,
  type AskRecord,
  type CheckpointStore,
  type DecisionRecord,
  type PageRecord,
  type RevisionRecord,
  type SpecPathRecord,
  STEP_OUTCOMES,
  type Step,
  type VerdictRecord,
} from '../../domains/checkpoints/ports.ts'
import {
  STORED_DECISION_CLASSES,
  Exhibit,
  ImageAnchor,
  PLACE_HOWS,
  SPEC_SOURCES,
  Filer,
} from '@software-factory/contract'
import type { RecheckCandidate } from '../../domains/checkpoints/recheck.ts'
import { type IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'

const Option = z.object({
  label: z.string(),
  /** absent on a Decision asked before the form had it */
  leadsTo: z
    .string()
    .nullable()
    .optional()
    .transform((value) => value ?? null),
  reversible: z.boolean(),
  cost: z.string(),
})
const NoAnswer = z.object({
  consequence: z.string(),
  default: z.string().nullable(),
  waitMinutes: z.number().int().nullable(),
})

const DecisionRow = z.object({
  id: z.string(),
  key: z.string(),
  issue_id: z.string(),
  repo: z.string(),
  attempt: z.number().int(),
  question: z.string(),
  recommendation: z.string(),
  checked: z.string(),
  options: z.array(Option),
  no_answer: NoAnswer,
  asked_at: z.date(),
  asked_by: z.enum(['lead', 'steward']),
  artifact_id: z.string().nullable(),
  class: z.enum(STORED_DECISION_CLASSES).nullable(),
  why_yours: z.string().nullable(),
  exhibit: Exhibit.nullable(),
  spec_id: z.string().nullable(),
  answer: z.string().nullable(),
  settled_by: z.enum(ANSWERERS).nullable(),
  source: z.string().nullable(),
  answered_at: z.date().nullable(),
  withdrawn_at: z.date().nullable(),
  withdrawn_reason: z.string().nullable(),
  hold: z.string().nullable(),
  changed_to: z.string().nullable(),
  changed_at: z.date().nullable(),
  changed_note: z.string().nullable(),
  changed_by: z.enum(['owner', 'orchestrator', 'owner:hermes']).nullable(),
  changes: z.number().int(),
  change_told: z.string().nullable(),
  change_issue: z.string().nullable(),
})

const StepRow = z.object({
  decision_id: z.string(),
  step: z.enum(STEPS),
  outcome: z.enum(STEP_OUTCOMES).nullable(),
  detail: z.string().nullable(),
  at: z.date().nullable(),
  tries: z.number().int(),
})

const ArtifactRow = z.object({
  id: z.string(),
  key: z.string(),
  issue_id: z.string().nullable(),
  repo: z.string().nullable(),
  kind: z.enum(ARTIFACT_KINDS),
  title: z.string(),
  format: z.enum(FORMATS),
  author: z.enum(['lead', 'factory']),
  created_at: z.date(),
  retired_at: z.date().nullable(),
  comments_by: z.date().nullable(),
  plan_product: z.string().nullable().optional(),
  collection_id: z.string().nullable(),
  issue_closed: z.boolean().nullable().optional(),
  issue_repo: z.string().nullable().optional(),
  owner_commented: z.boolean().optional(),
  opened_at: z.date().nullable().optional(),
  plans: z
    .array(z.object({ plan: z.string(), how: z.enum(['stated', 'issue', 'named', 'session', 'title']) }))
    .nullable()
    .optional(),
})

const RevisionRow = z.object({
  artifact_id: z.string(),
  n: z.number().int(),
  blob: z.string(),
  sha256: z.string(),
  bytes: z.number().int(),
  note: z.string().nullable(),
  created_at: z.date(),
  filer: Filer.nullable().optional(),
})

const PlaceColumn = z.object({
  quote: z.string(),
  occurrence: z.number().int().nullable(),
  prefix: z.string().nullable(),
  suffix: z.string().nullable(),
  path: z.string().nullable(),
  how: z.enum(PLACE_HOWS),
})

const AnnotationRow = z.object({
  id: z.string(),
  key: z.string(),
  artifact_id: z.string(),
  revision: z.number().int(),
  quote: z.string(),
  path: z.string().nullable(),
  occurrence: z.number().int().nullable(),
  prefix: z.string().nullable(),
  suffix: z.string().nullable(),
  image: ImageAnchor.nullable(),
  comment: z.string(),
  author: z.enum(['owner', 'lead']),
  at: z.date(),
  edited_at: z.date().nullable(),
  disposition: z.enum(DISPOSITIONS).nullable(),
  disposition_note: z.string().nullable(),
  disposed_at: z.date().nullable(),
  now_place: PlaceColumn.nullable(),
  now_revision: z.number().int().nullable(),
})

const VerdictRow = z.object({
  artifact_id: z.string(),
  revision: z.number().int(),
  verdict: z.enum(VERDICTS),
  note: z.string().nullable(),
  at: z.date(),
  by: z.enum(['owner', 'factory', 'orchestrator']),
  relayed_by: z.literal('orchestrator').nullable(),
})

const PlannedRow = z.object({ at: z.date().nullable() })
const PageRow = z.object({
  key: z.string(),
  kind: z.enum(['decision', 'review', 'errand', 'letter']),
  checkpoint: z.string(),
  /** null on the away letter, which belongs to no Issue */
  issue_id: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  link: z.string(),
  /** null on a page planned before buttons existed */
  actions: z.array(z.object({ label: z.string(), url: z.string(), body: z.string() })).nullable(),
  planned_at: z.date(),
  attempts: z.number().int(),
  sent_at: z.date().nullable(),
  cancelled_at: z.date().nullable(),
  error: z.string().nullable(),
})

const ToClearRow = z.object({ checkpoint: z.string() })

const AskRow = z.object({
  key: z.string(),
  kind: z.enum(['decision', 'review', 'gate']),
  checkpoint: z.string(),
  form: z.string(),
  issue_id: z.string(),
  state: z.enum(['open', 'answered', 'withdrawn', 'lapsed', 'refused']),
  iris_id: z.string().nullable(),
  readings: z.record(z.string(), z.string()),
  placed_at: z.date(),
  closed_at: z.date().nullable(),
  answer: z.object({ option: z.string().nullable(), text: z.string().nullable() }).nullable(),
  applied_at: z.date().nullable(),
  applied: z.string().nullable(),
  reported_at: z.date().nullable(),
})

const askRecord = (raw: unknown): AskRecord => {
  const row = AskRow.parse(raw)
  return {
    key: row.key,
    kind: row.kind satisfies AskKind,
    checkpoint: row.checkpoint,
    form: row.form,
    issueId: row.issue_id,
    state: row.state,
    irisId: row.iris_id,
    readings: row.readings,
    placedAt: row.placed_at,
    closedAt: row.closed_at,
    answer: row.answer,
    appliedAt: row.applied_at,
    applied: row.applied,
    reportedAt: row.reported_at,
  }
}

const decisionOf = (raw: unknown, steps: Step[]): DecisionRecord => {
  const row = DecisionRow.parse(raw)
  return {
    id: row.id as DecisionId,
    key: row.key as Key,
    issueId: row.issue_id as IssueId,
    repo: row.repo,
    attempt: row.attempt,
    form: {
      class: row.class,
      whyYours: row.why_yours,
      question: row.question,
      recommendation: row.recommendation,
      checked: row.checked,
      options: row.options,
      exhibit: row.exhibit,
      artifact: row.spec_id,
      noAnswer: row.no_answer,
    },
    askedAt: row.asked_at,
    askedBy: row.asked_by,
    artifactId: row.artifact_id as ArtifactId | null,
    answer: row.answer,
    settledBy: row.settled_by,
    source: row.source,
    answeredAt: row.answered_at,
    withdrawnAt: row.withdrawn_at,
    withdrawnReason: row.withdrawn_reason,
    hold: row.hold,
    changedTo: row.changed_to,
    changedAt: row.changed_at,
    changedNote: row.changed_note,
    changedBy: row.changed_by,
    changes: row.changes,
    changeTold: row.change_told,
    changeIssue: row.change_issue as IssueId | null,
    steps,
  }
}

const DocumentRow = z.object({
  id: z.string(),
  title: z.string(),
  created_at: z.date(),
  repo: z.string().nullable(),
  stated: z.array(z.string()).nullable(),
  links: z.array(z.string()).nullable(),
  issue_id: z.string().nullable(),
  session: z.string().nullable(),
})

const artifactOf = (raw: unknown): ArtifactRecord => {
  const row = ArtifactRow.parse(raw)
  return {
    id: row.id as ArtifactId,
    key: row.key as Key,
    issueId: row.issue_id as IssueId | null,
    repo: row.repo,
    kind: row.kind,
    title: row.title,
    format: row.format,
    author: row.author,
    createdAt: row.created_at,
    retiredAt: row.retired_at,
    commentsBy: row.comments_by,
    collectionId: row.collection_id as CollectionId | null,
    issueClosed: row.issue_closed ?? null,
    issueRepo: row.issue_repo ?? null,
    ownerCommented: row.owner_commented ?? false,
    openedAt: row.opened_at ?? null,
    plans: row.plans ?? [],
    product: row.plan_product ?? null,
  }
}

const revisionOf = (raw: unknown): RevisionRecord => {
  const row = RevisionRow.parse(raw)
  return {
    artifactId: row.artifact_id as ArtifactId,
    n: row.n,
    blob: row.blob,
    sha256: row.sha256,
    bytes: row.bytes,
    note: row.note,
    createdAt: row.created_at,
    filer: row.filer ?? null,
  }
}

const annotationOf = (raw: unknown): AnnotationRecord => {
  const row = AnnotationRow.parse(raw)
  return {
    id: row.id,
    key: row.key as Key,
    artifactId: row.artifact_id as ArtifactId,
    revision: row.revision,
    quote: row.quote,
    path: row.path,
    occurrence: row.occurrence,
    prefix: row.prefix,
    suffix: row.suffix,
    image: row.image,
    comment: row.comment,
    author: row.author,
    at: row.at,
    editedAt: row.edited_at,
    disposition: row.disposition,
    dispositionNote: row.disposition_note,
    disposedAt: row.disposed_at,
    place: row.now_place && row.now_revision !== null ? { revision: row.now_revision, place: row.now_place } : null,
  }
}

const verdictOf = (raw: unknown): VerdictRecord => {
  const row = VerdictRow.parse(raw)
  return {
    artifactId: row.artifact_id as ArtifactId,
    revision: row.revision,
    // a verdict stored as With notes reads as Looks good
    verdict: row.verdict === 'with_notes' ? 'looks_good' : row.verdict,
    note: row.note,
    at: row.at,
    by: row.by,
    relayedBy: row.relayed_by,
  }
}

const SpecPathRow = z.object({
  artifact_id: z.string(),
  revision: z.number().int(),
  outcome: z.enum(['passed', 'settled']).nullable(),
  by: z.enum(['rule', 'judge', 'failed']).nullable(),
  source: z.enum(SPEC_SOURCES),
  note: z.string().nullable(),
  tries: z.number().int(),
  retry_at: z.date().nullable(),
  at: z.date(),
})

const specPathRowOf = (raw: unknown): SpecPathRecord => {
  const row = SpecPathRow.parse(raw)
  return {
    artifactId: row.artifact_id as ArtifactId,
    revision: row.revision,
    outcome: row.outcome,
    by: row.by,
    source: row.source,
    note: row.note,
    tries: row.tries,
    retryAt: row.retry_at,
    at: row.at,
  }
}

const StaleReviewRow = z.object({
  id: z.string(),
  issue_id: z.string(),
  kind: z.enum(['concept', 'spec']),
  title: z.string(),
  n: z.number().int(),
  created_at: z.date(),
})

const RecheckRow = z.object({
  kind: z.enum(['decision', 'errand']),
  id: z.string(),
  issue_id: z.string(),
  reached_at: z.date(),
  last_at: z.date().nullable(),
  through_version: z.number().int().nullable(),
})

const pageStatus = (row: z.infer<typeof PageRow>): PageRecord['status'] =>
  row.sent_at ? 'sent' : row.cancelled_at ? 'cancelled' : row.error !== null ? 'failing' : 'pending'

const pageRecord = (row: z.infer<typeof PageRow>): PageRecord => ({
  key: row.key as Key,
  kind: row.kind,
  checkpoint: row.checkpoint,
  issueId: row.issue_id ?? '',
  title: row.title,
  body: row.body,
  link: row.link,
  actions: row.actions ?? [],
  plannedAt: row.planned_at,
  attempts: row.attempts,
  sentAt: row.sent_at,
  error: row.error,
  status: pageStatus(row),
})

const ReplanPlan = z.object({ project: z.string(), rows: z.unknown() })
const LegacyGate = z.array(z.object({ key: z.string(), checkpoint: z.unknown().optional() }))

/** The keys of the rows marked `checkpoint: gate` in the plan a Replan Issue replans, in either layout. */
async function replanGateRows(tx: SQL, issue: string | null): Promise<string[]> {
  const [raw]: unknown[] = await tx`
    SELECT p.project, pp.plan->'rows' AS rows
    FROM factory.replans p
    JOIN factory.planning_projects pp ON pp.name = p.project
    WHERE p.issue_id = ${issue}`
  if (!raw) return []
  const { project, rows } = ReplanPlan.parse(raw)
  const legacy = LegacyGate.parse(rows ?? [])
  const folder = servedFolderRows(
    (await readFolderRows(tx, project)).get(project) ?? [],
    new Set(legacy.map((row) => row.key)),
  )
  return [...legacy, ...folder.map((served) => served.row)].flatMap((row) =>
    row.checkpoint === 'gate' ? [row.key] : [],
  )
}

const IdCountRow = z.object({ id: z.string(), n: z.number().int() })

const planNames = async (tx: SQL, artifact: string): Promise<string> => {
  const rows: { plan: string }[] =
    await tx`SELECT DISTINCT plan FROM factory.artifact_plans WHERE artifact_id = ${artifact} ORDER BY plan`
  return rows.map((row) => row.plan).join(' ')
}

/** `plan_steps` was counted for the plans the document had then: once they are others, it is none of theirs. */
async function forgetSteps(tx: SQL, artifact: string, before: string): Promise<void> {
  if (before === '' || (await planNames(tx, artifact)) === before) return
  await tx`UPDATE factory.artifact_texts SET plan_steps = NULL WHERE artifact_id = ${artifact}`
}

/** The checkpoints domain's tables on one transaction's connection. */
export function postgresCheckpointStore(tx: SQL): CheckpointStore {
  /** The steps of these Decisions, grouped, in the order they were tried. */
  async function stepsOf(ids: readonly string[]): Promise<Map<string, Step[]>> {
    const grouped = new Map<string, Step[]>()
    if (ids.length === 0) return grouped
    const rows: unknown[] = await tx`
      SELECT decision_id, step, outcome, detail, at, tries FROM factory.decision_steps
      WHERE decision_id IN ${tx([...ids])} ORDER BY array_position(ARRAY['policy', 'judge', 'default', 'owner'], step)`
    for (const raw of rows) {
      const row = StepRow.parse(raw)
      const list = grouped.get(row.decision_id) ?? []
      list.push({ step: row.step, outcome: row.outcome, at: row.at, detail: row.detail, tries: row.tries })
      grouped.set(row.decision_id, list)
    }
    return grouped
  }

  async function decisionsOf(rows: unknown[]): Promise<DecisionRecord[]> {
    const steps = await stepsOf(rows.map((raw) => DecisionRow.shape.id.parse((raw as { id: unknown }).id)))
    return rows.map((raw) => decisionOf(raw, steps.get(DecisionRow.shape.id.parse((raw as { id: unknown }).id)) ?? []))
  }

  return {
    permissions: postgresPermissionStore(tx),
    ...artifactTextStore(tx),

    async insertDecision(d) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.decisions
          (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at, asked_by, artifact_id,
           class, why_yours, exhibit, spec_id, hold)
        VALUES (${d.id}, ${d.key}, ${d.issueId}, ${d.repo}, ${d.attempt}, ${d.form.question}, ${d.form.recommendation},
                ${d.form.checked}, ${d.form.options}, ${d.form.noAnswer}, ${d.askedAt}, ${d.askedBy}, ${d.artifactId},
                ${d.form.class}, ${d.form.whyYours}, ${d.form.exhibit}, ${d.form.artifact}, ${d.hold})
        ON CONFLICT (key) DO NOTHING
        RETURNING id`
      return rows.length === 1
    },

    async amendDecision(id, form, hold) {
      const rows: unknown[] = await tx`
        UPDATE factory.decisions
        SET question = ${form.question}, recommendation = ${form.recommendation}, checked = ${form.checked},
            options = ${form.options}, no_answer = ${form.noAnswer}, class = ${form.class}, why_yours = ${form.whyYours},
            exhibit = ${form.exhibit}, spec_id = ${form.artifact}, hold = ${hold}
        WHERE id = ${id} AND answered_at IS NULL AND withdrawn_at IS NULL
        RETURNING id`
      if (rows.length !== 1) return false
      await tx`DELETE FROM factory.decision_steps WHERE decision_id = ${id}`
      await tx`UPDATE factory.artifacts SET title = ${form.question.slice(0, 200)} WHERE id = ${id}`
      return true
    },

    async decision(id) {
      const rows: unknown[] = await tx`SELECT * FROM factory.decisions WHERE id = ${id}`
      return (await decisionsOf(rows))[0] ?? null
    },

    async lockDecision(id) {
      const rows: unknown[] = await tx`SELECT * FROM factory.decisions WHERE id = ${id} FOR UPDATE`
      return (await decisionsOf(rows))[0] ?? null
    },

    async decisionByKey(key) {
      const rows: unknown[] = await tx`SELECT * FROM factory.decisions WHERE key = ${key}`
      return (await decisionsOf(rows))[0] ?? null
    },

    async answerDecision(id, answer) {
      const rows: unknown[] = await tx`
        UPDATE factory.decisions
        SET answer = ${answer.text}, settled_by = ${answer.by}, source = ${answer.source}, answered_at = ${answer.at}
        WHERE id = ${id} AND answered_at IS NULL AND withdrawn_at IS NULL
        RETURNING id`
      return rows.length === 1
    },

    async withdrawDecision(id, reason, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.decisions SET withdrawn_at = ${at}, withdrawn_reason = ${reason}
        WHERE id = ${id} AND answered_at IS NULL AND withdrawn_at IS NULL
        RETURNING id`
      return rows.length === 1
    },

    async changeDecision(id, change) {
      const rows: unknown[] = await tx`
        UPDATE factory.decisions
        SET changed_to = ${change.to}, changed_at = ${change.at}, changed_note = ${change.note}, changed_by = ${change.by},
            changes = ${change.changes}, change_told = ${change.told}
        WHERE id = ${id} AND answered_at IS NOT NULL
        RETURNING id`
      return rows.length === 1
    },

    async markChangeFiled(id, filed) {
      await tx`
        UPDATE factory.decisions SET change_told = ${filed.told}, change_issue = ${filed.issue} WHERE id = ${id}`
    },

    async unfiledChanges(limit) {
      const rows: unknown[] = await tx`
        SELECT d.* FROM factory.decisions d JOIN factory.issues i ON i.id = d.issue_id
        WHERE d.changes > 0 AND lower(btrim(d.changed_to)) IS DISTINCT FROM lower(btrim(coalesce(d.change_told, d.answer))) AND i.state = 'closed'
        ORDER BY d.changed_at, d.id LIMIT ${limit}`
      return decisionsOf(rows)
    },

    async decisions(filter) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.decisions
        WHERE (${filter.issueId ?? null}::text IS NULL OR issue_id = ${filter.issueId ?? null})
          AND (${filter.status ?? null}::text IS NULL
               OR (${filter.status ?? null} = 'answered' AND answered_at IS NOT NULL)
               OR (${filter.status ?? null} = 'withdrawn' AND withdrawn_at IS NOT NULL)
               OR (${filter.status ?? null} = 'open' AND answered_at IS NULL AND withdrawn_at IS NULL))        ORDER BY asked_at DESC, id DESC LIMIT ${filter.limit}`
      return decisionsOf(rows)
    },

    async openDecisions(limit) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.decisions WHERE answered_at IS NULL AND withdrawn_at IS NULL
        ORDER BY asked_at, id LIMIT ${limit}`
      return decisionsOf(rows)
    },

    async recordStep(id, step, done) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.decision_steps (decision_id, step, outcome, detail, at)
        VALUES (${id}, ${step}, ${done.outcome}, ${done.detail}, ${done.at})
        ON CONFLICT (decision_id, step) DO NOTHING
        RETURNING decision_id`
      return rows.length === 1
    },

    async insertArtifact(a) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.artifacts (id, key, issue_id, repo, kind, title, format, author, created_at, comments_by)
        VALUES (${a.id}, ${a.key}, ${a.issueId}, ${a.repo ?? null}, ${a.kind}, ${a.title}, ${a.format}, ${a.author}, ${a.createdAt}, ${a.commentsBy ?? null})
        ON CONFLICT DO NOTHING
        RETURNING id`
      return rows.length === 1
    },

    async artifact(id) {
      const [row] = await tx`
        SELECT artifacts.*, (SELECT i.repo FROM factory.issues i WHERE i.id = artifacts.issue_id) AS issue_repo,
          (SELECT s.opened_at FROM factory.artifact_seen s WHERE s.subject_id = artifacts.id) AS opened_at,
          EXISTS (SELECT 1 FROM factory.annotations n WHERE n.artifact_id = artifacts.id AND n.author = 'owner') AS owner_commented,
          (SELECT json_agg(json_build_object('plan', p.plan, 'how', p.how) ORDER BY p.at, p.plan)
            FROM factory.artifact_plans p WHERE p.artifact_id = artifacts.id) AS plans
        FROM factory.artifacts WHERE id = ${id}`
      return row ? artifactOf(row) : null
    },

    async artifactByKey(key) {
      const [row] = await tx`
        SELECT artifacts.*, EXISTS (SELECT 1 FROM factory.annotations n WHERE n.artifact_id = artifacts.id AND n.author = 'owner') AS owner_commented
        FROM factory.artifacts WHERE key = ${key}`
      return row ? artifactOf(row) : null
    },

    async artifacts(filter) {
      // the list's order: newest first, or by `opened_at` first; the cursor compares the same columns
      const openedAt = tx`COALESCE((SELECT s.opened_at FROM factory.artifact_seen s WHERE s.subject_id = artifacts.id), '-infinity')`
      const order = filter.byOpened ? tx`${openedAt} DESC, created_at DESC, id DESC` : tx`created_at DESC, id DESC`
      const after = filter.byOpened
        ? tx`(${openedAt}, created_at, id) < (SELECT COALESCE(s.opened_at, '-infinity'), a.created_at, a.id
            FROM factory.artifacts a LEFT JOIN factory.artifact_seen s ON s.subject_id = a.id
            WHERE a.id = ${filter.before ?? null})`
        : tx`(created_at, id) < (SELECT a.created_at, a.id FROM factory.artifacts a WHERE a.id = ${filter.before ?? null})`
      const chat = filter.chat
      // a work repo's document is in no chat: the repo (its Issue's for one an Issue owns) must be an open project's
      const inChat = chat
        ? tx`AND kind <> 'decision'
            AND EXISTS (SELECT 1
              FROM (SELECT COALESCE(artifacts.repo, (SELECT i.repo FROM factory.issues i WHERE i.id = artifacts.issue_id)) AS repo) filed,
                unnest(${tx.array(
                  chat.open.map((p) => p.name),
                  'TEXT',
                )}, ${tx.array(
                  chat.open.map((p) => p.repo),
                  'TEXT',
                )}) AS open(name, repo)
              WHERE filed.repo = open.name OR filed.repo = open.repo OR starts_with(filed.repo, open.repo || '/'))
            AND (
              EXISTS (SELECT 1 FROM factory.thread_acts a
                WHERE a.thread = ${chat.thread} AND a.target = artifacts.id AND a.act IN ('artifact.new', 'artifact.revise'))
              -- a plan it holds, or held last: one another chat took over is that chat's
              OR EXISTS (SELECT 1 FROM factory.artifact_plans p
                JOIN factory.thread_plans held ON held.project || '/' || held.plan = p.plan
                WHERE p.artifact_id = artifacts.id AND held.thread = ${chat.thread}
                  AND (held.until IS NULL OR NOT EXISTS (SELECT 1 FROM factory.thread_plans other
                    WHERE other.project = held.project AND other.plan = held.plan AND other.until IS NULL)))
              OR artifacts.id IN (SELECT named[1] FROM factory.thread_messages m,
                regexp_matches(concat_ws(' ', m.text, m.card), '(artifact_[0-9A-Za-z-]+)', 'g') AS named
                WHERE m.thread = ${chat.thread})
            )`
        : tx``
      const rows: unknown[] = await tx`
        SELECT artifacts.*,
          (SELECT i.state = 'closed' FROM factory.issues i WHERE i.id = artifacts.issue_id) AS issue_closed,
          (SELECT i.repo FROM factory.issues i WHERE i.id = artifacts.issue_id) AS issue_repo,
          (SELECT s.opened_at FROM factory.artifact_seen s WHERE s.subject_id = artifacts.id) AS opened_at,
          EXISTS (SELECT 1 FROM factory.annotations n WHERE n.artifact_id = artifacts.id AND n.author = 'owner') AS owner_commented,
          (SELECT json_agg(json_build_object('plan', p.plan, 'how', p.how) ORDER BY p.at, p.plan)
            FROM factory.artifact_plans p WHERE p.artifact_id = artifacts.id) AS plans
        FROM factory.artifacts
        WHERE (${filter.issueId ?? null}::text IS NULL OR issue_id = ${filter.issueId ?? null}
            OR EXISTS (SELECT 1 FROM factory.artifact_links l
              WHERE l.artifact_id = artifacts.id AND l.issue_id = ${filter.issueId ?? null}))
          AND (${filter.kind ?? null}::text IS NULL OR kind = ${filter.kind ?? null})
          AND (${filter.format ?? null}::text IS NULL OR format = ${filter.format ?? null})
          AND (${filter.title ?? null}::text IS NULL OR title = ${filter.title ?? null})
          AND (${filter.retired ?? false}::boolean OR retired_at IS NULL)
          AND (${filter.plan ?? null}::text IS NULL OR (kind <> 'decision' AND EXISTS (SELECT 1 FROM factory.artifact_plans p
            WHERE p.artifact_id = artifacts.id AND p.plan = ${filter.plan ?? null})))
          ${inChat}
          AND (${filter.before ?? null}::text IS NULL OR ${after})
        ORDER BY ${order} LIMIT ${filter.limit}`
      return rows.map(artifactOf)
    },

    async markArtifactSeen(artifact, revision, at, relayedBy, opened) {
      // an open counts when the last counted one is ten minutes old; time and count move together
      const counts = tx`EXCLUDED.opened_at IS NOT NULL
        AND (factory.artifact_seen.opened_at IS NULL OR factory.artifact_seen.opened_at <= EXCLUDED.opened_at - interval '10 minutes')`
      // an opening at a newer revision moves the one open until now into `opened_before`; a look at an older one moves nothing
      const newer = tx`EXCLUDED.opened_revision > COALESCE(factory.artifact_seen.opened_revision, 0)`
      const rows: unknown[] = await tx`
        INSERT INTO factory.artifact_seen (subject_id, kind, revision_seen, seen_at, relayed_by, opened_at, opened_count,
          opened_revision, opened_revision_at)
        SELECT a.id, 'artifact',
          LEAST(COALESCE(${revision}::int, latest.n), latest.n), ${at}, ${relayedBy ?? null},
          ${opened ? at : null}::timestamptz, ${opened ? 1 : 0}::int,
          CASE WHEN ${opened}::boolean THEN LEAST(COALESCE(${revision}::int, latest.n), latest.n) END,
          ${opened ? at : null}::timestamptz
        FROM factory.artifacts a
        CROSS JOIN LATERAL (SELECT COALESCE(max(r.n), 0) AS n FROM factory.artifact_revisions r WHERE r.artifact_id = a.id) latest
        WHERE a.id = ${artifact}
        ON CONFLICT (subject_id) DO UPDATE SET
          revision_seen = GREATEST(factory.artifact_seen.revision_seen, EXCLUDED.revision_seen),
          seen_at = GREATEST(factory.artifact_seen.seen_at, EXCLUDED.seen_at),
          opened_at = CASE WHEN ${counts} THEN EXCLUDED.opened_at ELSE factory.artifact_seen.opened_at END,
          opened_count = factory.artifact_seen.opened_count + CASE WHEN ${counts} THEN 1 ELSE 0 END,
          opened_before = CASE
            WHEN ${newer} THEN factory.artifact_seen.opened_revision
            WHEN EXCLUDED.opened_revision = factory.artifact_seen.opened_revision
              AND factory.artifact_seen.opened_revision_at <= EXCLUDED.opened_at - make_interval(hours => ${OPENED_BEFORE_HOURS}) THEN NULL
            ELSE factory.artifact_seen.opened_before END,
          opened_revision = GREATEST(factory.artifact_seen.opened_revision, EXCLUDED.opened_revision),
          opened_revision_at = CASE WHEN ${newer} THEN EXCLUDED.opened_at ELSE factory.artifact_seen.opened_revision_at END,
          -- the mark that says what was seen says who: a look at an older revision changes neither
          relayed_by = CASE WHEN EXCLUDED.revision_seen >= factory.artifact_seen.revision_seen
            THEN EXCLUDED.relayed_by ELSE factory.artifact_seen.relayed_by END
        RETURNING subject_id`
      await tx`DELETE FROM factory.marked_new WHERE subject_id = ${artifact} OR marked_by = ${artifact}`
      return rows.length === 1
    },

    async markArtifactUnread(artifact, at) {
      const found: unknown[] = await tx`SELECT 1 FROM factory.artifacts WHERE id = ${artifact}`
      if (found.length === 0) return false
      // a lead page stands for its collection, so the collection's mark goes with it
      await tx`
        INSERT INTO factory.marked_new (subject_id, marked_by, at)
        SELECT subject, ${artifact}, ${at} FROM (
          SELECT ${artifact}::text AS subject
          UNION SELECT id FROM factory.artifact_collections WHERE lead_artifact_id = ${artifact}) marked
        ON CONFLICT DO NOTHING`
      return true
    },

    async unmarkArtifactUnread(artifact) {
      const found: unknown[] = await tx`SELECT 1 FROM factory.artifacts WHERE id = ${artifact}`
      if (found.length === 0) return false
      await tx`DELETE FROM factory.marked_new WHERE marked_by = ${artifact}`
      return true
    },

    async openedMark(id) {
      const [row] = await tx`
        SELECT opened_revision, opened_revision_at, opened_before FROM factory.artifact_seen WHERE subject_id = ${id}`
      if (!row?.opened_revision) return null
      return { revision: row.opened_revision, since: row.opened_revision_at, before: row.opened_before }
    },

    async artifactStats(ids) {
      const stats = new Map<ArtifactId, ArtifactStats>()
      if (ids.length === 0) return stats
      const rows: { id: string; revision_count: number; latest_at: Date | null; open_comments: number }[] = await tx`
        SELECT a.id,
          (SELECT count(*)::int FROM factory.artifact_revisions r WHERE r.artifact_id = a.id) AS revision_count,
          (SELECT max(r.created_at) FROM factory.artifact_revisions r WHERE r.artifact_id = a.id) AS latest_at,
          (SELECT count(*)::int FROM factory.annotations n
            WHERE n.artifact_id = a.id AND n.author = 'owner' AND n.disposition IS NULL) AS open_comments
        FROM factory.artifacts a
        WHERE a.id IN ${tx([...ids] as string[])}`
      for (const row of rows) {
        stats.set(row.id as ArtifactId, {
          revisionCount: row.revision_count,
          latestRevisionAt: row.latest_at,
          openComments: row.open_comments,
        })
      }
      return stats
    },

    async seenMarks(ids) {
      const marks = new Map<ArtifactId, SeenMark>()
      if (ids.length === 0) return marks
      const rows: { subject_id: string; revision_seen: number | null; seen_at: Date }[] = await tx`
        SELECT subject_id, revision_seen, seen_at FROM factory.artifact_standing
        WHERE subject_id IN ${tx([...ids] as string[])}`
      for (const row of rows) marks.set(row.subject_id as ArtifactId, { revision: row.revision_seen, at: row.seen_at })
      return marks
    },

    async artifactChanges(ids) {
      const changes = new Map<ArtifactId, ChangeFact[]>(ids.map((id) => [id, []]))
      if (ids.length === 0) return changes
      const list = tx([...ids] as string[])
      const revised: { artifact_id: string; n: number; note: string | null; at: Date }[] = await tx`
        SELECT r.artifact_id, r.n, r.note, r.created_at AS at
        FROM factory.artifact_revisions r
        JOIN factory.artifact_standing s ON s.subject_id = r.artifact_id
        WHERE r.artifact_id IN ${list} AND r.n > COALESCE(s.revision_seen, 0)
        ORDER BY r.created_at, r.n`
      const replied: {
        artifact_id: string
        quote: string
        disposition: string
        disposition_note: string | null
        at: Date
      }[] = await tx`
        SELECT n.artifact_id, n.quote, n.disposition, n.disposition_note, n.disposed_at AS at
        FROM factory.annotations n
        JOIN factory.artifact_standing s ON s.subject_id = n.artifact_id
        WHERE n.artifact_id IN ${list} AND n.author = 'owner' AND n.disposition IS NOT NULL AND n.disposed_at > s.seen_at
        ORDER BY n.disposed_at, n.id`
      for (const row of revised) {
        changes.get(row.artifact_id as ArtifactId)?.push({ kind: 'revised', n: row.n, note: row.note, at: row.at })
      }
      for (const row of replied) {
        changes.get(row.artifact_id as ArtifactId)?.push({
          kind: 'reply',
          quote: row.quote,
          disposition: row.disposition,
          note: row.disposition_note,
          at: row.at,
        })
      }
      for (const facts of changes.values()) facts.sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0))
      return changes
    },

    async retireArtifact(artifact, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.artifacts SET retired_at = ${at} WHERE id = ${artifact} AND retired_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async restoreArtifact(artifact) {
      const rows: unknown[] = await tx`
        UPDATE factory.artifacts SET retired_at = NULL WHERE id = ${artifact} AND retired_at IS NOT NULL RETURNING id`
      return rows.length === 1
    },

    async linkArtifact(artifact, issue, at) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.artifact_links (artifact_id, issue_id, linked_at)
        VALUES (${artifact}, ${issue}, ${at})
        ON CONFLICT DO NOTHING
        RETURNING artifact_id`
      return rows.length === 1
    },

    async artifactLinks(ids) {
      const links = new Map<ArtifactId, IssueId[]>(ids.map((id) => [id, []]))
      if (ids.length === 0) return links
      const rows: { artifact_id: string; issue_id: string }[] = await tx`
        SELECT artifact_id, issue_id FROM factory.artifact_links
        WHERE artifact_id IN ${tx([...ids])} ORDER BY linked_at, issue_id`
      for (const row of rows) links.get(row.artifact_id as ArtifactId)?.push(row.issue_id as IssueId)
      return links
    },

    async insertRevision(r) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, note, created_at, filer)
        VALUES (${r.artifactId}, ${r.n}, ${r.key}, ${r.blob}, ${r.sha256}, ${r.bytes}, ${r.note}, ${r.createdAt},
          ${r.filer ? JSON.stringify(r.filer) : null}::text::jsonb)
        ON CONFLICT DO NOTHING
        RETURNING n`
      return rows.length === 1
    },

    async addArtifactPlans(artifact, plans, at) {
      for (const { plan, how } of plans) {
        await tx`
          INSERT INTO factory.artifact_plans (artifact_id, plan, how, at) VALUES (${artifact}, ${plan}, ${how}, ${at})
          ON CONFLICT DO NOTHING`
      }
    },

    async restateArtifactPlans(artifact, plans, at) {
      const before = await planNames(tx, artifact)
      await tx`DELETE FROM factory.artifact_plans WHERE artifact_id = ${artifact}`
      await tx`UPDATE factory.artifacts SET plan_product = NULL WHERE id = ${artifact}`
      await this.addArtifactPlans(
        artifact,
        plans.map((plan) => ({ plan, how: 'stated' as const })),
        at,
      )
      await forgetSteps(tx, artifact, before)
    },

    async documentsToPlace(limit) {
      const rows: { id: string }[] = await tx`
        WITH plans AS (SELECT GREATEST(
          (SELECT max(synced_at) FROM factory.plans), (SELECT max(synced_at) FROM factory.plan_rows),
          (SELECT max(filed_at) FROM factory.planning_filed_rows)) AS changed_at)
        SELECT a.id FROM factory.artifacts a CROSS JOIN plans
        WHERE a.kind <> 'decision' AND (a.plans_checked_at IS NULL OR a.plans_checked_at < plans.changed_at
          OR EXISTS (SELECT 1 FROM factory.artifact_revisions r WHERE r.artifact_id = a.id AND r.created_at > a.plans_checked_at)
          OR EXISTS (SELECT 1 FROM factory.artifact_links l WHERE l.artifact_id = a.id AND l.linked_at > a.plans_checked_at))
        ORDER BY a.plans_checked_at NULLS FIRST, a.id LIMIT ${limit}`
      return this.documents(rows.map((row) => row.id as ArtifactId))
    },

    async documents(ids) {
      if (ids.length === 0) return []
      const rows: unknown[] = await tx`
        SELECT a.id, a.title, a.created_at, COALESCE(a.repo, i.repo) AS repo,
          (SELECT json_agg(p.plan) FROM factory.artifact_plans p WHERE p.artifact_id = a.id AND p.how = 'stated') AS stated,
          (SELECT json_agg(l.issue_id) FROM factory.artifact_links l WHERE l.artifact_id = a.id) AS links,
          a.issue_id,
          (SELECT r.filer->>'session' FROM factory.artifact_revisions r WHERE r.artifact_id = a.id ORDER BY r.n LIMIT 1) AS session
        FROM factory.artifacts a LEFT JOIN factory.issues i ON i.id = a.issue_id
        WHERE a.id IN ${tx([...ids])} AND a.kind <> 'decision'`
      return rows.map((raw) => {
        const row = DocumentRow.parse(raw)
        return {
          id: row.id,
          title: row.title,
          createdAt: row.created_at,
          repo: row.repo,
          stated: row.stated ?? [],
          issues: [...(row.issue_id ? [row.issue_id] : []), ...(row.links ?? [])],
          session: row.session,
        }
      })
    },

    async planFacts(documents) {
      const issues = [...new Set(documents.flatMap((document) => document.issues))]
      const sessions = [...new Set(documents.flatMap((document) => document.session ?? []))]
      const issueRows: { issue_id: string; plan: string }[] =
        issues.length === 0
          ? []
          : await tx`
              SELECT issue_id, plan FROM ${issuePlanRows(tx)}
              WHERE issue_id IN ${tx(issues)} AND plan IS NOT NULL`
      const landings: { plan: string; session: string; at: Date }[] =
        sessions.length === 0
          ? []
          : await tx`SELECT plan, session, at FROM factory.plan_landings WHERE session IN ${tx(sessions)}`
      const plans: { id: string; name: string | null; title: string | null; documents: string[] | null }[] =
        await tx`SELECT id, name, title, documents FROM factory.plans`
      const rows: { plan: string; facts: string }[] = await tx`
        SELECT project || '/' || plan AS plan, facts::text AS facts FROM factory.plan_rows
        WHERE plan <> '' AND strpos(facts::text, 'artifact_') > 0`
      const named = new Map<string, Set<string>>()
      const name = (plan: string, ids: readonly string[]) => {
        for (const id of ids) named.set(id, (named.get(id) ?? new Set()).add(plan))
      }
      for (const plan of plans) name(plan.id, plan.documents ?? [])
      for (const row of rows) name(row.plan, documentIdsIn(row.facts))
      return {
        issuePlans: new Map(issueRows.map((row) => [row.issue_id, row.plan])),
        named: new Map([...named].map(([id, found]) => [id, [...found]])),
        landings,
        plans,
      }
    },

    async placeArtifact(artifact, placement, at, checked) {
      const found = placement.plans.filter((plan) => plan.how !== 'stated')
      const keys = found.map(({ plan, how }) => `${plan} ${how}`)
      const before = await planNames(tx, artifact)
      await tx`
        DELETE FROM factory.artifact_plans WHERE artifact_id = ${artifact} AND how <> 'stated'
          AND NOT (plan || ' ' || how = ANY(${tx.array(keys, 'TEXT')}))`
      await this.addArtifactPlans(artifact, found, at)
      await forgetSteps(tx, artifact, before)
      if (checked) {
        await tx`
          UPDATE factory.artifacts SET plans_checked_at = ${checked}, plan_product = ${placement.product}
          WHERE id = ${artifact}`
      }
    },

    async leadIssueOfSession(session) {
      const [row] = await tx`
        SELECT issue_id FROM factory.lead_hook_events
        WHERE session = ${session} OR payload->>'claudeSessionId' = ${session}
        ORDER BY at DESC LIMIT 1`
      return row ? (z.object({ issue_id: z.string() }).parse(row).issue_id as IssueId) : null
    },

    async revisions(id) {
      const rows: unknown[] = await tx`SELECT * FROM factory.artifact_revisions WHERE artifact_id = ${id} ORDER BY n`
      return rows.map(revisionOf)
    },

    async insertAnnotation(a) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.annotations (id, key, artifact_id, revision, quote, path, occurrence, prefix, suffix, image, comment, author, at)
        VALUES (${a.id}, ${a.key}, ${a.artifactId}, ${a.revision}, ${a.quote}, ${a.path}, ${a.occurrence}, ${a.prefix}, ${a.suffix}, ${a.image ? JSON.stringify(a.image) : null}::text::jsonb, ${a.comment}, ${a.author}, ${a.at})
        ON CONFLICT (key) DO NOTHING
        RETURNING id`
      return rows.length === 1
    },

    async annotationByKey(key) {
      const [row] = await tx`SELECT * FROM factory.annotations WHERE key = ${key}`
      return row ? annotationOf(row) : null
    },

    async annotation(id) {
      const [row] = await tx`SELECT * FROM factory.annotations WHERE id = ${id}`
      return row ? annotationOf(row) : null
    },

    async editAnnotation(id, comment, key, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.annotations SET comment = ${comment}, key = ${key}, edited_at = ${at},
          disposition = NULL, disposition_note = NULL, disposed_at = NULL
        WHERE id = ${id} AND comment IS DISTINCT FROM ${comment}
        RETURNING id`
      return rows.length === 1
    },

    async deleteAnnotation(id) {
      const rows: unknown[] = await tx`DELETE FROM factory.annotations WHERE id = ${id} RETURNING id`
      return rows.length === 1
    },

    async disposeAnnotation(id, disposition, note, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.annotations SET disposition = ${disposition}, disposition_note = ${note}, disposed_at = ${at}
        WHERE id = ${id} AND (disposition IS DISTINCT FROM ${disposition} OR disposition_note IS DISTINCT FROM ${note})
        RETURNING id`
      return rows.length === 1
    },

    async placeAnnotation(id, revision, place) {
      const json = place ? JSON.stringify(place) : null
      const rows: unknown[] = await tx`
        UPDATE factory.annotations SET now_revision = ${revision}, now_place = ${json}::text::jsonb
        WHERE id = ${id} AND (now_revision IS DISTINCT FROM ${revision} OR now_place IS DISTINCT FROM ${json}::text::jsonb)
        RETURNING id`
      return rows.length === 1
    },

    async placeUnplaced(id, revision, place) {
      const json = place ? JSON.stringify(place) : null
      await tx`
        UPDATE factory.annotations SET now_revision = ${revision}, now_place = ${json}::text::jsonb
        WHERE id = ${id} AND now_revision IS NULL`
    },

    async unplacedAnnotations(limit) {
      const rows: unknown[] = await tx`
        SELECT n.* FROM factory.annotations n
        WHERE n.now_revision IS NULL AND n.author = 'owner' AND n.path IS DISTINCT FROM 'global'
          AND EXISTS (SELECT 1 FROM factory.artifact_revisions r WHERE r.artifact_id = n.artifact_id AND r.n > n.revision)
        ORDER BY n.at, n.id LIMIT ${limit}`
      return rows.map(annotationOf)
    },

    async annotations(id) {
      const rows: unknown[] = await tx`SELECT * FROM factory.annotations WHERE artifact_id = ${id} ORDER BY at, id`
      return rows.map(annotationOf)
    },

    async insertVerdict(v) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.verdicts (artifact_id, revision, key, verdict, note, at, by, relayed_by)
        VALUES (${v.artifactId}, ${v.revision}, ${v.key}, ${v.verdict}, ${v.note}, ${v.at}, ${v.by}, ${v.relayedBy ?? null})
        ON CONFLICT DO NOTHING
        RETURNING revision`
      return rows.length === 1
    },

    async replaceDelegatedVerdict(v) {
      const [row] = await tx`
        UPDATE factory.verdicts
        SET verdict = ${v.verdict}, note = ${v.note}, at = ${v.at}, by = ${v.by}, relayed_by = NULL
        WHERE artifact_id = ${v.artifactId} AND revision = ${v.revision}
          AND (by = 'orchestrator' OR relayed_by IS NOT NULL)
        RETURNING *`
      return row ? verdictOf(row) : null
    },

    async verdictByKey(key) {
      const [row] = await tx`SELECT * FROM factory.verdicts WHERE key = ${key}`
      return row ? verdictOf(row) : null
    },

    async verdicts(id) {
      const rows: unknown[] = await tx`SELECT * FROM factory.verdicts WHERE artifact_id = ${id} ORDER BY revision`
      return rows.map(verdictOf)
    },

    async undecidedSpecs(now, limit) {
      const rows: unknown[] = await tx`
        SELECT a.id, r.n
        FROM factory.artifacts a
        JOIN factory.issues i ON i.id = a.issue_id
        JOIN LATERAL (
          SELECT n, created_at FROM factory.artifact_revisions WHERE artifact_id = a.id ORDER BY n DESC LIMIT 1
        ) r ON true
        LEFT JOIN factory.spec_paths s ON s.artifact_id = a.id AND s.revision = r.n
        WHERE a.kind = 'spec' AND i.state <> 'closed'
          AND NOT EXISTS (SELECT 1 FROM factory.verdicts v WHERE v.artifact_id = a.id AND v.revision = r.n)
          AND (s.artifact_id IS NULL OR (s.outcome IS NULL AND (s.retry_at IS NULL OR s.retry_at <= ${now})))
        ORDER BY r.created_at, a.id LIMIT ${limit}`
      return rows.map((raw) => {
        const row = IdCountRow.parse(raw)
        return { artifact: row.id as ArtifactId, revision: row.n }
      })
    },

    async lockSpecRevision(id, revision, options = { lock: true }) {
      const [artifactRow] = options.lock
        ? await tx`SELECT * FROM factory.artifacts WHERE id = ${id} AND kind = 'spec' FOR UPDATE`
        : await tx`SELECT * FROM factory.artifacts WHERE id = ${id} AND kind = 'spec'`
      if (!artifactRow) return null
      const artifact = artifactOf(artifactRow)
      const revisions: unknown[] = await tx`
        SELECT * FROM factory.artifact_revisions WHERE artifact_id = ${id} ORDER BY n DESC LIMIT 1`
      const latest = revisions[0] ? revisionOf(revisions[0]) : null
      if (!latest || latest.n !== revision) return null
      const [origin] = await tx`
        SELECT
          EXISTS (SELECT 1 FROM factory.replans p WHERE p.issue_id = ${artifact.issueId}) AS replan,
          EXISTS (
            SELECT 1 FROM factory.issue_events e
            WHERE e.issue_id = ${artifact.issueId} AND e.kind = 'settled' AND e.result = 'applied'
              AND e.payload->>'checkpoint' = 'spec'
          ) AS triaged,
          EXISTS (
            SELECT 1 FROM factory.issues gi
            WHERE gi.id = ${artifact.issueId} AND gi.checkpoint = 'gate'
          ) AS gate`
      const facts = z.object({ replan: z.boolean(), triaged: z.boolean(), gate: z.boolean() }).parse(origin)
      const gateRows = await replanGateRows(tx, artifact.issueId)
      const verdicts: unknown[] = await tx`
        SELECT * FROM factory.verdicts WHERE artifact_id = ${id} ORDER BY revision`
      const all = verdicts.map(verdictOf)
      const [pathRow] = await tx`
        SELECT * FROM factory.spec_paths WHERE artifact_id = ${id} AND revision = ${revision}`
      return {
        artifact,
        revision: latest,
        origin: {
          replan: facts.replan,
          triaged: facts.triaged,
          gate: facts.gate,
          gateRows,
        },
        answered: all.some((v) => v.revision === revision),
        recorded: pathRow ? specPathRowOf(pathRow) : null,
      }
    },

    async specPath(id, revision) {
      const [row] = await tx`SELECT * FROM factory.spec_paths WHERE artifact_id = ${id} AND revision = ${revision}`
      return row ? specPathRowOf(row) : null
    },

    async recordSpecPath(s) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.spec_paths (artifact_id, revision, outcome, by, source, note, tries, retry_at, at)
        VALUES (${s.artifactId}, ${s.revision}, ${s.outcome}, ${s.by}, ${s.source}, ${s.note?.slice(0, 300) ?? null},
                ${s.tries}, ${s.retryAt}, ${s.at})
        ON CONFLICT (artifact_id, revision) DO UPDATE SET
          outcome = EXCLUDED.outcome, by = EXCLUDED.by, source = EXCLUDED.source, note = EXCLUDED.note,
          tries = EXCLUDED.tries, retry_at = EXCLUDED.retry_at, at = EXCLUDED.at
        WHERE factory.spec_paths.outcome IS NULL
        RETURNING revision`
      return rows.length === 1
    },

    async recheckCandidates({ reachedBefore, limit }) {
      const rows: unknown[] = await tx`
        WITH reached AS (
          SELECT 'decision' AS kind, d.id, d.issue_id, s.at AS reached_at
          FROM factory.decisions d
          JOIN factory.decision_steps s ON s.decision_id = d.id AND s.step = 'owner' AND s.outcome = 'open'
          WHERE d.answered_at IS NULL AND d.withdrawn_at IS NULL AND s.at <= ${reachedBefore}
          UNION ALL
          SELECT 'errand', e.id, e.issue_id, e.reached_owner_at
          FROM factory.errands e
          WHERE e.done_at IS NULL AND e.issue_id IS NOT NULL AND e.reached_owner_at <= ${reachedBefore}
        )
        SELECT r.kind, r.id, r.issue_id, r.reached_at, last.at AS last_at, last.through_version
        FROM reached r
        LEFT JOIN LATERAL (
          SELECT c.at, c.through_version FROM factory.checkpoint_rechecks c
          WHERE c.checkpoint_id = r.id ORDER BY c.through_version DESC LIMIT 1
        ) last ON true
        WHERE last.at IS NULL OR last.at <= ${reachedBefore}
        ORDER BY r.reached_at, r.id LIMIT ${limit}`
      return rows.map((raw): RecheckCandidate => {
        const row = RecheckRow.parse(raw)
        return {
          kind: row.kind,
          id: row.id,
          issueId: row.issue_id as IssueId,
          reachedAt: row.reached_at,
          lastCheckedAt: row.last_at,
          throughVersion: row.through_version,
        }
      })
    },

    async staleReviews({ before, limit }) {
      const rows: unknown[] = await tx`
        SELECT a.id, a.issue_id, a.kind, a.title, r.n, r.created_at
        FROM factory.artifacts a
        JOIN LATERAL (
          SELECT n, created_at FROM factory.artifact_revisions WHERE artifact_id = a.id ORDER BY n DESC LIMIT 1
        ) r ON true
        WHERE a.kind IN ('concept', 'spec') AND r.created_at <= ${before}
          AND NOT EXISTS (SELECT 1 FROM factory.verdicts v WHERE v.artifact_id = a.id AND v.revision = r.n)
          AND NOT EXISTS (
            SELECT 1 FROM factory.checkpoint_rechecks c WHERE c.checkpoint_id = a.id AND c.through_version = r.n)
          -- a lead's plan (settled by rule when handed over, with no verdict) waited for no one: nothing to default or withdraw
          AND NOT EXISTS (
            SELECT 1 FROM factory.spec_paths s WHERE s.artifact_id = a.id AND s.revision = r.n AND s.outcome = 'settled')
          -- an owner gate waits for his own verdict: no default after the hours (it is looked at only once it is closed)
          AND NOT EXISTS (
            SELECT 1 FROM factory.issues gi
            WHERE gi.id = a.issue_id AND gi.state <> 'closed' AND gi.checkpoint = 'gate')
        ORDER BY r.created_at, a.id LIMIT ${limit}`
      return rows.map((raw) => {
        const row = StaleReviewRow.parse(raw)
        return {
          artifact: row.id,
          issueId: row.issue_id as IssueId,
          kind: row.kind,
          title: row.title,
          revision: row.n,
          at: row.created_at,
        }
      })
    },

    async insertRecheck(recheck) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.checkpoint_rechecks
          (checkpoint_id, kind, issue_id, through_version, outcome, by, reason, at)
        VALUES (${recheck.checkpointId}, ${recheck.kind}, ${recheck.issueId}, ${recheck.throughVersion},
                ${recheck.outcome}, ${recheck.by}, ${recheck.reason.slice(0, 300)}, ${recheck.at})
        ON CONFLICT (checkpoint_id, through_version) DO NOTHING
        RETURNING checkpoint_id`
      return rows.length === 1
    },

    async planPage(page: Page, at) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.checkpoint_pages (key, kind, checkpoint, issue_id, title, body, link, actions, planned_at)
        VALUES (${page.key}, ${page.kind}, ${page.checkpoint}, ${page.issueId === '' ? null : page.issueId}, ${page.title}, ${page.body}, ${page.link},
                ${page.actions}, ${at})
        ON CONFLICT (key) DO UPDATE SET
          issue_id = excluded.issue_id, title = ${page.title}, body = ${page.body}, link = ${page.link},
          actions = ${page.actions}, planned_at = ${at},
          cancelled_at = NULL, attempts = 0, error = NULL, claimed_until = NULL
        WHERE factory.checkpoint_pages.sent_at IS NULL AND factory.checkpoint_pages.cancelled_at IS NOT NULL
        RETURNING key`
      return rows.length === 1
    },

    async cancelPages(checkpoint, at) {
      await tx`
        UPDATE factory.checkpoint_pages SET cancelled_at = ${at}
        WHERE checkpoint = ${checkpoint} AND sent_at IS NULL AND cancelled_at IS NULL`
    },

    async cancelPagesPlannedIn({ from, to, at }) {
      const rows: unknown[] = await tx`
        UPDATE factory.checkpoint_pages SET cancelled_at = ${at}
        WHERE sent_at IS NULL AND cancelled_at IS NULL AND planned_at >= ${from} AND planned_at < ${to}
          AND COALESCE((
            SELECT e.payload->>'kind' FROM factory.issue_events e
            WHERE e.issue_id = checkpoint_pages.issue_id AND e.kind IN ('filed', 'settled') AND e.result = 'applied'
              AND e.payload->>'kind' IS NOT NULL
            ORDER BY e.version DESC LIMIT 1), '') <> 'incident'
        RETURNING key`
      return rows.length
    },

    async claimPages({ now, until, limit, incidentsOnly, resting = [] }) {
      const rows: unknown[] = await tx`
        WITH due AS (
          SELECT key FROM factory.checkpoint_pages
          WHERE sent_at IS NULL AND cancelled_at IS NULL
            AND (not_before IS NULL OR not_before <= ${now})
            AND (claimed_until IS NULL OR claimed_until <= ${now})
            AND NOT (kind <> 'letter' AND checkpoint = ANY (SELECT jsonb_array_elements_text(${JSON.stringify(resting)}::text::jsonb)))
            AND (NOT ${incidentsOnly}::boolean OR kind = 'letter' OR (
              SELECT e.payload->>'kind' FROM factory.issue_events e
              WHERE e.issue_id = checkpoint_pages.issue_id AND e.kind IN ('filed', 'settled') AND e.result = 'applied'
                AND e.payload->>'kind' IS NOT NULL
              ORDER BY e.version DESC LIMIT 1) = 'incident')
          ORDER BY planned_at, key
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE factory.checkpoint_pages p SET claimed_until = ${until}, attempts = p.attempts + 1
        FROM due WHERE p.key = due.key
        RETURNING p.*`
      return rows
        .map((raw) => PageRow.parse(raw))
        .sort((a, b) => a.planned_at.getTime() - b.planned_at.getTime() || a.key.localeCompare(b.key))
        .map((row) => ({
          key: row.key as Key,
          kind: row.kind,
          checkpoint: row.checkpoint,
          issueId: row.issue_id ?? '',
          title: row.title,
          body: row.body,
          link: row.link,
          actions: row.actions ?? [],
          attempts: row.attempts,
          plannedAt: row.planned_at,
        }))
    },

    async recordPage(key, run) {
      if (run.ok) {
        await tx`
          UPDATE factory.checkpoint_pages
          SET sent_at = ${run.at}, ntfy_at = ${run.ntfy ? run.at : null}, claimed_until = NULL, error = NULL
          WHERE key = ${key}`
        return
      }
      await tx`
        UPDATE factory.checkpoint_pages
        SET error = ${`${run.error.kind}: ${run.error.detail}`}, claimed_until = NULL,
            not_before = ${run.retryAt}
        WHERE key = ${key} AND sent_at IS NULL`
    },

    async pagesToClear(limit) {
      // A review is over with a verdict on its newest revision, a Spec path that settled it, or its Issue closed.
      const rows: unknown[] = await tx`
        SELECT p.checkpoint FROM factory.checkpoint_pages p
        WHERE p.ntfy_at IS NOT NULL AND p.cleared_at IS NULL AND p.checkpoint <> ${SITTING_NOTICE}
          AND CASE p.kind
            WHEN 'decision' THEN EXISTS (
              SELECT 1 FROM factory.decisions d
              WHERE d.id = p.checkpoint AND (d.answered_at IS NOT NULL OR d.withdrawn_at IS NOT NULL))
            WHEN 'errand' THEN EXISTS (
              SELECT 1 FROM factory.errands e WHERE e.id = p.checkpoint AND e.done_at IS NOT NULL)
            WHEN 'review' THEN EXISTS (
              SELECT 1 FROM factory.artifacts a
              CROSS JOIN LATERAL (
                SELECT n FROM factory.artifact_revisions WHERE artifact_id = a.id ORDER BY n DESC LIMIT 1) r
              WHERE a.id = p.checkpoint AND (
                EXISTS (SELECT 1 FROM factory.verdicts v WHERE v.artifact_id = a.id AND v.revision = r.n)
                OR EXISTS (
                  SELECT 1 FROM factory.spec_paths s
                  WHERE s.artifact_id = a.id AND s.revision = r.n AND s.outcome = 'settled')
                OR EXISTS (SELECT 1 FROM factory.issues i WHERE i.id = a.issue_id AND i.state = 'closed')))
            ELSE false
          END
        GROUP BY p.checkpoint ORDER BY min(p.ntfy_at), p.checkpoint LIMIT ${limit}`
      return rows.map((raw) => ToClearRow.parse(raw).checkpoint)
    },

    async markCleared(checkpoint, at) {
      await tx`
        UPDATE factory.checkpoint_pages SET cleared_at = ${at}
        WHERE checkpoint = ${checkpoint} AND ntfy_at IS NOT NULL AND cleared_at IS NULL`
    },

    async releaseDeadClaims() {
      const pages: unknown[] = await tx`
        UPDATE factory.checkpoint_pages SET claimed_until = NULL
        WHERE claimed_until IS NOT NULL AND sent_at IS NULL AND cancelled_at IS NULL
        RETURNING key`
      return { pages: pages.length }
    },

    async pagedAmong(checkpoints) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.checkpoint_pages
        WHERE checkpoint = ANY (SELECT jsonb_array_elements_text(${JSON.stringify(checkpoints)}::text::jsonb))
          AND (sent_at IS NOT NULL OR cancelled_at IS NULL)
        LIMIT 1`
      return rows.length === 1
    },

    async refilePage(checkpoints, page) {
      await tx`
        UPDATE factory.checkpoint_pages
        SET issue_id = ${page.issueId === '' ? null : page.issueId}, title = ${page.title}, body = ${page.body}
        WHERE checkpoint = ANY (SELECT jsonb_array_elements_text(${JSON.stringify(checkpoints)}::text::jsonb))
          AND sent_at IS NULL AND cancelled_at IS NULL`
    },

    async lastSittingNotice() {
      const [row] = await tx`
        SELECT max(planned_at) AS at FROM factory.checkpoint_pages WHERE checkpoint = ${SITTING_NOTICE}`
      return PlannedRow.parse(row).at
    },

    async pages(limit) {
      const rows: unknown[] =
        await tx`SELECT * FROM factory.checkpoint_pages ORDER BY planned_at DESC, key DESC LIMIT ${limit}`
      return rows.map((raw) => pageRecord(PageRow.parse(raw)))
    },

    async pageOf(key) {
      const [raw]: unknown[] = await tx`SELECT * FROM factory.checkpoint_pages WHERE key = ${key}`
      return raw === undefined ? null : pageRecord(PageRow.parse(raw))
    },

    async insertAsk(ask) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.checkpoint_asks (key, kind, checkpoint, form, issue_id, state, iris_id, readings, placed_at)
        VALUES (${ask.key}, ${ask.kind}, ${ask.checkpoint}, ${ask.form}, ${ask.issueId}, ${ask.state}, ${ask.irisId},
                ${ask.readings}, ${ask.placedAt})
        ON CONFLICT (key) DO NOTHING
        RETURNING key`
      return rows.length === 1
    },

    async asksOf(checkpoint) {
      const rows: unknown[] =
        await tx`SELECT * FROM factory.checkpoint_asks WHERE checkpoint = ${checkpoint} ORDER BY placed_at, key`
      return rows.map(askRecord)
    },

    async openAsks() {
      const rows: unknown[] =
        await tx`SELECT * FROM factory.checkpoint_asks WHERE state = 'open' ORDER BY placed_at, key`
      return rows.map(askRecord)
    },

    async unsettledAsks() {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.checkpoint_asks
        WHERE state = 'answered' AND (applied_at IS NULL OR reported_at IS NULL)
        ORDER BY placed_at, key`
      return rows.map(askRecord)
    },

    async updateAsk(key, change) {
      const [raw]: unknown[] = await tx`SELECT * FROM factory.checkpoint_asks WHERE key = ${key} FOR UPDATE`
      if (raw === undefined) return false
      const ask = askRecord(raw)
      if (ask.state !== change.from) return false
      await tx`
        UPDATE factory.checkpoint_asks SET
          state = ${change.state ?? ask.state}, closed_at = ${change.closedAt ?? ask.closedAt},
          answer = ${change.answer ?? ask.answer}, applied_at = ${change.appliedAt ?? ask.appliedAt},
          applied = ${change.applied ?? ask.applied}, reported_at = ${change.reportedAt ?? ask.reportedAt}
        WHERE key = ${key}`
      return true
    },
  }
}
