import type { SettledEntry, SettledModel } from '@software-factory/contract'
import type { ShotAnswer } from './shot-answers.ts'

// The lines the page shows as settled without him: what he may see differently and what only agents notice, spread over
// the days so the chart reads. The reply is the seeded Console's, with these entries and their count in place of its own.

const decided: readonly (readonly [string, string, string, number])[] = [
  ['Should the model picker sit under the writing box now?', 'Under the box', 'Factory', 3],
  ['May the dark well be a touch darker than listed?', 'Darker well', 'basalt', 30],
  ['Raise the room first-seat limit so the new release can land?', 'Raise it', 'Planning Poker', 52],
  ['Change the home table so the phone fix can stand?', 'Keep the fix', 'basalt', 54],
  ['Keep records as a choice in mail?', 'Kept, though no view exists yet', 'Argo', 76],
  ['May room pages show the app header?', 'Show it', 'Planning Poker', 100],
  ['Bump the pinned toolchain in the same change?', 'Yes, in the same change', 'software-factory', 5],
  ['Split the long migration into two?', 'Two migrations', 'software-factory', 55],
  ['Retry the flaky upload once?', 'Once', 'Argo', 124],
]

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
    by: 'its check',
    taken: null,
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
    taken: null,
    since: null,
    back: null,
    technical: false,
  },
  ...decided.map(([question, taken, product, hours], n): SettledEntry => ({
    id: `decision_shot_${n}`,
    kind: 'decision',
    product,
    plan: null,
    issue: `issue_${12300 + n}`,
    at: new Date(now - hours * 3_600_000).toISOString(),
    words: question,
    proof: 'Both were measured.',
    by: 'the default, unanswered',
    taken: `Taken: ${taken}.`,
    since: null,
    back: { kind: 'change', id: `decision_shot_${n}`, options: ['The other way'], files: n % 2 === 0 },
    technical: n >= 6,
  })),
]

export const shotAnswers: ShotAnswer[] = [
  {
    path: '/v1/settled',
    answer: async (asked) => {
      const reply = await asked.forward()
      if (!reply.ok) return reply
      const body = (await reply.json()) as SettledModel
      const all = entries(Date.now())
      const tally: SettledModel['tally'] = all.map((entry) => ({
        at: entry.at,
        by: entry.kind === 'decision' ? 'answer' : entry.by === 'the factory' ? 'factory' : 'check',
      }))
      return Response.json({ ...body, entries: all, tally, omitted: 0 })
    },
  },
]
