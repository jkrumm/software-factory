import { DISPOSITIONS } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import {
  CROP_FAILED,
  CROP_SIDES,
  CROP_TRIES,
  HOLD_HOURS,
  markId,
  PROBE_PATTERN,
  REOPEN_DAYS,
  type MarkHold,
  type MarkRecord,
  type MarkSession,
} from '../../domains/marks/mark.ts'
import type { MarkStore } from '../../domains/marks/ports.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

const SessionRow = z.object({
  id: z.string(),
  repo: z.string(),
  origin: z.string(),
  pathname: z.string(),
  url: z.string(),
  created_at: z.date(),
})

const Box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })

const MarkRow = z.object({
  n: z.coerce.number().int(),
  key: z.string(),
  session_id: z.string(),
  repo: z.string(),
  url: z.string(),
  pathname: z.string(),
  comment: z.string(),
  element: z.string(),
  element_path: z.string(),
  full_path: z.string().nullable(),
  react_components: z.array(z.string()).nullable(),
  source_file: z.string().nullable(),
  source_loc: z.string().nullable(),
  bounding_box: Box.nullable(),
  viewport_width: z.number().int().nullable(),
  viewport_height: z.number().int().nullable(),
  dpr: z.number().nullable(),
  payload: z.unknown(),
  batch: z.string().nullable(),
  issue_id: z.string().nullable(),
  holder: z.string().nullable(),
  thread: z.number().int().nullable(),
  thread_message: z.coerce.number().int().nullable(),
  disposition: z.enum(DISPOSITIONS).nullable(),
  note: z.string().nullable(),
  reopens: z.coerce.number().int().nullable(),
  crop_before: z.string().nullable(),
  crop_after: z.string().nullable(),
  refiled: z.number().int(),
  lost_at: z.date().nullable(),
  created_at: z.date(),
  sent_at: z.date().nullable(),
  answered_at: z.date().nullable(),
  closed_at: z.date().nullable(),
  edited_at: z.date().nullable(),
  rev: z.coerce.number().int(),
})

const ShippedRow = z.object({ shipped: z.boolean() })
const SideRow = z.object({ side: z.enum(CROP_SIDES) })

const HoldRow = z.object({
  id: z.coerce.number().int(),
  repo: z.string(),
  terminal: z.string(),
  since: z.date(),
  expires_at: z.date(),
  released_at: z.date().nullable(),
})

function sessionOf(raw: unknown): MarkSession {
  const row = SessionRow.parse(raw)
  return {
    id: row.id,
    repo: row.repo,
    origin: row.origin,
    pathname: row.pathname,
    url: row.url,
    createdAt: row.created_at,
  }
}

function markOf(raw: unknown): MarkRecord {
  const row = MarkRow.parse(raw)
  const viewport =
    row.viewport_width !== null && row.viewport_height !== null && row.dpr !== null
      ? { width: row.viewport_width, height: row.viewport_height, dpr: row.dpr }
      : null
  return {
    n: row.n,
    key: row.key as Key,
    sessionId: row.session_id,
    repo: row.repo,
    url: row.url,
    pathname: row.pathname,
    comment: row.comment,
    element: row.element,
    elementPath: row.element_path,
    fullPath: row.full_path,
    reactComponents: row.react_components ?? [],
    sourceFile: row.source_file,
    sourceLoc: row.source_loc,
    boundingBox: row.bounding_box,
    viewport,
    payload: row.payload,
    batch: row.batch,
    issueId: row.issue_id as IssueId | null,
    holder: row.holder,
    thread: row.thread,
    threadMessage: row.thread_message,
    disposition: row.disposition,
    note: row.note,
    reopens: row.reopens,
    cropBefore: row.crop_before,
    cropAfter: row.crop_after,
    refiled: row.refiled,
    lostAt: row.lost_at,
    createdAt: row.created_at,
    sentAt: row.sent_at,
    answeredAt: row.answered_at,
    closedAt: row.closed_at,
    editedAt: row.edited_at,
    rev: row.rev,
  }
}

function holdOf(raw: unknown): MarkHold {
  const row = HoldRow.parse(raw)
  return {
    id: row.id,
    repo: row.repo,
    terminal: row.terminal,
    since: row.since,
    expiresAt: row.expires_at,
    releasedAt: row.released_at,
  }
}

const json = (value: unknown): string | null => (value === null || value === undefined ? null : JSON.stringify(value))
const first = (rows: unknown[]): MarkRecord | null => (rows[0] === undefined ? null : markOf(rows[0]))

const UnansweredRow = z.object({ n: z.coerce.number().int(), comment: z.string() })

