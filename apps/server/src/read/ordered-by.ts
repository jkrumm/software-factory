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
  return (await orderedByOfIssues(sql, [issue])).get(issue.id) ?? null
}

/** `orderedByOfIssue` for several Issues at once, by Issue id; an Issue nothing ordered has no entry. */
export async function orderedByOfIssues(
  sql: SQL,
  issues: readonly { id: string; plan: string | null }[],
): Promise<Map<string, OrderedBy>> {
  if (issues.length === 0) return new Map()
  const asked = sql.array(
    issues.map((issue) => issue.id),
    'TEXT',
  )
  const filed: unknown[] = await sql`
    WITH RECURSIVE origins (ref, id) AS (
      SELECT asked.ref, asked.ref FROM unnest(${asked}) AS asked(ref)
      UNION SELECT o.ref, e.after_issue FROM factory.planning_edges e JOIN origins o ON e.issue_id = o.id
      WHERE e.kind = 'supersedes'
    )
    SELECT DISTINCT ON (o.ref) o.ref, t.thread, t.message FROM origins o
    JOIN factory.thread_acts t ON t.target = o.id AND t.act IN ${sql([...FILING_ACTS])}
    ORDER BY o.ref, t.at, t.id`
  const acts = filed.map((raw) => Act.parse(raw))
  const acted = new Set(acts.map((act) => act.ref))
  const planned = issues.flatMap((issue) =>
    acted.has(issue.id) || issue.plan === null ? [] : [{ id: issue.id, plan: issue.plan }],
  )
  const landed = planned.length === 0 ? [] : await landings(sql, [...new Set(planned.map((issue) => issue.plan))])
  // an act's ref is an Issue id or a plan's `<project>/<plan>`: never the same
  const found = await orderedOf(sql, [...acts, ...landed])
  return new Map(
    issues.flatMap((issue) => {
      const by = found.get(acted.has(issue.id) ? issue.id : (issue.plan ?? ''))
      return by ? [[issue.id, by] as const] : []
    }),
  )
}
