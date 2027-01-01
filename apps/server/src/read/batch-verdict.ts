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

const Ruled = Row.extend({ culprits: z.array(z.object({ sha: z.string() }).transform((change) => change.sha)) })

/** The stored verdict with the commits it names, for the Watch (`adapters/quality/batch-judge.ts`); null: none stored. */
export async function readBatchRuling(sql: SQL, slug: string, sha: string): Promise<z.infer<typeof Ruled> | null> {
  const [row] = await sql`
    SELECT verdict, words, culprits FROM factory.batch_verdicts WHERE slug = ${slug} AND sha = ${sha}
    ORDER BY opened_at DESC LIMIT 1`
  return row ? Ruled.parse(row) : null
}
