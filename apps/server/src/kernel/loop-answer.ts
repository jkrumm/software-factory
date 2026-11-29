import type { SQL } from 'bun'

/**
 * A loop call's answer as a jsonb object, over `c` (`factory.loop_calls`). Calls finished before `finishCall` stored the
 * object hold its JSON text as a jsonb string, whose `->>` reads null.
 */
export const callAnswer = (sql: SQL) =>
  sql`(CASE WHEN jsonb_typeof(c.answer) = 'string' THEN (c.answer #>> '{}')::jsonb ELSE c.answer END)`
