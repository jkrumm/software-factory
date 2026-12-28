import { laterPlansOf } from '../../app/plan-later.ts'
import { readIssues } from '../../read/planning.ts'
import { planStatus } from '../../kernel/plan-status.ts'
import { issuePlanRows } from './issue-plan.ts'
import { postgresPlanningStore } from './planning-store.ts'
import { replacedNote } from '../../domains/errands/joined.ts'
import { projectOf } from '../../kernel/project-of.ts'
import { repoNameOf } from '../../kernel/repo-name.ts'
import { DECLINERS, type ErrandStore, type ErrandRecord } from '../../domains/errands/ports.ts'
import { isThreadActor, type ThreadActor } from '../../kernel/events.ts'
import type { SQL } from 'bun'
import * as z from 'zod'
import { ErrandCard } from '@software-factory/contract'
import { RUN_STATUSES, SCREEN_WAITS } from '../../kernel/run.ts'
import type { ErrandId } from '../../domains/errands/errand.ts'
import { cmdKeyOf, STEP_URL_SOURCE } from '../../domains/errands/match.ts'
import { NEEDS } from '../../domains/errands/need.ts'
import { HOSTS, KEYED_SETTLE_MS } from '../../domains/errands/request.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'

const PlanOfRow = z.object({ id: z.string(), plan: z.string() })

const ErrandRow = z.object({
  id: z.string(),
  key: z.string(),
  issue_id: z.string().nullable(),
  attempt: z.number().int().nullable(),
  summary: z.string(),
  detail: z.string().nullable(),
  raised_at: z.date(),
  done_at: z.date().nullable(),
  done_note: z.string().nullable(),
  reached_owner_at: z.date().nullable(),
  screen_tries: z.number().int(),
  screen_retry_at: z.date().nullable(),
  screen_by: z.enum(['rule', 'judge', 'failed']).nullable(),
  screen_note: z.string().nullable(),
  turned_away_at: z.date().nullable(),
  source: z.string().nullable(),
  command: z.string().nullable(),
  check_command: z.string().nullable(),
  done_when: z.string().nullable(),
  host: z.enum(HOSTS).nullable(),
  expires_at: z.date().nullable(),
  request_key: z.string().nullable(),
  closed_kind: z.enum(['done', 'not_needed', 'expired', 'superseded', 'turned_away', 'turned_back']).nullable(),
  closed_by: z
    .union([
      z.enum([
        'owner',
        'orchestrator',
        'owner:hermes',
        'lead',
        'check',
        'judge',
        'loop',
        'request',
        'team:queue-manager',
        'team:basalt-maintainer',
        'team:throughput-manager',
      ]),
      z.custom<ThreadActor>((value) => typeof value === 'string' && isThreadActor(value)),
    ])
    .nullable(),
  answered: z.boolean().nullable(),
  returns: z.string().nullish(),
  exchange: z.array(z.object({ who: z.string(), at: z.string(), words: z.string() })).nullish(),
  unwaited: z.boolean().nullish(),
  check_at: z.date().nullable(),
  check_note: z.string().nullable(),
  check_fails: z.number().int(),
  check_needed_at: z.date().nullable(),
  needed_at: z.date().nullable(),
  run_attempts: z.number().int(),
  run_status: z.enum(RUN_STATUSES).nullable(),
  run_exit: z.number().int().nullable(),
  run_at: z.date().nullable(),
  run_head: z.string().nullable(),
  run_tail: z.string().nullable(),
  pushed_at: z.date().nullable(),
  screen_wait: z.enum(SCREEN_WAITS).nullable(),
  need: z.enum(NEEDS).nullable(),
  approved_at: z.date().nullable(),
  approval_relayed_by: z.enum(['orchestrator', 'away']).nullable(),
  match_key: z.string().nullable(),
  about: z.string().nullable(),
  thing: z.string().nullable(),
  card: ErrandCard.nullable(),
  card_asked_at: z.date().nullable(),
  card_tries: z.number().int(),
})

const CardlessRow = z.object({
  issue_repo: z.string().nullable(),
  issue_title: z.string().nullable(),
  issue_kind: z.string().nullable(),
})

const JoinRow = z.object({
  errand_id: z.string(),
  issue_id: z.string(),
  attempt: z.number().int(),
  joined_at: z.date(),
  key: z.string(),
})

