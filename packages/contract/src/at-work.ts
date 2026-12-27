import * as z from 'zod'
import { LeadSeat } from './roles.ts'

/** Where an agent at work stands, in the words of the page (`GET /v1/at-work`). */
export const AT_WORK_STATIONS = ['building', 'checking', 'reviewing', 'landing', 'going_live', 'unknown'] as const
export type AtWorkStation = (typeof AT_WORK_STATIONS)[number]

const change = {
  issue: z.string(),
  title: z.string(),
  /** null for a work repo and for a repo of no known project */
  product: z.string().nullable(),
  /** `<project>/<plan>`; null for no plan and for a work repo */
  plan: z.string().nullable(),
  /** when the lead of the last attempt started */
  startedAt: z.string().nullable(),
}

const AtWorkAgent = z.object({
  ...change,
  station: z.enum(AT_WORK_STATIONS),
  /** since when it stands there; null where nothing says */
  since: z.string().nullable(),
  /** minutes at this station in all its visits together, counted as a usual is; a station with no usual says the time since it came */
  hereMinutes: z.number().nullable(),
  /** the median minutes finished changes spent at this station in all their visits, over seven days; null under ten of them that visited it */
  usualMinutes: z.number().nullable(),
  /** longer here than nine of ten finished changes took there in seven days, and over ten minutes; false under ten of them */
  stuck: z.boolean(),
  /** what the station rests on */
  on: z.string(),
  /** the agent's own page (`/agents/<id>`), the lead of the last attempt; null where no lead has started */
  agent: z.string().nullable(),
  seat: LeadSeat.nullable(),
})
export type AtWorkAgent = z.infer<typeof AtWorkAgent>

export const AtWork = z
  .object({
    at: z.string(),
    /** every Issue in state working, so their number is `atWork` of `GET /v1/now` */
    agents: z.array(AtWorkAgent),
    /** the changes in their Watch */
    proving: z.array(z.object({ ...change, since: z.string(), until: z.string().nullable() })),
    /** the changes that wait, with the wait's reason */
    aside: z.array(z.object({ ...change, since: z.string(), reason: z.string() })),
  })
  .meta({ id: 'AtWork' })
export type AtWork = z.infer<typeof AtWork>
