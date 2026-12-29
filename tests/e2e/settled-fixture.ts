import type { SettledEntry, SettledModel } from '@software-factory/contract'
import type { ShotAnswer } from './shot-answers.ts'

// Two lines the page shows as settled without him: one ended earlier today, one yesterday, so the time of each reads
// against its own day. The reply is the seeded Console's, with these entries in place of its own.

const entries = (now: number): SettledEntry[] => [
  {
    id: 'errand_shot_settled_today',
    kind: 'matter',
    product: 'software-factory',
    plan: null,
    issue: 'issue_12442',
    at: new Date(now - 35 * 60_000).toISOString(),
    words: 'The Yours page reads the settled lines again',
    proof: 'The check passed on the branch.',
    by: 'check',
    since: null,
    back: { kind: 'undo_next', issues: ['issue_12442'] },
    technical: false,
  },
  {
    id: 'errand_shot_settled_yesterday',
    kind: 'matter',
    product: 'software-factory',
    plan: null,
    issue: 'issue_12430',
    at: new Date(now - 26 * 3_600_000).toISOString(),
    words: 'A stale note on the Shipped list is dropped',
    proof: null,
    by: 'the factory',
    since: null,
    back: null,
    technical: false,
  },
]

export const shotAnswers: ShotAnswer[] = [
  {
    path: '/v1/settled',
    answer: async (asked) => {
      const reply = await asked.forward()
      if (!reply.ok) return reply
      const body = (await reply.json()) as SettledModel
      return Response.json({ ...body, entries: entries(Date.now()), omitted: 0 })
    },
  },
]
