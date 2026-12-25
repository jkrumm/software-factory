import type { SQL } from 'bun'
import type { LimitStore } from '../../domains/improve/limit-hour.ts'

/** The hours' verdicts and their corrections, on one transaction's connection. */
export function postgresLimitStore(tx: SQL): LimitStore {
  return {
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
