import { RELEASE_URGENCIES } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { ReleaseStore } from '../../domains/quality/release.ts'
import type { IssueId } from '../../kernel/ids.ts'

const RECENT = 50

const ReleaseRow = z.object({
  key: z.string(),
  repo: z.string(),
  sha: z.string(),
  reason: z.enum(['timer', 'plan', 'asked', ...RELEASE_URGENCIES]),
  started_at: z.date(),
  ended_at: z.date().nullable(),
  outcome: z.enum(['live', 'refused', 'busy']).nullable(),
  went_back: z.boolean().nullable(),
  detail: z.string().nullable(),
})
const AskRow = z.object({ key: z.string(), sha: z.string().nullable() })
const HeldRow = z.object({
  id: z.string(),
  repo: z.string(),
  commit: z.string(),
  urgent: z.enum(RELEASE_URGENCIES).nullable(),
  tests: z.boolean(),
  since: z.date(),
})
const CountRow = z.object({ n: z.number().int() })
const UrgentRow = z.object({ sha: z.string().nullable() })

export function postgresReleaseStore(tx: SQL): ReleaseStore {
  return {
    async ask({ key, repo, by, at }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.release_asks (key, repo, asked_by, asked_at)
        SELECT ${key}, ${repo}, ${by}, ${at}
        WHERE NOT EXISTS (
          SELECT 1 FROM factory.release_asks WHERE repo = ${repo} AND settled_at IS NULL AND release IS NULL)
        ON CONFLICT (key) DO NOTHING
        RETURNING key`
      return rows.length > 0
    },

    async asks(repo, head) {
      await tx`
        UPDATE factory.release_asks SET sha = ${head} WHERE repo = ${repo} AND settled_at IS NULL AND sha IS NULL`
      const rows: unknown[] = await tx`
        SELECT key, sha FROM factory.release_asks WHERE repo = ${repo} AND settled_at IS NULL ORDER BY asked_at`
      return rows.map((row) => AskRow.parse(row))
    },

    async settleAsks(keys, at) {
      if (keys.length === 0) return
      await tx`
        UPDATE factory.release_asks SET settled_at = ${at} WHERE key IN ${tx([...keys])} AND settled_at IS NULL`
    },

    async next(repo) {
      const [row] = await tx`SELECT count(*)::int + 1 AS n FROM factory.releases WHERE repo = ${repo}`
      return CountRow.parse(row).n
    },

    async claim({ key, repo, sha, reason, at, asks }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.releases (key, repo, sha, reason, started_at)
        VALUES (${key}, ${repo}, ${sha}, ${reason}, ${at})
        ON CONFLICT DO NOTHING
        RETURNING key`
      if (rows.length === 0) return false
      if (asks.length > 0)
        await tx`UPDATE factory.release_asks SET release = ${key} WHERE key IN ${tx([...asks])} AND settled_at IS NULL`
      return true
    },

    async end(key, { outcome, wentBack, detail, at }) {
      await tx`
        UPDATE factory.releases SET ended_at = ${at}, outcome = ${outcome}, went_back = ${wentBack}, detail = ${detail}
        WHERE key = ${key} AND ended_at IS NULL`
      if (outcome !== 'busy')
        await tx`UPDATE factory.release_asks SET settled_at = ${at} WHERE release = ${key} AND settled_at IS NULL`
    },

    async recent(repo) {
      const rows: unknown[] = await tx`
        SELECT key, repo, sha, reason, started_at, ended_at, outcome, went_back, detail FROM factory.releases
        WHERE repo = ${repo} ORDER BY started_at DESC LIMIT ${RECENT}`
      return rows
        .map((row) => ReleaseRow.parse(row))
        .map(({ started_at, ended_at, went_back, ...row }) => ({
          ...row,
          startedAt: started_at,
          endedAt: ended_at,
          wentBack: went_back,
        }))
    },

    async held() {
      const rows: unknown[] = await tx`
        SELECT i.id, i.wait->>'repo' AS repo, i.wait->>'commit' AS commit, i.wait->>'urgent' AS urgent,
          coalesce((i.wait->>'tests')::boolean, false) AS tests, coalesce(e.at, i.updated_at) AS since
        FROM factory.issues i
        LEFT JOIN factory.issue_events e ON e.issue_id = i.id AND e.version = (i.wait->>'since')::int
        WHERE i.state = 'waiting' AND i.wait_reason = 'release' ORDER BY i.updated_at`
      return rows.map((row) => HeldRow.parse(row)).map(({ id, ...row }) => ({ issue: id as IssueId, ...row }))
    },

    async urgent(repo) {
      const rows: unknown[] = await tx`
        SELECT sha FROM factory.release_asks WHERE repo = ${repo} AND settled_at IS NULL
        UNION ALL
        SELECT wait->>'commit' AS sha FROM factory.issues
        WHERE state = 'waiting' AND wait_reason = 'release' AND wait->>'urgent' IS NOT NULL
          AND wait->>'repo' = ${repo}`
      return rows.map((row) => UrgentRow.parse(row).sha)
    },
  }
}
