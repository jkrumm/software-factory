import type { SQL } from 'bun'
import * as z from 'zod'
import type { VerdictStore } from '../../domains/quality/cause.ts'

const Texts = z.array(z.string())
const VerdictRow = z.object({
  repo: z.string(),
  slug: z.string(),
  sha: z.string(),
  branch: z.string(),
  base: z.string().nullable(),
  base_green: z.boolean(),
  changes: Texts,
  targets: Texts,
  red_jobs: Texts,
  unchecked: Texts,
  asked: z.record(z.string(), z.string()),
  opened_at: z.date(),
})
const ShaRow = z.object({ sha: z.string() })
const Culprits = z.array(
  z.object({
    sha: z.string(),
    pull: z.number().nullable(),
    issue: z.number().nullable(),
    migration: z.boolean(),
    targets: Texts,
  }),
)
const UnaskedRow = z.object({ sha: z.string(), red_jobs: Texts, culprits: Culprits })
const AskedRow = z.object({ culprits: Culprits })

export function postgresVerdictStore(tx: SQL): VerdictStore {
  return {
    async open(v) {
      // `::text::jsonb`: a bare `::jsonb` over a text parameter stores a jsonb string
      await tx`
        INSERT INTO factory.batch_verdicts (repo, slug, sha, branch, base, base_green, changes, targets, red_jobs, unchecked, opened_at)
        VALUES (${v.repo}, ${v.slug}, ${v.sha}, ${v.branch}, ${v.base}, ${v.baseGreen},
          ${JSON.stringify(v.changes)}::text::jsonb, ${JSON.stringify(v.targets)}::text::jsonb,
          ${JSON.stringify(v.redJobs)}::text::jsonb, ${JSON.stringify(v.unchecked)}::text::jsonb, ${v.openedAt})
        ON CONFLICT (repo, sha) DO NOTHING`
    },

    async undecided(repo) {
      const rows: unknown[] = await tx`
        SELECT repo, slug, sha, branch, base, base_green, changes, targets, red_jobs, unchecked, asked, opened_at
        FROM factory.batch_verdicts WHERE repo = ${repo} AND verdict IS NULL ORDER BY opened_at`
      return rows
        .map((row) => VerdictRow.parse(row))
        .map(({ base_green, red_jobs, opened_at, ...row }) => ({
          ...row,
          baseGreen: base_green,
          redJobs: red_jobs,
          openedAt: opened_at,
        }))
    },

    async known(repo, sha) {
      const rows: unknown[] = await tx`SELECT sha FROM factory.batch_verdicts WHERE repo = ${repo} AND sha = ${sha}`
      return rows.length > 0
    },

    async flaky(repo) {
      const rows: unknown[] = await tx`
        SELECT sha FROM factory.batch_verdicts WHERE repo = ${repo} AND verdict = 'flaky'
        ORDER BY opened_at DESC LIMIT 50`
      return new Set(rows.map((row) => ShaRow.parse(row).sha))
    },

    async claimRun({ repo, batch, sha, at, retryBefore }) {
      const rows: unknown[] = await tx`
        UPDATE factory.batch_verdicts
        SET asked = asked || jsonb_build_object(${sha}::text, ${at}::timestamptz)
        WHERE repo = ${repo} AND sha = ${batch} AND verdict IS NULL
          AND (asked->>${sha}::text IS NULL OR (asked->>${sha}::text)::timestamptz < ${retryBefore})
        RETURNING sha`
      return rows.length > 0
    },

    async decide({ repo, sha, verdict, words, culprits, at }) {
      await tx`
        UPDATE factory.batch_verdicts
        SET verdict = ${verdict}, words = ${words}, culprits = ${JSON.stringify(culprits)}::text::jsonb, decided_at = ${at}
        WHERE repo = ${repo} AND sha = ${sha} AND verdict IS NULL`
    },

    async unasked(repo, shas) {
      if (shas.length === 0) return []
      const rows: unknown[] = await tx`
        SELECT sha, red_jobs, culprits FROM factory.batch_verdicts
        WHERE repo = ${repo} AND sha IN ${tx(shas)} AND verdict = 'red' AND asked_back_at IS NULL
        ORDER BY opened_at`
      return rows.map((row) => UnaskedRow.parse(row)).map(({ red_jobs, ...row }) => ({ ...row, redJobs: red_jobs }))
    },

    async askedBack(repo) {
      const rows: unknown[] = await tx`
        SELECT culprits FROM factory.batch_verdicts
        WHERE repo = ${repo} AND asked_back_at IS NOT NULL ORDER BY asked_back_at DESC LIMIT 50`
      return new Set(rows.flatMap((row) => AskedRow.parse(row).culprits.map((culprit) => culprit.sha)))
    },

    async markAskedBack(repo, sha, at) {
      await tx`UPDATE factory.batch_verdicts SET asked_back_at = ${at} WHERE repo = ${repo} AND sha = ${sha}`
    },
  }
}
