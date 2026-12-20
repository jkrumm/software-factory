import type { SQL } from 'bun'

/**
 * Which loop or team member filed an Issue, the one rule, read from the `filed` event joined as `f`: a finder loop's name,
 * else the member's (one name space; the loop wins). A plan row, the owner and a lead's follow-up give null.
 */
export const filedByOf = (sql: SQL) =>
  sql`COALESCE(f.payload->>'loop', CASE WHEN f.actor LIKE 'team:%' THEN substr(f.actor, 6) END)`