/** The owner's sent marks on an Issue that have no disposition, oldest first: what its ship and its close wait for. */
export async function unansweredMarks(tx: SQL, issueId: IssueId): Promise<{ id: string; comment: string }[]> {
  const rows: unknown[] = await tx`
    SELECT n, comment FROM factory.marks
    WHERE issue_id = ${issueId} AND sent_at IS NOT NULL AND closed_at IS NULL AND lost_at IS NULL
      AND disposition IS NULL AND comment !~ ${PROBE_PATTERN}
    ORDER BY n`
  return rows.map((raw) => {
    const row = UnansweredRow.parse(raw)
    return { id: markId(row.n), comment: row.comment }
  })
}

/** The marks' tables on one transaction's connection; every write to a mark takes the next `factory.marks_rev`. */
export function postgresMarkStore(tx: SQL): MarkStore {
  /** the SQL condition of a derived state, the one place `stateOf` is spelled in SQL */
  const stateIs = (state: string) => {
    switch (state) {
      case 'draft':
        return tx`sent_at IS NULL`
      case 'sent':
        return tx`sent_at IS NOT NULL AND closed_at IS NULL AND disposition IS NULL`
      case 'answered':
        return tx`sent_at IS NOT NULL AND closed_at IS NULL AND disposition IS NOT NULL`
      default:
        return tx`sent_at IS NOT NULL AND closed_at IS NOT NULL`
    }
  }

  return {
    async page(id) {
      const [row] = await tx`SELECT * FROM factory.mark_sessions WHERE id = ${id}`
      return row ? sessionOf(row) : null
    },

    async session(input) {
      await tx`
        INSERT INTO factory.mark_sessions (id, repo, origin, pathname, url, created_at)
        VALUES (${input.id}, ${input.repo}, ${input.origin}, ${input.pathname}, ${input.url}, ${input.at})
        ON CONFLICT (repo, origin, pathname) DO NOTHING`
      const [row] = await tx`
        SELECT * FROM factory.mark_sessions
        WHERE repo = ${input.repo} AND origin = ${input.origin} AND pathname = ${input.pathname}`
      return sessionOf(row)
    },

    async add(m) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.marks
          (key, session_id, repo, url, pathname, comment, element, element_path, full_path, react_components, source_file,
           source_loc, bounding_box, payload, reopens, created_at)
        SELECT ${m.key}, s.id, s.repo, s.url, s.pathname, ${m.comment}, ${m.element}, ${m.elementPath}, ${m.fullPath},
               ${json(m.reactComponents)}::text::jsonb, ${m.sourceFile}, ${m.sourceLoc}, ${json(m.boundingBox)}::text::jsonb,
               ${json(m.payload ?? {})}::text::jsonb, ${m.reopens}, ${m.at}
        FROM factory.mark_sessions s WHERE s.id = ${m.sessionId}
        ON CONFLICT (key) DO NOTHING
        RETURNING *`
      if (rows[0] !== undefined) return markOf(rows[0])
      const [stored] = await tx`SELECT * FROM factory.marks WHERE key = ${m.key}`
      if (!stored) throw new Error(`no mark session ${m.sessionId}`)
      return markOf(stored)
    },

    async get(n) {
      return first(await tx`SELECT * FROM factory.marks WHERE n = ${n}`)
    },

    async ofSession(sessionId) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.marks WHERE session_id = ${sessionId} AND closed_at IS NULL ORDER BY n`
      return rows.map(markOf)
    },

    async editComment(n, comment, at, key) {
      return first(
        await tx`
          UPDATE factory.marks
          SET comment = ${comment}, key = coalesce(${key ?? null}, key), edited_at = ${at}, rev = nextval('factory.marks_rev')
          WHERE n = ${n} AND closed_at IS NULL AND comment IS DISTINCT FROM ${comment}
          RETURNING *`,
      )
    },

    async deleteDraft(n) {
      const rows: unknown[] = await tx`DELETE FROM factory.marks WHERE n = ${n} AND sent_at IS NULL RETURNING n`
      return rows.length === 1
    },

    async send(sessionId, input) {
      const rows: unknown[] = await tx`
        UPDATE factory.marks
        SET sent_at = ${input.at}, batch = ${input.batch}, viewport_width = ${input.viewport.width},
            viewport_height = ${input.viewport.height}, dpr = ${input.viewport.dpr}, rev = nextval('factory.marks_rev')
        WHERE session_id = ${sessionId} AND sent_at IS NULL
        RETURNING *`
      return rows.map(markOf).sort((a, b) => a.n - b.n)
    },

    async route(batch, to) {
      const issueId = 'issueId' in to ? to.issueId : null
      const holder = 'holder' in to ? to.holder : null
      const rows: unknown[] = await tx`
        UPDATE factory.marks SET issue_id = ${issueId}, holder = ${holder}, rev = nextval('factory.marks_rev')
        WHERE batch = ${batch} AND sent_at IS NOT NULL AND closed_at IS NULL
        RETURNING *`
      return rows.map(markOf).sort((a, b) => a.n - b.n)
    },

    async routeMarks(ns, to) {
      if (ns.length === 0) return []
      const issueId = 'issueId' in to ? to.issueId : null
      const holder = 'holder' in to ? to.holder : null
      const rows: unknown[] = await tx`
        UPDATE factory.marks SET issue_id = ${issueId}, holder = ${holder}, rev = nextval('factory.marks_rev')
        WHERE n IN ${tx([...ns])} AND ${stateIs('sent')}
        RETURNING *`
      return rows.map(markOf).sort((a, b) => a.n - b.n)
    },

    async toChat(ns, { thread, message }) {
      if (ns.length === 0) return
      await tx`
        UPDATE factory.marks SET thread = ${thread}, thread_message = ${message}, rev = nextval('factory.marks_rev')
        WHERE n IN ${tx([...ns])} AND ${stateIs('sent')} AND issue_id IS NULL AND holder IS NULL AND thread IS NULL`
    },

    async unfiledInChats(before) {
      const rows: unknown[] = await tx`
        SELECT m.* FROM factory.marks m
        JOIN factory.thread_messages t ON t.n = m.thread_message
        WHERE m.sent_at IS NOT NULL AND m.closed_at IS NULL AND m.disposition IS NULL AND m.issue_id IS NULL
          AND m.comment !~ ${PROBE_PATTERN} AND t.stored_at < ${before}
        ORDER BY m.n`
      return rows.map(markOf)
    },

    async dispose(n, answer) {
      return first(
        await tx`
          UPDATE factory.marks
          SET disposition = ${answer.disposition}, note = ${answer.note}, answered_at = ${answer.at},
              rev = nextval('factory.marks_rev')
          WHERE n = ${n} AND sent_at IS NOT NULL AND closed_at IS NULL
          RETURNING *`,
      )
    },

    async close(n, at) {
      return first(
        await tx`
          UPDATE factory.marks SET closed_at = ${at}, rev = nextval('factory.marks_rev')
          WHERE n = ${n} AND sent_at IS NOT NULL AND closed_at IS NULL
          RETURNING *`,
      )
    },

    async returnToSent(n) {
      return first(
        await tx`
          UPDATE factory.marks
          SET disposition = NULL, note = NULL, answered_at = NULL, closed_at = NULL, refiled = refiled + 1,
              rev = nextval('factory.marks_rev')
          WHERE n = ${n} AND sent_at IS NOT NULL
          RETURNING *`,
      )
    },

    async markLost(n, at) {
      return first(
        await tx`
          UPDATE factory.marks SET lost_at = ${at}, rev = nextval('factory.marks_rev')
          WHERE n = ${n} AND lost_at IS NULL
          RETURNING *`,
      )
    },

    async setCrop(n, crop) {
      return first(
        await tx`
          UPDATE factory.marks
          SET crop_before = COALESCE(${crop.before ?? null}, crop_before), crop_after = COALESCE(${crop.after ?? null}, crop_after),
              rev = nextval('factory.marks_rev')
          WHERE n = ${n}
          RETURNING *`,
      )
    },

    async cropsOwed(limit) {
      const rows: unknown[] = await tx`
        WITH marks AS (
          SELECT m.*, coalesce(i.watch >= 1, false) AS landed,
                 coalesce(i.state = 'closed' AND i.outcome = 'done' AND i.watch >= 1, false) AS shipped
          FROM factory.marks m
          LEFT JOIN factory.issues i ON i.id = m.issue_id
          WHERE m.sent_at IS NOT NULL
        )
        SELECT 'before' AS side, * FROM marks
        WHERE closed_at IS NULL AND lost_at IS NULL AND NOT landed
          AND (crop_before IS NULL OR starts_with(crop_before, ${CROP_FAILED})) AND crop_before_tries < ${CROP_TRIES}
        UNION ALL
        SELECT 'after' AS side, * FROM marks
        WHERE disposition = 'applied' AND shipped
          AND (crop_after IS NULL OR starts_with(crop_after, ${CROP_FAILED})) AND crop_after_tries < ${CROP_TRIES}
        ORDER BY n, side DESC
        LIMIT ${limit}`
      return rows.map((raw) => ({ mark: markOf(raw), side: SideRow.parse(raw).side }))
    },

    async claimCrop(n, side) {
      const rows: unknown[] =
        side === 'before'
          ? await tx`
              UPDATE factory.marks SET crop_before_tries = crop_before_tries + 1
              WHERE n = ${n} AND crop_before_tries < ${CROP_TRIES} RETURNING n`
          : await tx`
              UPDATE factory.marks SET crop_after_tries = crop_after_tries + 1
              WHERE n = ${n} AND crop_after_tries < ${CROP_TRIES} RETURNING n`
      return rows.length === 1
    },

    async list(filter) {
      const repo = filter.repo === undefined ? tx`` : tx`AND repo = ${filter.repo}`
      const issue = filter.issueId === undefined ? tx`` : tx`AND issue_id = ${filter.issueId}`
      const batch = filter.batch === undefined ? tx`` : tx`AND batch = ${filter.batch}`
      const state = filter.state === undefined ? tx`` : tx`AND ${stateIs(filter.state)}`
      const message = filter.threadMessage === undefined ? tx`` : tx`AND thread_message = ${filter.threadMessage}`
      const disposed = filter.dispositions === undefined ? tx`` : tx`AND disposition IN ${tx([...filter.dispositions])}`
      const rows: unknown[] = await tx`
        SELECT * FROM factory.marks WHERE true ${repo} ${issue} ${batch} ${state} ${disposed} ${message}
        ORDER BY n DESC LIMIT ${filter.limit}`
      return rows.map(markOf)
    },

    async ofClosedIssues(limit) {
      const rows: unknown[] = await tx`
        SELECT m.*, coalesce(i.outcome = 'done' AND i.watch >= 1, false) AS shipped
        FROM factory.marks m
        JOIN factory.issues i ON i.id = m.issue_id
        WHERE i.state = 'closed' AND m.sent_at IS NOT NULL AND m.closed_at IS NULL AND m.lost_at IS NULL
        ORDER BY m.n LIMIT ${limit}`
      return rows.map((raw) => ({ mark: markOf(raw), shipped: ShippedRow.parse(raw).shipped }))
    },

    async unrouted(before) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.marks
        WHERE ${stateIs('sent')} AND batch IS NOT NULL AND issue_id IS NULL AND holder IS NULL AND thread IS NULL
          AND comment !~ ${PROBE_PATTERN} AND sent_at < ${before}
        ORDER BY n`
      return rows.map(markOf)
    },

    async answersFor(input) {
      const since = new Date(input.now.getTime() - REOPEN_DAYS * DAY_MS)
      const rows: unknown[] = await tx`
        SELECT * FROM factory.marks
        WHERE repo = ${input.repo} AND pathname = ${input.pathname} AND closed_at >= ${since}
        ORDER BY closed_at DESC, n DESC`
      return rows.map(markOf)
    },

    async reopenCandidate(input) {
      const since = new Date(input.now.getTime() - REOPEN_DAYS * DAY_MS)
      return first(
        await tx`
          SELECT * FROM factory.marks
          WHERE repo = ${input.repo} AND pathname = ${input.pathname} AND element_path = ${input.elementPath}
            AND closed_at >= ${since}
          ORDER BY closed_at DESC, n DESC LIMIT 1`,
      )
    },

    async changesAfter(sessionId, rev) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.marks WHERE session_id = ${sessionId} AND rev > ${rev} ORDER BY rev`
      return rows.map(markOf)
    },

    async hold(input) {
      await tx`UPDATE factory.mark_holds SET released_at = ${input.at} WHERE repo = ${input.repo} AND released_at IS NULL`
      const expiresAt = new Date(input.at.getTime() + HOLD_HOURS * HOUR_MS)
      const [row] = await tx`
        INSERT INTO factory.mark_holds (repo, terminal, since, expires_at)
        VALUES (${input.repo}, ${input.terminal}, ${input.at}, ${expiresAt})
        RETURNING *`
      return holdOf(row)
    },

    async release(repo, at) {
      // an expired hold is ended too, but it was no live one
      const rows: unknown[] = await tx`
        UPDATE factory.mark_holds SET released_at = ${at} WHERE repo = ${repo} AND released_at IS NULL RETURNING *`
      return rows.some((row) => holdOf(row).expiresAt > at)
    },

    async liveHold(repo, now) {
      const [row] = await tx`
        SELECT * FROM factory.mark_holds WHERE repo = ${repo} AND released_at IS NULL AND expires_at > ${now}`
      return row ? holdOf(row) : null
    },
  }
}
