import * as z from 'zod'

/**
 * What each loop and team member filed over a window of filing days, and what became of it (`readAgents` of
 * `apps/server/src/read/agents.ts`): one window for every agent. Work repos are never counted.
 */

export const AGENTS_DEFAULT_DAYS = 14

const count = z.number().int().min(0)

export const AgentRow = z.strictObject({
  agent: z.string().describe('the loop or member, as `issue list --filed-by` takes it'),
  kind: z.enum(['loop', 'member']),
  filed: count.describe('the Issues it filed in the window'),
  open: count.describe('of those, not closed done, healed, dropped or cancelled'),
  shipped: count.describe('closed done or healed'),
  dropped: count.describe('closed dropped or cancelled'),
  noise: count.describe('closed dropped or cancelled, or with its figure read again as flat or worse'),
  share: z.number().min(0).max(1).nullable().describe('noise over the closed Issues; null with none closed'),
  ownerActs: count.describe("the owner's notes, wakes, cancels, reopens, Decisions, Errands and verdicts on them"),
  dollars: z
    .number()
    .nullable()
    .describe('list dollars of the lead sessions of these Issues; null while the usage schema cannot be read'),
})
export type AgentRow = z.infer<typeof AgentRow>

export const AgentsModel = z
  .strictObject({
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    days: z.number().int().min(1),
    agents: z.array(AgentRow),
  })
  .meta({ id: 'AgentsModel' })
export type AgentsModel = z.infer<typeof AgentsModel>