const errandOf = (raw: unknown): ErrandRecord => {
  const row = ErrandRow.parse(raw)
  return {
    id: row.id as ErrandId,
    key: row.key as Key,
    issueId: row.issue_id as IssueId | null,
    attempt: row.attempt,
    summary: row.summary,
    detail: row.detail,
    raisedAt: row.raised_at,
    doneAt: row.done_at,
    doneNote: row.done_note,
    reachedOwnerAt: row.reached_owner_at,
    screenTries: row.screen_tries,
    screenRetryAt: row.screen_retry_at,
    screenBy: row.screen_by,
    screenNote: row.screen_note,
    turnedAwayAt: row.turned_away_at,
    source: row.source,
    command: row.command,
    checkCommand: row.check_command,
    doneWhen: row.done_when,
    host: row.host,
    expiresAt: row.expires_at,
    requestKey: row.request_key,
    closedKind: row.closed_kind,
    closedBy: row.closed_by,
    ...(row.answered ? { answered: true } : {}),
    checkAt: row.check_at,
    checkNote: row.check_note,
    checkFails: row.check_fails,
    checkNeededAt: row.check_needed_at,
    neededAt: row.needed_at,
    runAttempts: row.run_attempts,
    runStatus: row.run_status,
    runExit: row.run_exit,
    runAt: row.run_at,
    runHead: row.run_head,
    runTail: row.run_tail,
    pushedAt: row.pushed_at,
    screenWait: row.screen_wait,
    need: row.need,
    approvedAt: row.approved_at,
    approvalRelayedBy: row.approval_relayed_by,
    matchKey: row.match_key,
    about: row.about,
    thing: row.thing,
    card: row.card,
    cardAskedAt: row.card_asked_at,
    cardTries: row.card_tries,
    ...(row.returns ? { returns: row.returns as ErrandId } : {}),
    ...(row.exchange ? { exchange: row.exchange } : {}),
    ...(row.unwaited ? { unwaited: true } : {}),
  }
}

const IdRow = z.object({ id: z.string() })

