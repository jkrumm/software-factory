import type { SQL } from 'bun'
import { UPKEEP_FINDING } from '../adapters/quality/store.ts'
import { bumpOf } from '../kernel/bump-title.ts'

/**
 * A change whose only content is a dependency update: nothing new to see or use. Wherever pictures of results are chosen
 * ("Came out", "Look at", "shipped" with pictures first), it ranks after every other change.
 */

/** `Bump basalt-ui, basalt-config`: several packages at once, which `bumpOf` does not name. */
const BUMP_LIST = /^bump\s+@?[\w./-]+(?:\s*(?:,|\band\b)\s*@?[\w./-]+)+$/i

const dependencyTitle = (title: string): boolean => bumpOf(title) !== null || BUMP_LIST.test(title.trim())

/** Those of `changes` that are one: by the title, or by the finder that filed it (a library bump, a dependency refresh). */
export async function dependencyOnly(
  sql: SQL,
  changes: readonly { id: string; title: string }[],
): Promise<ReadonlySet<string>> {
  if (changes.length === 0) return new Set()
  const found = (await sql`SELECT issue_id FROM factory.loop_findings
    WHERE issue_id IN ${sql(changes.map((change) => change.id))} AND (${sql.unsafe(UPKEEP_FINDING)})`) as {
    issue_id: string
  }[]
  return new Set([
    ...found.map((row) => row.issue_id),
    ...changes.filter((change) => dependencyTitle(change.title)).map((change) => change.id),
  ])
}
