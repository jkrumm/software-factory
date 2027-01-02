import type { SQL } from 'bun'
import * as z from 'zod'
import { boundedRead } from './bounded.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'

/** The flaky tests of CI, for the Throughput Manager's wake and packet. Read-only SQL. */

const TIMEOUT_MS = 5_000
const WEEK_MS = 7 * 24 * 3_600_000

const FlakyRow = z.object({ repo: z.string(), file: z.string(), name: z.string(), commits: z.number().int() })

/**
 * The tests red in a CI run of a commit that the same workflow later ran green, by the commits they did so on in the 7 days
 * before `now`, most first; no work repo.
 */
export async function readFlakyTests(sql: SQL, now: Date, atLeast: number): Promise<z.infer<typeof FlakyRow>[]> {
  const open = await loadOpenProjects(sql)
  const since = new Date(now.getTime() - WEEK_MS)
  const found = (await boundedRead(
    sql,
    TIMEOUT_MS,
    async (tx) => tx`
    SELECT f.repo, f.file, f.name, count(DISTINCT coalesce(r.tested_sha, r.head_sha))::int AS commits
    FROM factory.ci_failed_tests f JOIN factory.ci_runs r USING (repo, run_id, run_attempt)
    WHERE r.finished_at > ${since} AND r.finished_at <= ${now} AND EXISTS (
      SELECT 1 FROM factory.ci_runs g
      WHERE g.repo = r.repo AND coalesce(g.tested_sha, g.head_sha) = coalesce(r.tested_sha, r.head_sha)
        AND coalesce(g.workflow_file, g.workflow) = coalesce(r.workflow_file, r.workflow)
        AND g.conclusion = 'success' AND g.stood_in IS NOT TRUE
        AND g.finished_at > r.finished_at AND g.finished_at <= ${now})
    GROUP BY 1, 2, 3 HAVING count(DISTINCT coalesce(r.tested_sha, r.head_sha)) >= ${atLeast}
    ORDER BY commits DESC, 1, 2, 3`,
  )) as unknown[]
  return z
    .array(FlakyRow)
    .parse(found)
    .filter((row) => !isWorkRepo(row.repo, open))
}
