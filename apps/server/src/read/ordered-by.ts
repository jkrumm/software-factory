/**
 * The chat that ordered something, and his message it followed: the act that filed the Issue (or the one it was filed
 * again from), else the act that landed its plan. A chat joined into another stands as that one. Read-only SQL.
 */
import { type OrderedBy, THREAD_TITLE_CUT } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { FILING_ACTS, LANDED_ACT } from '../kernel/filing-acts.ts'

const Act = z.object({ ref: z.string(), thread: z.number().int(), message: z.coerce.number().int().nullable() })
type Act = z.infer<typeof Act>
const Chat = z.object({ origin: z.number().int(), thread: z.number().int(), title: z.string() })
const Said = z.object({ n: z.coerce.number().int(), text: z.string(), stored_at: z.date() })

/** The chats and messages of these acts, by the `ref` of each. */
async function orderedOf(sql: SQL, acts: readonly Act[]): Promise<Map<string, OrderedBy>> {
  if (acts.length === 0) return new Map()
  const threads = [...new Set(acts.map((act) => act.thread))]
  const messages = [...new Set(acts.flatMap((act) => act.message ?? []))]
  const [chatRows, saidRows] = (await Promise.all([
    sql`
      WITH RECURSIVE moved (origin, thread, joined_into) AS (
        SELECT thread, thread, joined_into FROM factory.threads WHERE thread IN ${sql(threads)}
        UNION SELECT m.origin, t.thread, t.joined_into FROM moved m JOIN factory.threads t ON t.thread = m.joined_into
      )
      SELECT m.origin, m.thread, COALESCE(t.title, (
        SELECT left(btrim(regexp_replace(f.text, '\\s+', ' ', 'g')), ${THREAD_TITLE_CUT}::int)
        FROM factory.thread_messages f WHERE f.thread = t.thread ORDER BY f.n LIMIT 1
      ), '') AS title
      FROM moved m JOIN factory.threads t ON t.thread = m.thread WHERE m.joined_into IS NULL`,
    messages.length === 0
      ? Promise.resolve([])
      : sql`SELECT n, text, stored_at FROM factory.thread_messages WHERE n IN ${sql(messages)} AND author = 'owner'`,
  ])) as [unknown[], unknown[]]
  const chats = new Map(chatRows.map((raw) => Chat.parse(raw)).map((row) => [row.origin, row]))
  const said = new Map(saidRows.map((raw) => Said.parse(raw)).map((row) => [row.n, row]))
  return new Map(
    acts.flatMap((act) => {
      const chat = chats.get(act.thread)
      if (!chat) return []
      const message = act.message === null ? undefined : said.get(act.message)
      return [
        [
          act.ref,
          {
            thread: chat.thread,
            title: chat.title,
            message: message ? { n: message.n, text: message.text, at: message.stored_at.toISOString() } : null,
          },
        ] as const,
      ]
    }),
  )
}

/** The first act that landed each of these plans (`<project>/<plan>`). */
const landings = async (sql: SQL, plans: readonly string[]): Promise<Act[]> => {
  const rows: unknown[] = await sql`
    SELECT DISTINCT ON (detail->>'plan') detail->>'plan' AS ref, thread, message FROM factory.thread_acts
    WHERE act = ${LANDED_ACT} AND detail->>'plan' IN ${sql([...plans])}
    ORDER BY detail->>'plan', at, id`
  return rows.map((raw) => Act.parse(raw))
}

export async function orderedByOfPlans(sql: SQL, plans: readonly string[]): Promise<Map<string, OrderedBy>> {
  return plans.length === 0 ? new Map() : orderedOf(sql, await landings(sql, plans))
}

export async function orderedByOfIssue(
  sql: SQL,
  issue: { id: string; plan: string | null },
): Promise<OrderedBy | null> {
  const filed: unknown[] = await sql`
    WITH RECURSIVE origins (id) AS (
      SELECT ${issue.id}::text
      UNION SELECT e.after_issue FROM factory.planning_edges e JOIN origins o ON e.issue_id = o.id
      WHERE e.kind = 'supersedes'
    )
    SELECT ${issue.id}::text AS ref, thread, message FROM factory.thread_acts
    WHERE act IN ${sql([...FILING_ACTS])} AND target IN (SELECT id FROM origins)
    ORDER BY at, id LIMIT 1`
  const acts = filed.map((raw) => Act.parse(raw))
  if (acts.length > 0) return (await orderedOf(sql, acts)).get(issue.id) ?? null
  if (issue.plan === null) return null
  return (await orderedByOfPlans(sql, [issue.plan])).get(issue.plan) ?? null
}
