import * as z from 'zod'

/**
 * What is broken now and what was in the last day (`GET /v1/faults`): one entry per event, never one per alert or repo it
 * hits. A limit is no fault and never in this list. A work repo is counted and not named, for every caller.
 */

const at = z.iso.datetime()

/** The name a work repo's fault is told by. */
export const FAULT_WORK_NAME = 'a work product'

export const FAULT_KINDS = ['product', 'host', 'github', 'login', 'factory'] as const
export type FaultKind = (typeof FAULT_KINDS)[number]

/** Who it hits, the one who matters most first: the order of the list. */
export const FAULT_HITS = ['others', 'him', 'agents'] as const
export type FaultHits = (typeof FAULT_HITS)[number]

/** Where the Issue that is on it stands. */
export const FAULT_STATIONS = ['unstarted', 'working', 'waiting', 'watching', 'closed'] as const
export type FaultStation = (typeof FAULT_STATIONS)[number]

/** The times of one fault; null: not known. */
export const FaultSteps = z.strictObject({
  change: at.nullable(),
  down: at.nullable(),
  seen: at.nullable(),
  repair: at.nullable(),
  wayBack: at.nullable(),
  up: at.nullable(),
})
export type FaultSteps = z.infer<typeof FaultSteps>

export const Fault = z
  .strictObject({
    /** the same while it is the same event */
    id: z.string(),
    kind: z.enum(FAULT_KINDS),
    /** the short name the rail counts: a product, a host, "GitHub" */
    name: z.string(),
    /** one sentence */
    what: z.string(),
    hits: z.enum(FAULT_HITS),
    products: z.array(z.string()),
    /** the project names it hits, as `/projects/<name>` opens them */
    projects: z.array(z.string()),
    since: at,
    /** null while it lasts; an ended one stays 24 hours */
    endedAt: at.nullable(),
    /** the last ship of its repo before it began */
    change: z
      .strictObject({ at, issue: z.number().int(), title: z.string().nullable(), short: z.string().nullable() })
      .nullable(),
    /** null: nobody is on it */
    onIt: z.strictObject({ issue: z.number().int(), station: z.enum(FAULT_STATIONS) }).nullable(),
    /** when the factory looks again by itself; null: not known */
    lookAgainAt: at.nullable(),
    /** an Errand of his that helps: it is his; null: nothing for him to do */
    matter: z.strictObject({ id: z.string(), act: z.string() }).nullable(),
    steps: FaultSteps,
  })
  .meta({ id: 'Fault' })
export type Fault = z.infer<typeof Fault>

export const FaultsModel = z.strictObject({ at, faults: z.array(Fault) }).meta({ id: 'FaultsModel' })
export type FaultsModel = z.infer<typeof FaultsModel>

/** How long an ended fault stays in the list. */
export const FAULT_KEPT_MS = 24 * 3_600_000
/** How long an ended fault's card stays on the Overview. */
export const FAULT_CARD_KEPT_MS = 3_600_000
