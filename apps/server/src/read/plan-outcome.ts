import { SHIPPED_ELSEWHERE } from '@software-factory/contract'

/**
 * SQL for how an Issue (alias `i` of `factory.issues`) closed, as the plan sees it: its outcome, except that one whose
 * latest applied `cancelled` event carries `shippedElsewhere` (the owner's `--shipped-elsewhere`) reads
 * `${SHIPPED_ELSEWHERE}`. The latest one, so a flag on a cancel that a reopen undid does not outlive it. A constant, so it
 * is safe in `tx.unsafe`.
 */
export const PLAN_OUTCOME_SQL = `CASE WHEN i.outcome = 'cancelled' AND COALESCE((
  SELECT e.payload->>'shippedElsewhere' = 'true' FROM factory.issue_events e
  WHERE e.issue_id = i.id AND e.kind = 'cancelled' AND e.result = 'applied'
  ORDER BY e.version DESC LIMIT 1
), false) THEN '${SHIPPED_ELSEWHERE}' ELSE i.outcome END`
