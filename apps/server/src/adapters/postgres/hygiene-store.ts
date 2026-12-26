import type { SQL } from 'bun'
import * as z from 'zod'
import type { HygienePassRecord, HygieneStore } from '../../domains/hygiene/ports.ts'

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

const HygieneRow = z.object({
  id: z.string(),
  repo: z.string(),
  at: z.date(),
  ref: z.string(),
  report: z.unknown(),
  judgment: z.unknown(),
  filed: z.unknown(),
  over_budget: z.unknown(),
  failed: z.unknown(),
  lifecycle: z.unknown().optional(),
  fixes: z.unknown().optional(),
})

/** The lifecycle entries as stored: ISO times back to dates; a pass recorded before the column has none. */
const lifecycleOf = (value: unknown): HygienePassRecord['lifecycle'] =>
  ((json(value) ?? []) as { key: string; issue: string; action: string; why: string; at: string }[]).map((entry) => ({
    ...entry,
    action: entry.action as HygienePassRecord['lifecycle'][number]['action'],
    at: new Date(entry.at),
  }))

/** The scripted fixes as stored: ISO times back to dates; a pass recorded before the column has none. */
const fixesOf = (value: unknown): HygienePassRecord['fixes'] =>
  ((json(value) ?? []) as (Omit<HygienePassRecord['fixes'][number], 'at'> & { at: string })[]).map((entry) => ({
    ...entry,
    at: new Date(entry.at),
  }))

const hygieneOf = (raw: unknown): HygienePassRecord => {
  const row = HygieneRow.parse(raw)
  const judgment = json(row.judgment) as Omit<HygienePassRecord['judgment'], 'judgedAt'> & { judgedAt: string | null }
  return {
    id: row.id,
    repo: row.repo,
    at: row.at,
    ref: row.ref,
    report: json(row.report) as HygienePassRecord['report'],
    judgment: { ...judgment, judgedAt: judgment.judgedAt === null ? null : new Date(judgment.judgedAt) },
    filed: json(row.filed) as HygienePassRecord['filed'],
    overBudget: json(row.over_budget) as HygienePassRecord['overBudget'],
    failed: json(row.failed) as HygienePassRecord['failed'],
    lifecycle: lifecycleOf(row.lifecycle),
    fixes: fixesOf(row.fixes),
  }
}

const KeyAtRow = z.object({ key: z.string(), at: z.date() })
const ShaRow = z.object({ sha: z.string() })

