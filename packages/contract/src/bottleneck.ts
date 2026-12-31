import * as z from 'zod'
import { LimitCure, LimitOtherCure } from './now.ts'
import { LIMIT_KINDS } from './limits.ts'
import { CHANGE_WORDS } from './changes.ts'

/**
 * What Limits says of the limit (`GET /v1/bottleneck`, page `/limits`): the limit of this minute or of one past hour, who
 * uses it, the other limits' figures of the same hour, what held the factory over the last hours, what was tried against it,
 * its cure, and for the places the override and the question about lending. Facts of the record; no model writes a word.
 */

/** The hours "What held it back" shows, judged or not. */
export const BOTTLENECK_HOURS = 72
/** The changes of this many days are "Tried before". */
export const BOTTLENECK_DAYS = 30
/** A "No" to lending is not asked again for this long. */
export const LEND_ASK_QUIET_DAYS = 90

export const BottleneckQuery = z.object({
  /** an hour in UTC (`2026-12-25T13`); absent: this minute */
  at: z.string().max(40).optional(),
})

const kind = z.enum(LIMIT_KINDS)
const Figure = z.object({ words: z.string(), value: z.number(), unit: z.string().nullable() })

export const BottleneckUses = z.discriminatedUnion('form', [
  /** the mean cores (processor) or GB (memory) each kind of work held over the window */
  z.object({
    form: z.literal('classes'),
    unit: z.enum(['cores', 'GB']),
    total: z.number(),
    rows: z.array(z.object({ name: z.string(), value: z.number() })),
  }),
  z.object({
    form: z.literal('merge'),
    /** the median minutes a change held the window in the last day; null: none merged */
    checkMinutes: z.number().nullable(),
    merges: z.number().int(),
    /** the median minutes a change waited for it */
    waitMinutes: z.number().nullable(),
  }),
  z.object({
    form: z.literal('places'),
    /** the places admission takes now */
    places: z.number().int(),
    /** `leads:` of the project file, the owner's own rule */
    ruled: z.number().int(),
    /** who set the figure in force */
    by: z.enum(['your project file', 'you', 'the orchestrator', 'its merge window']),
    override: z.object({ places: z.number().int(), until: z.string() }).nullable(),
    waiting: z.number().int(),
    /** the most places `queue places` takes */
    max: z.number().int(),
  }),
  z.object({ form: z.literal('ci'), peak: z.number().int(), cap: z.number().int(), minutesAtCap: z.number() }),
  z.object({ form: z.literal('accounts') }),
  z.object({ form: z.literal('parts'), rows: z.array(Figure) }),
])
export type BottleneckUses = z.infer<typeof BottleneckUses>

export const BottleneckLend = z.object({
  project: z.string(),
  product: z.string(),
  on: z.boolean(),
  /** when the switch in force was set; null: never, so off */
  since: z.string().nullable(),
  /** who set it; null: never set */
  by: z.enum(['you', 'the orchestrator']).nullable(),
  /** true: the question stands (lending off, and no No of the owner's in the last 90 days) */
  ask: z.boolean(),
  /** what lending brought: lent stretches and their hours, over the last 30 days */
  brought: z.object({ stretches: z.number().int(), hours: z.number() }),
  /** the hour in which the most changes waited for its places, when lending is off */
  missed: z.object({ at: z.string(), waiting: z.number().int() }).nullable(),
  /** the other products whose own switch is on */
  elsewhere: z.array(
    z.object({ product: z.string(), since: z.string(), stretches: z.number().int(), hours: z.number() }),
  ),
})
export type BottleneckLend = z.infer<typeof BottleneckLend>

export const BottleneckModel = z
  .object({
    at: z.string(),
    /** the hour asked for, UTC; null: this minute */
    hour: z.string().nullable(),
    kind,
    /** the limit's name, short enough for a headline */
    words: z.string(),
    /** a project of a product the factory names, never a work repo */
    project: z.string().nullable(),
    product: z.string().nullable(),
    since: z.string().nullable(),
    /** of this minute's `idle`: the head's sentence and the line under it, as `/v1/now` says them; absent otherwise */
    idle: z.object({ title: z.string(), line: z.string().nullable() }).optional(),
    proof: z.array(Figure),
    /** both words of a corrected hour */
    corrected: z
      .object({ from: z.string(), to: z.string(), why: z.string(), by: z.string(), at: z.string() })
      .nullable(),
    /** of this minute, whatever the limit: the mean cores of the mini each kind of work held; null for a past hour and with no sample */
    mini: z.object({ total: z.number(), rows: z.array(z.object({ name: z.string(), value: z.number() })) }).nullable(),
    /** null: nothing uses it (`idle`, `quiet`, `unknown`) */
    uses: BottleneckUses.nullable(),
    /** each other limit with its figure of the same hour; empty: the hour is not judged */
    rest: z.array(z.object({ kind, words: z.string(), figure: z.string() })),
    /** the last `BOTTLENECK_HOURS` hours (`kind` null: not judged), and the judged ones by limit, the most first */
    held: z.object({
      hours: z.array(z.object({ hour: z.string(), kind: kind.nullable() })),
      totals: z.array(z.object({ kind, words: z.string(), hours: z.number().int() })),
    }),
    /** the changes made against this limit, newest first */
    tried: z.array(
      z.object({
        at: z.string(),
        what: z.string(),
        /** what was meant to move, so the two numbers have a name */
        figure: z.string(),
        before: z.string().nullable(),
        after: z.string().nullable(),
        verdict: z.enum(CHANGE_WORDS),
        issue: z.string().nullable(),
      }),
    ),
    cure: z.union([z.literal('none'), LimitCure]).nullable(),
    others: z.array(LimitOtherCure),
    /** only for the places of a project */
    lend: BottleneckLend.nullable(),
  })
  .meta({ id: 'BottleneckModel' })
export type BottleneckModel = z.infer<typeof BottleneckModel>
