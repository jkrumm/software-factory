import { randomUUID } from 'node:crypto'
import { SQL } from 'bun'

/** An Issue filed an hour ago and closed done now: the rows a ship leaves, with the change they send on the stream. */
export async function ship(): Promise<void> {
  const url = process.env.E2E_DATABASE_URL
  if (!url) throw new Error('E2E_DATABASE_URL is not set: the global setup starts the database')
  const sql = new SQL(url, { max: 1 })
  const id = `issue_${70_000 + Math.floor(Math.random() * 9_000)}`
  try {
    await sql.begin(async (tx) => {
      await tx`INSERT INTO factory.issues (id, repo, state, outcome, version, closed_at) VALUES (${id}, 'argo', 'closed', 'done', 2, now())`
      await tx`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome) VALUES
        (${`event_${randomUUID()}`}, ${id}, ${`filed:${id}`}, 'filed', '{"repo":"argo","title":"Shipped while the page is open","kind":"chore","origin":"you"}'::jsonb,
          'owner', now() - interval '1 hour', 'applied', 1, NULL, 'settling', NULL),
        (${`event_${randomUUID()}`}, ${id}, ${`closed:${id}`}, 'closed', '{}'::jsonb, 'factory', now(), 'applied', 2, 'working', 'closed', 'done')`
    })
  } finally {
    await sql.close()
  }
}