export function postgresErrandStore(tx: SQL): ErrandStore {
  // `shown`: the repos whose words may be read, a known project that is not a work repo (`read/work.ts` `isWorkRepo`).
  // An Errand's words (its summary, his note, the note on each Issue that joins it) reach the joiner, so an open repo reads
  // an open repo's Errand only, whatever the match; a work repo's joiner, and a caller with no repo (null), reads any.
  const readableBy = (joinerRepo: string | null) => tx`(
    WITH shown AS (
      SELECT name, repo FROM factory.planning_projects
      WHERE source = 'file' AND COALESCE(project->>'work', 'false') <> 'true')
    SELECT NOT EXISTS (SELECT 1 FROM shown s WHERE s.name = ${joinerRepo}::text OR s.repo = ${joinerRepo}::text
          OR left(${joinerRepo}::text, length(s.repo) + 1) = s.repo || '/')
        OR EXISTS (SELECT 1 FROM shown s, LATERAL (SELECT COALESCE(
            (SELECT i.repo FROM factory.issues i WHERE i.id = errands.issue_id),
            (SELECT i.repo FROM factory.errand_joins j JOIN factory.issues i ON i.id = j.issue_id
              WHERE j.errand_id = errands.id AND j.joined_at = errands.raised_at LIMIT 1),
            regexp_replace(errands.source, '^agent:', '')) AS repo) r
          WHERE s.name = r.repo OR s.repo = r.repo OR left(r.repo, length(s.repo) + 1) = s.repo || '/'))`

  // never an Errand that names another thing (`differentThings`); `sameRun` excepts the same command, which one run does
  const oneMatter = (thing: string | null, sameRun = tx`match_key LIKE 'cmd:%'`) =>
    tx`(${thing}::text IS NULL OR thing IS NULL OR thing = ${thing}::text OR ${sameRun})`

  return {
    async insertErrand(e) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.errands (id, key, issue_id, attempt, summary, detail, raised_at, reached_owner_at, screen_by,
          source, command, check_command, done_when, host, expires_at, request_key, need, match_key, about, thing, card, exchange)
        VALUES (${e.id}, ${e.key}, ${e.issueId}, ${e.attempt}, ${e.summary}, ${e.detail}, ${e.raisedAt}, ${e.reachedOwnerAt},
          ${e.screenBy}, ${e.source}, ${e.command}, ${e.checkCommand}, ${e.doneWhen}, ${e.host}, ${e.expiresAt}, ${e.requestKey}, ${e.need}, ${e.matchKey}, ${e.about}, ${e.thing},
          ${e.card ? JSON.stringify(e.card) : null}::text::jsonb, ${e.exchange ? JSON.stringify(e.exchange) : null}::text::jsonb)
        ON CONFLICT (key) DO NOTHING
        RETURNING id`
      return rows.length === 1
    },

    async returnErrand(from, p) {
      // the row as it is, so a column added later comes along; only what belongs to the closed life is written over
      const patch = {
        id: p.id,
        key: p.key,
        returns: from,
        issue_id: p.issueId,
        attempt: p.attempt,
        raised_at: p.raisedAt,
        exchange: p.exchange,
        unwaited: p.unwaited,
        request_key: p.requestKey,
        expires_at: p.expiresAt,
        summary: p.summary,
        detail: p.detail,
        command: p.command,
        host: p.host,
        done_when: p.doneWhen,
        check_command: p.checkCommand,
        need: p.need,
        match_key: p.matchKey,
        ...(p.newCard ? { card: null, card_asked_at: null, card_tries: 0 } : {}),
        done_at: null,
        done_note: null,
        closed_kind: null,
        closed_by: null,
        answered: null,
        turned_away_at: null,
        reached_owner_at: p.raisedAt,
        screen_tries: 0,
        screen_retry_at: null,
        screen_by: 'rule',
        screen_note: 'it was handed back and returned',
        check_at: null,
        check_note: null,
        check_fails: 0,
        check_needed_at: null,
        needed_at: null,
        run_attempts: 0,
        run_status: null,
        run_exit: null,
        run_at: null,
        run_head: null,
        run_tail: null,
        pushed_at: null,
        screen_wait: null,
        approved_at: null,
        approval_relayed_by: null,
      }
      const rows: unknown[] = await tx`
        INSERT INTO factory.errands
        SELECT (jsonb_populate_record(e, ${JSON.stringify(patch)}::text::jsonb)).* FROM factory.errands e WHERE e.id = ${from}
        ON CONFLICT (key) DO NOTHING
        RETURNING id`
      return rows.length === 1
    },

    async returnOf(from) {
      const [row] = await tx`SELECT * FROM factory.errands WHERE returns = ${from} ORDER BY raised_at DESC LIMIT 1`
      return row ? errandOf(row) : null
    },

    async openByRequestKey(requestKey) {
      const [row] =
        await tx`SELECT * FROM factory.errands WHERE request_key = ${requestKey} AND done_at IS NULL LIMIT 1`
      return row ? errandOf(row) : null
    },

    async recordExchange(id, exchange, unwaited) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands SET exchange = ${JSON.stringify(exchange)}::text::jsonb,
          unwaited = COALESCE(${unwaited ?? null}::boolean, unwaited)
        WHERE id = ${id} AND done_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async attributeErrand(id, about) {
      // a path is stored as the name of the project that claims it, else by its directory
      const projects =
        about.repo === null
          ? []
          : z
              .array(z.object({ name: z.string(), repo: z.string() }))
              .parse(await tx`SELECT name, repo FROM factory.planning_projects`)
      const repo = about.repo === null ? null : (projectOf(projects, about.repo)?.name ?? repoNameOf(about.repo))
      // a name is stored where there is none, and replaces one the factory does not know: a corrected request is kept
      await tx`
        UPDATE factory.errands e SET
          ask_repo = CASE WHEN ${repo}::text IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM factory.planning_projects p WHERE p.name = e.ask_repo)
            THEN ${repo}::text ELSE e.ask_repo END,
          ask_plan = CASE WHEN ${about.plan}::text IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM factory.plans p WHERE p.id = e.ask_plan)
            THEN ${about.plan}::text ELSE e.ask_plan END
        WHERE e.id = ${id} AND e.issue_id IS NULL`
      const [row] = await tx`
        SELECT
          (e.issue_id IS NOT NULL OR e.ask_repo IS NOT NULL OR e.ask_plan IS NOT NULL
            OR EXISTS (SELECT 1 FROM factory.errand_joins j WHERE j.errand_id = e.id)) AS attributed,
          EXISTS (SELECT 1 FROM factory.planning_projects p WHERE p.name = ${repo}) AS known_repo,
          EXISTS (SELECT 1 FROM factory.plans p WHERE p.id = ${about.plan}) AS known_plan
        FROM factory.errands e WHERE e.id = ${id}`
      const found = z.object({ attributed: z.boolean(), known_repo: z.boolean(), known_plan: z.boolean() }).parse(row)
      return { repo, attributed: found.attributed, knownRepo: found.known_repo, knownPlan: found.known_plan }
    },

    async errand(id) {
      const [row] = await tx`SELECT * FROM factory.errands WHERE id = ${id}`
      return row ? errandOf(row) : null
    },

    async cardlessErrands({ limit, tries }) {
      const rows: unknown[] = await tx`
        SELECT e.*, i.repo AS issue_repo, i.title AS issue_title, i.kind AS issue_kind
        FROM factory.errands e LEFT JOIN factory.issues i ON i.id = e.issue_id
        WHERE e.done_at IS NULL AND e.turned_away_at IS NULL AND e.reached_owner_at IS NOT NULL
          AND e.card_asked_at IS NULL AND e.card_tries < ${tries}
        ORDER BY e.card_tries, e.raised_at
        LIMIT ${limit}`
      return rows.map((raw) => {
        const errand = errandOf(raw)
        const issue = CardlessRow.parse(raw)
        return {
          errand,
          issue:
            errand.issueId && issue.issue_repo !== null && issue.issue_title !== null && issue.issue_kind !== null
              ? { id: errand.issueId, repo: issue.issue_repo, title: issue.issue_title, kind: issue.issue_kind }
              : null,
        }
      })
    },

    async recordCard(id, card, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands SET card = ${JSON.stringify(card)}::text::jsonb, card_asked_at = ${at}
        WHERE id = ${id} AND done_at IS NULL
        RETURNING id`
      return rows.length === 1
    },

    async failCard(id) {
      await tx`UPDATE factory.errands SET card_tries = card_tries + 1 WHERE id = ${id}`
    },

    async errandByKey(key) {
      const [row] = await tx`SELECT * FROM factory.errands WHERE key = ${key}`
      return row ? errandOf(row) : null
    },

    async errands(filter) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.errands
        WHERE (${filter.issueId ?? null}::text IS NULL OR issue_id = ${filter.issueId ?? null})
          AND (${filter.open ?? null}::boolean IS NULL OR (done_at IS NULL) = ${filter.open ?? null})
        ORDER BY raised_at DESC, id DESC LIMIT ${filter.limit}`
      return rows.map(errandOf)
    },

    async finishErrand(id, at, note, how = { kind: 'done', by: 'owner' }) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands SET done_at = ${at}, done_note = ${note}, closed_kind = ${how.kind}, closed_by = ${how.by},
          answered = ${how.answered ?? null}
        WHERE id = ${id} AND done_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async supersedeRequests(requestKey, by, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands
        SET done_at = ${at}, done_note = ${replacedNote(by)}, closed_kind = 'superseded', closed_by = 'request'
        WHERE request_key = ${requestKey} AND done_at IS NULL AND id <> ${by} RETURNING id`
      return rows.map((raw) => IdRow.parse(raw).id as ErrandId)
    },

    async requests({ closedSince, limit }) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.errands
        WHERE issue_id IS NULL AND (done_at IS NULL OR done_at >= ${closedSince})
        ORDER BY raised_at, id LIMIT ${limit}`
      return rows.map(errandOf)
    },

    async recordCheck(id, run) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands SET check_at = ${run.at}, check_note = ${run.note}, check_fails = ${run.fails},
            check_needed_at = COALESCE(check_needed_at, ${run.needed ? run.at : null}::timestamptz)
        WHERE id = ${id} AND done_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async recordRun(id, run) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands
        SET run_attempts = run_attempts + ${run.status === 'done' ? 0 : 1}, run_status = ${run.status}, run_exit = ${run.exit}, run_at = ${run.at},
            run_head = ${run.head}, run_tail = ${run.tail}, screen_wait = NULL
        WHERE id = ${id} AND done_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async clearRun(id) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands SET run_status = NULL, run_exit = NULL, run_at = NULL, run_head = NULL, run_tail = NULL
        WHERE id = ${id} AND done_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async recordNeeded(id, run) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands SET needed_at = ${run.at}, check_note = ${run.note}
        WHERE id = ${id} AND done_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async recordPush(id, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands SET pushed_at = ${at} WHERE id = ${id} AND done_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async recordScreenWait(id, wait) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands SET screen_wait = ${wait} WHERE id = ${id} AND done_at IS NULL RETURNING id`
      return rows.length === 1
    },

    // the slate's own rule, so "building" has one meaning: active, and not in phase later
    async inBuildingPlan(issues) {
      if (issues.length === 0) return []
      const rows: unknown[] = await tx`
        SELECT issue_id AS id, plan FROM ${issuePlanRows(tx)}
        WHERE issue_id IN ${tx([...issues])} AND plan IS NOT NULL`
      if (rows.length === 0) return []
      const planning = postgresPlanningStore(tx)
      const later = await laterPlansOf({ planning, reads: readIssues(tx) })
      const out: IssueId[] = []
      for (const { id, plan } of rows.map((raw) => PlanOfRow.parse(raw))) {
        if (!later.has(plan) && planStatus(await planning.planEvents(plan)) === 'active') out.push(id as IssueId)
      }
      return out
    },

    async openErrands(limit) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.errands WHERE done_at IS NULL ORDER BY raised_at, id LIMIT ${limit}`
      return rows.map(errandOf)
    },

    async unscreenedErrands(now, limit) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.errands
        WHERE reached_owner_at IS NULL AND done_at IS NULL AND (screen_retry_at IS NULL OR screen_retry_at <= ${now})
          -- a keyed request waits a moment: a correction under the same key replaces it before it ever reached the owner
          AND (request_key IS NULL OR raised_at <= ${new Date(now.getTime() - KEYED_SETTLE_MS)})
        ORDER BY raised_at, id LIMIT ${limit}`
      return rows.map(errandOf)
    },

    async lockErrand(id) {
      const [row] = await tx`SELECT * FROM factory.errands WHERE id = ${id} FOR UPDATE`
      return row ? errandOf(row) : null
    },

    async failErrandScreen(id, failed) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands
        SET screen_tries = ${failed.tries}, screen_retry_at = ${failed.retryAt}, screen_note = ${failed.note}
        WHERE id = ${id} AND done_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async reachOwner(id, reached) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands
        SET reached_owner_at = ${reached.at}, screen_by = ${reached.by}, screen_note = ${reached.note},
            screen_tries = ${reached.tries}, screen_retry_at = NULL, need = ${reached.need}
        WHERE id = ${id} AND done_at IS NULL AND reached_owner_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async needlessErrands(limit) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.errands
        WHERE done_at IS NULL AND reached_owner_at IS NOT NULL AND need IS NULL ORDER BY raised_at, id LIMIT ${limit}`
      return rows.map(errandOf)
    },

    async setNeed(id, need) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands SET need = ${need} WHERE id = ${id} AND done_at IS NULL AND need IS NULL RETURNING id`
      return rows.length === 1
    },

    async openMatching({ command, check, doneWhen = null, matchKey, anyRepoKey, joinerRepo, thing, urls = [] }) {
      if (
        command === null &&
        check === null &&
        doneWhen === null &&
        matchKey === null &&
        anyRepoKey === null &&
        urls.length === 0
      )
        return null
      const urlArray = tx.array(urls, 'TEXT')
      const [row] = await tx`
        SELECT * FROM factory.errands
        WHERE done_at IS NULL AND turned_away_at IS NULL
          AND (issue_id IS NULL OR EXISTS (SELECT 1 FROM factory.issues i WHERE i.id = errands.issue_id AND i.state <> 'closed'))
          AND ((${command}::text IS NOT NULL AND command = ${command}) OR (${check}::text IS NOT NULL AND check_command = ${check})
            OR (${doneWhen}::text IS NOT NULL AND done_when = ${doneWhen})
            OR (${matchKey}::text IS NOT NULL AND match_key = ${matchKey})
            -- another repo's need or ask
            OR (${anyRepoKey}::text IS NOT NULL AND regexp_replace(match_key, '^(need|ask):[^:]*:', '\\1:') = ${anyRepoKey})
            -- the same URL in the detail of an Errand that runs no command: a step done by hand (stepUrlsOf)
            OR (cardinality(${urlArray}) > 0 AND command IS NULL AND EXISTS (
                SELECT 1 FROM regexp_matches(COALESCE(detail, ''), ${STEP_URL_SOURCE}::text, 'g') AS found(m)
                WHERE regexp_replace((found.m)[1], '[.,;:!?''"]+$', '') = ANY(${urlArray}))))
          AND ${oneMatter(thing, tx`(command = ${command}::text OR match_key = ${command === null ? null : cmdKeyOf(command)}::text)`)}
          AND ${readableBy(joinerRepo)}
        ORDER BY raised_at, id LIMIT 1`
      return row ? errandOf(row) : null
    },

    async similarNeeds({ joinerRepo, since }) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.errands
        WHERE turned_away_at IS NULL
          AND ((done_at IS NULL
                AND (issue_id IS NULL OR EXISTS (SELECT 1 FROM factory.issues i WHERE i.id = errands.issue_id AND i.state <> 'closed')))
            OR ((closed_kind = 'done' OR answered) AND done_at >= ${since}))
          AND ${readableBy(joinerRepo)}
        ORDER BY raised_at DESC, id DESC LIMIT 200`
      return rows.map(errandOf)
    },

    async declinedMatch(matchKey, since, thing, joinerRepo) {
      const [row] = await tx`
        SELECT id, done_at, done_note, ${readableBy(joinerRepo)} AS readable FROM factory.errands
        WHERE match_key = ${matchKey} AND closed_kind = 'turned_back' AND closed_by IN ${tx([...DECLINERS])}
          AND done_at >= ${since} AND ${oneMatter(thing)}
        ORDER BY done_at DESC LIMIT 1`
      if (!row) return null
      const read = z
        .object({ id: z.string(), done_at: z.coerce.date(), done_note: z.string().nullable(), readable: z.boolean() })
        .parse(row)
      return { id: read.id as ErrandId, at: read.done_at, note: read.done_note ?? '', readable: read.readable }
    },

    async answeredMatch({ matchKey, since, joinerRepo, thing }) {
      const [row] = await tx`
        SELECT * FROM factory.errands
        WHERE match_key = ${matchKey} AND answered AND done_at >= ${since}
          AND ${oneMatter(thing)}
          AND ${readableBy(joinerRepo)}
        ORDER BY done_at DESC LIMIT 1`
      return row ? errandOf(row) : null
    },

    async joinedErrand(key) {
      const [row] = await tx`
        SELECT e.* FROM factory.errands e JOIN factory.errand_joins j ON j.errand_id = e.id WHERE j.key = ${key}`
      return row ? errandOf(row) : null
    },

    async joinErrand(join) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.errand_joins (errand_id, issue_id, attempt, joined_at, key)
        VALUES (${join.errandId}, ${join.issueId}, ${join.attempt}, ${join.joinedAt}, ${join.key})
        ON CONFLICT DO NOTHING RETURNING errand_id`
      return rows.length === 1
    },

    async closedUnder(note) {
      const rows: unknown[] = await tx`
        SELECT id FROM factory.errands WHERE done_at IS NOT NULL AND closed_kind = 'superseded' AND done_note = ${note}`
      return rows.map((raw) => IdRow.parse(raw).id as ErrandId)
    },

    async joinsOf(id) {
      const rows: unknown[] = await tx`
        SELECT errand_id, issue_id, attempt, joined_at, key FROM factory.errand_joins WHERE errand_id = ${id}
        ORDER BY joined_at, issue_id`
      return rows.map((raw) => {
        const row = JoinRow.parse(raw)
        return {
          errandId: row.errand_id as ErrandId,
          issueId: row.issue_id as IssueId,
          attempt: row.attempt,
          joinedAt: row.joined_at,
          key: row.key as Key,
        }
      })
    },

    async startApprovedRun(id, at, staleBefore, relayedBy) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands
        SET approved_at = ${at}, approval_relayed_by = ${relayedBy ?? null}, run_status = 'running', run_at = ${at}, run_head = NULL, run_tail = NULL, run_exit = NULL
        WHERE id = ${id} AND done_at IS NULL AND (run_status IS DISTINCT FROM 'running' OR run_at < ${staleBefore})
          AND (${relayedBy !== 'away'} OR approved_at IS NULL)
        RETURNING id`
      return rows.length === 1
    },

    async turnAwayErrand(id, away) {
      const rows: unknown[] = await tx`
        UPDATE factory.errands
        SET done_at = ${away.at}, turned_away_at = ${away.at}, done_note = ${away.reason}, closed_kind = 'turned_away',
            screen_note = ${away.reason}, screen_by = ${away.by}, screen_retry_at = NULL
        WHERE id = ${id} AND done_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async insertErrandRefusal(refusal) {
      await tx`
        INSERT INTO factory.errand_refusals (at, rule, source, permission_id)
        VALUES (${refusal.at}, ${refusal.rule}, ${refusal.source}, ${refusal.word})`
    },
  }
}
