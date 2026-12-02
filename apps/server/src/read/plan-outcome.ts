import { SHIPPED_ELSEWHERE } from '@software-factory/contract'

/**
 * SQL for how an Issue (alias `i` of `factory.issues`) closed, as the plan sees it: its outcome, except that one the
 * owner cancelled with `--shipped-elsewhere` reads `${SHIPPED_ELSEWHERE}`. A constant, so it is safe in `tx.unsafe`.
 */
export const PLAN_OUTCOME_SQL = `CASE WHEN i.outcome = 'cancelled' AND EXISTS (
  SELECT 1 FROM factory.issue_events e
  WHERE e.issue_id = i.id AND e.kind = 'cancelled' AND e.result = 'applied' AND e.payload->>'shippedElsewhere' = 'true'
) THEN '${SHIPPED_ELSEWHERE}' ELSE i.outcome END`
