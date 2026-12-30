import * as z from 'zod'
import { LeadSeat } from './roles.ts'
import { WaitCause } from './wait-cause.ts'

/** Where an agent at work stands, in the words of the page (`GET /v1/at-work`). */
export const AT_WORK_STATIONS = ['building', 'checking', 'reviewing', 'landing', 'going_live', 'unknown'] as const
export type AtWorkStation = (typeof AT_WORK_STATIONS)[number]

const change = {
  issue: z.string(),
  title: z.string(),
  short: z.string(),
  /** null for a work repo and for a repo of no known project */
  product: z.string().nullable(),
  /** `<project>/<plan>`; null for no plan and for a work repo */
  plan: z.string().nullable(),
  /** when the lead of the last attempt started */
  startedAt: z.string().nullable(),
}

/** The most characters of an agent's line. */
export const AT_WORK_SAY_MAX = 90

/** What an agent at work does now, in one line, and since when that is so; never older than its last turn. */
export const AtWorkSay = z.object({ words: z.string().max(AT_WORK_SAY_MAX), at: z.string() }).meta({ id: 'AtWorkSay' })
export type AtWorkSay = z.infer<typeof AtWorkSay>

const AtWorkAgent = z.object({
  ...change,
  station: z.enum(AT_WORK_STATIONS),
  /** since when it stands there; null where nothing says */
  since: z.string().nullable(),
  /** minutes since it last arrived at this station */
  hereMinutes: z.number().nullable(),
  /** of `hereMinutes`, the minutes it worked and the minutes it waited; null where no span says (absent from an older server) */
  workedMinutes: z.number().nullable().optional(),
  waitedMinutes: z.number().nullable().optional(),
  /** the median minutes one visit to this station took in the finished changes of seven days; null under ten visits */
  usualMinutes: z.number().nullable(),
  /**
   * `long`, and at building also silent: no turn, step or sentence of its agent for as long again. Time building alone is
   * no sign that nothing moves, as one stay holds many checks' worth of work
   */
  stuck: z.boolean(),
  /** longer here than nine of ten finished changes' longest stay there in seven days, and over ten minutes (absent from an older server) */
  long: z.boolean().optional(),
  /** the minutes nine of ten of those stays stayed under; null under ten changes (absent from an older server) */
  stayMinutes: z.number().nullable().optional(),
  /** when its agent last showed a sign of work: a turn, a step or a sentence; now while a call runs (absent from an older server) */
  heardAt: z.string().nullable().optional(),
  /**
   * the first sentence of the last thing the agent wrote itself in this turn, else what its open step is; a work repo's
   * change says its station's words only
   */
  say: AtWorkSay,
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
    aside: z.array(z.object({ ...change, since: z.string(), reason: z.string(), waitCause: WaitCause.optional() })),
  })
  .meta({ id: 'AtWork' })
export type AtWork = z.infer<typeof AtWork>

/**
 * The `data:` of an `at-work` frame of the change stream (`?at-work=1`): the whole answer in the first frame of a
 * connection, then the agents that moved since the frame before, with every agent's Issue in order; `proving` and
 * `aside` only when they moved. `failed`: the server could not read it, so the page asks by itself.
 */
export const AtWorkPush = z.union([
  z.object({ work: AtWork }),
  z.object({
    at: z.string(),
    order: z.array(z.string()),
    agents: z.array(AtWorkAgent),
    proving: AtWork.shape.proving.optional(),
    aside: AtWork.shape.aside.optional(),
  }),
  z.object({ failed: z.literal(true) }),
])
export type AtWorkPush = z.infer<typeof AtWorkPush>
