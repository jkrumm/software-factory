import type { SQL } from 'bun'
import type { LimitStore } from '../../domains/improve/limit-hour.ts'
import type { LimitNowStore } from '../../domains/improve/limit-now.ts'
import { StretchRow } from './limit-now-rows.ts'

/** The hours' verdicts, their corrections and the stretches of this minute's limit, on one transaction's connection. */
export function postgresLimitStore(tx: SQL): LimitStore & LimitNowStore {
  return {
    async openStretch() {
      const [raw] = (await tx`SELECT * FROM factory.limit_now WHERE ended_at IS NULL FOR UPDATE`) as unknown[]
      if (!raw) return null
      const row = StretchRow.parse(raw)
      return {
        kind: row.kind,
        project: row.project,
        since: row.since,
        places: row.figures.places,
        proof: row.figures.proof,
        candidate:
          row.candidate_kind && row.candidate_at
            ? { kind: row.candidate_kind, project: row.candidate_project, at: row.candidate_at }
            : null,
      }
    },
    async saveStretch(s, { takeover, keepFrom }) {
      const figures = JSON.stringify({
        proof: s.proof,
        places: s.places,
        second: s.second && { project: s.second.project, places: s.second.places },
      })
      if (takeover) {
        // the closed stretch ends where the new one starts, so no minute counts twice
        await tx`UPDATE factory.limit_now SET ended_at = GREATEST(since, ${s.since}) WHERE ended_at IS NULL`
        await tx`
          INSERT INTO factory.limit_now (kind, project, since, figures, second_kind, seen_at)
          VALUES (${s.kind}, ${s.project}, ${s.since}, ${figures}::text::jsonb, ${s.second?.kind ?? null}, ${s.seenAt})`
      } else
        await tx`
          UPDATE factory.limit_now SET figures = ${figures}::text::jsonb, second_kind = ${s.second?.kind ?? null},
            seen_at = ${s.seenAt}, candidate_kind = ${s.candidate?.kind ?? null},
            candidate_project = ${s.candidate?.project ?? null}, candidate_at = ${s.candidate?.at ?? null}
          WHERE ended_at IS NULL`
      await tx`DELETE FROM factory.limit_now WHERE ended_at < ${keepFrom}`
    },
    async storeVerdict(hour, v) {
      await tx`
        INSERT INTO factory.limit_hours AS l (hour, kind, figure, unit, threshold, since, share, second_kind, parts, rule_version)
        VALUES (${hour}, ${v.kind}, ${v.figure}, ${v.unit}, ${v.threshold}, ${v.since}, ${v.share}, ${v.second},
          ${JSON.stringify(v.parts)}::text::jsonb, ${v.ruleVersion})
        ON CONFLICT (hour) DO UPDATE SET kind = EXCLUDED.kind, figure = EXCLUDED.figure, unit = EXCLUDED.unit,
          threshold = EXCLUDED.threshold, since = EXCLUDED.since, share = EXCLUDED.share,
          second_kind = EXCLUDED.second_kind, parts = EXCLUDED.parts, rule_version = EXCLUDED.rule_version
        WHERE l.rule_version IS NULL`
    },
    async uncorrect(hour) {
      await tx`DELETE FROM factory.limit_hours WHERE hour = ${hour} AND rule_version IS NULL`
      await tx`
        UPDATE factory.limit_hours SET corrected_kind = NULL, corrected_why = NULL, corrected_by = NULL, corrected_at = NULL
        WHERE hour = ${hour}`
    },
    async correct(hour, { kind, why, by, at }) {
      await tx`
        INSERT INTO factory.limit_hours AS l (hour, kind, corrected_kind, corrected_why, corrected_by, corrected_at)
        VALUES (${hour}, 'unknown', ${kind}, ${why}, ${by}, ${at})
        ON CONFLICT (hour) DO UPDATE SET corrected_kind = EXCLUDED.corrected_kind, corrected_why = EXCLUDED.corrected_why,
          corrected_by = EXCLUDED.corrected_by, corrected_at = EXCLUDED.corrected_at
        -- the same words again are a repeat: who said them first and when stays
        WHERE l.corrected_kind IS DISTINCT FROM EXCLUDED.corrected_kind
          OR l.corrected_why IS DISTINCT FROM EXCLUDED.corrected_why`
    },
  }
}
