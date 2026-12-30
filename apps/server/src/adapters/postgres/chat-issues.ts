import type { SQL } from 'bun'
import * as z from 'zod'
import { FILING_ACTS } from '../../kernel/filing-acts.ts'
import type { IssueId } from '../../kernel/ids.ts'
import { issuePlanRows } from './issue-plan.ts'
import { joinedChats } from './joined-chats.ts'

const OfChat = z.object({ issue_id: z.custom<IssueId>((id) => typeof id === 'string') })

/**
 * The Issues of the plans a chat holds, and those filed by its agent or by the agent of a chat joined into it. One filed
 * again stands for itself by its replacement, which no act of the chat names.
 */
export async function chatIssues(sql: SQL, thread: number): Promise<Set<IssueId>> {
  const rows: unknown[] = await sql`
    WITH RECURSIVE ${joinedChats(sql, thread)},
    filed (issue_id) AS (
      SELECT a.target FROM factory.thread_acts a JOIN joined j ON a.thread = j.thread
      WHERE a.act IN ${sql([...FILING_ACTS])}
      UNION SELECT e.issue_id FROM factory.planning_edges e JOIN filed f ON e.after_issue = f.issue_id
      WHERE e.kind = 'supersedes'
    )
    SELECT issue_plan.issue_id FROM ${issuePlanRows(sql)}
    JOIN factory.thread_plans p ON p.project || '/' || p.plan = issue_plan.plan
    WHERE p.thread = ${thread} AND p.until IS NULL
    UNION
    SELECT issue_id FROM filed`
  return new Set(rows.map((raw) => OfChat.parse(raw).issue_id))
}
