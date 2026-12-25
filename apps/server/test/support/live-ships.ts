import type { SQL } from 'bun'

let n = 0

/** An accepted ship with its commits evidence, as the ship gate stores it; its Issue is made when it is not there. */
export async function shipped(
  sql: SQL,
  issue: string,
  repo: string,
  at: Date,
  input: { sha: string; deploys?: boolean; seenAt?: Date; bump?: boolean; release?: boolean },
): Promise<void> {
  n += 1
  const title = input.release ? 'Update basalt-ui to 9.0.0' : 'Scan the inbox'
  await sql`INSERT INTO factory.issues (id, repo, state, version, title) VALUES (${issue}, ${repo}, 'working', 1, ${title})
    ON CONFLICT DO NOTHING`
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`live_ev_${n}`}, ${issue}, ${`live_key_${n}`}, 'filed', ${
      input.release ? { repo, title, filer: { source: 'agent:basalt-ui' } } : { repo, title }
    },
      'owner', ${at}, 'applied', ${n}, 'working')`
  await sql`INSERT INTO factory.quality_ships (id, issue_id, attempt, event_key, at, result, reported, live_seen_at, live_seen_by)
    VALUES (${`ship_${n}`}, ${issue}, 1, ${`ship_key_${n}`}, ${at}, 'accepted', ${[input.sha]},
      ${input.seenAt ?? null}, ${input.seenAt ? 'watch' : null})`
  await sql`INSERT INTO factory.quality_evidence (id, issue_id, attempt, source_key, kind, at, payload)
    VALUES (${`evidence_${n}`}, ${issue}, 1, ${`ship_key_${n}`}, 'commits', ${at},
      ${{ mergedSha: input.sha, landedAt: input.sha, commits: [input.sha], deploys: input.deploys ?? true, paths: [] }})`
  if (input.bump) {
    await sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at)
      VALUES (${issue}, 'basalt', ${repo}, 'bump', ${`bump_${n}`}, ${at})`
  }
}
