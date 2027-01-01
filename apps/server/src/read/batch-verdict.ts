import type { BatchVerdictModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'

const Row = z.object({ verdict: z.enum(['flaky', 'red']).nullable(), words: z.string() })

/** The stored verdict of a commit's full run, by the repository's name on GitHub. */
export async function readBatchVerdict(sql: SQL, slug: string, sha: string): Promise<BatchVerdictModel> {
  const [row] = await sql`
    SELECT verdict, words FROM factory.batch_verdicts WHERE slug = ${slug} AND sha = ${sha}
    ORDER BY opened_at DESC LIMIT 1`
  if (!row) return { state: 'none', words: '' }
  const { verdict, words } = Row.parse(row)
  return { state: verdict ?? 'pending', words }
}