/** The hygiene loop's tables (its passes, the fix commits it stored), on the transaction's connection. */
export function postgresHygieneStore(tx: SQL): HygieneStore {
  return {
    async hygienePasses() {
      // the newest pass of each repo and scope: the weekly (full) one carries the judgment, the daily one the cheap probes
      const rows: unknown[] = await tx`
        SELECT DISTINCT ON (repo, scope) * FROM (
          SELECT *, COALESCE(report->>'scope', 'full') AS scope FROM factory.hygiene_passes
        ) p ORDER BY repo, scope, at DESC`
      return rows.map(hygieneOf)
    },

    async leftOutSince(repo, before) {
      const rows: unknown[] = await tx`
        SELECT e.entry->>'key' AS key, min(p.at) AS at
        FROM factory.hygiene_passes p
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(p.over_budget) = 'string' THEN (p.over_budget #>> '{}')::jsonb ELSE p.over_budget END
        ) AS e(entry)
        WHERE p.repo = ${repo} AND p.at <= ${before}
        GROUP BY 1`
      return new Map(
        rows.map((raw) => {
          const row = KeyAtRow.parse(raw)
          return [row.key, row.at]
        }),
      )
    },

    async recordHygienePass(pass) {
      // `::text::jsonb`: a bare `::jsonb` over a text parameter stores a jsonb string, which `report->>'scope'` reads as null
      await tx`
        INSERT INTO factory.hygiene_passes (id, repo, at, ref, report, judgment, filed, over_budget, failed, lifecycle, fixes)
        VALUES (${pass.id}, ${pass.repo}, ${pass.at}, ${pass.ref}, ${JSON.stringify(pass.report)}::text::jsonb,
          ${JSON.stringify(pass.judgment)}::text::jsonb, ${JSON.stringify(pass.filed)}::text::jsonb,
          ${JSON.stringify(pass.overBudget)}::text::jsonb, ${JSON.stringify(pass.failed)}::text::jsonb,
          ${JSON.stringify(pass.lifecycle)}::text::jsonb, ${JSON.stringify(pass.fixes)}::text::jsonb)`
    },

    async updateHygieneJudgment(id, next) {
      await tx`
        UPDATE factory.hygiene_passes
        SET judgment = ${JSON.stringify(next.judgment)}::text::jsonb, filed = ${JSON.stringify(next.filed)}::text::jsonb,
            over_budget = ${JSON.stringify(next.overBudget)}::text::jsonb, failed = ${JSON.stringify(next.failed)}::text::jsonb
        WHERE id = ${id}`
    },

    async startFix(repo, id, at) {
      await tx`
        INSERT INTO factory.hygiene_fix_starts (id, repo, started_at)
        VALUES (${id}, ${repo}, ${at})
        ON CONFLICT (id) DO NOTHING`
    },

    async endFix(id, at) {
      await tx`UPDATE factory.hygiene_fix_starts SET ended_at = ${at} WHERE id = ${id}`
    },

    async openFixStarts(repo, since) {
      // an end clears the starts before it: only the starts after the repo's newest end count
      const [row] = await tx`
        SELECT count(*)::int AS open FROM factory.hygiene_fix_starts
        WHERE repo = ${repo} AND started_at >= ${since} AND ended_at IS NULL
          AND started_at > COALESCE((SELECT max(ended_at) FROM factory.hygiene_fix_starts WHERE repo = ${repo}), '-infinity'::timestamptz)`
      return z.object({ open: z.number() }).parse(row).open
    },

    async storedFixShas(repo) {
      const rows: unknown[] = await tx`SELECT sha FROM factory.fix_commits WHERE repo = ${repo}`
      return new Set(rows.map((row) => ShaRow.parse(row).sha))
    },

    async recordFixCommits(rows) {
      for (const row of rows) {
        await tx`
          INSERT INTO factory.fix_commits (repo, sha, committed_at, subject, scope)
          VALUES (${row.repo}, ${row.sha}, ${row.committedAt}, ${row.subject}, ${row.scope})
          ON CONFLICT (repo, sha) DO NOTHING`
      }
    },

    async recordLandedRange(repo, evidenceId, range) {
      for (const sha of range.shas) {
        await tx`
          INSERT INTO factory.landed_commits (evidence_id, repo, sha, landed_at)
          VALUES (${evidenceId}, ${repo}, ${sha}, ${range.landedAt})
          ON CONFLICT (evidence_id, sha) DO NOTHING`
      }
    },

    async firstLandedAt(repo) {
      const [row] = await tx`SELECT min(landed_at) AS at FROM factory.landed_commits WHERE repo = ${repo}`
      return z.object({ at: z.date().nullable() }).parse(row).at
    },

    async scannedFixShas(repo) {
      const rows: unknown[] = await tx`SELECT sha FROM factory.fix_scans WHERE repo = ${repo}`
      return new Set(rows.map((row) => ShaRow.parse(row).sha))
    },

    async recordFixScan(scan) {
      await tx`
        INSERT INTO factory.fix_scans (repo, sha, committed_at, code_lines, scanned_at)
        VALUES (${scan.repo}, ${scan.sha}, ${scan.committedAt}, ${scan.codeLines}, ${scan.scannedAt})
        ON CONFLICT (repo, sha) DO NOTHING`
      for (const link of scan.links) {
        await tx`
          INSERT INTO factory.fix_links (repo, fix_sha, blamed_sha, lines, share)
          VALUES (${scan.repo}, ${scan.sha}, ${link.sha}, ${link.lines}, ${link.lines / scan.codeLines})
          ON CONFLICT (repo, fix_sha, blamed_sha) DO NOTHING`
      }
    },
  }
}
