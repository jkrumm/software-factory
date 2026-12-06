import * as z from 'zod'
import { ProjectMerge } from './project-page.ts'
import { IssueRef, ROW_STATES } from './planning.ts'

/**
 * `GET /v1/planning/context?repo=`: what a planning sitting reads of the factory before its first question, in one
 * packet: the repo's merge price, its open and unfiled work with the root of each wait, and the holds. Only what the
 * factory knows: library pins, consumers, users and telemetry stay with the sitting's own reads.
 */

/** A list in the packet shows at most this many entries; `cut` counts what was left out. */
export const PLAN_CONTEXT_LIST = 10
/** The packet shows at most this many entries over all its lists. */
export const PLAN_CONTEXT_ROWS = 60
/** The whole packet as JSON is at most this many bytes. */
export const PLAN_CONTEXT_BYTES = 24_000
/** The days of CI runs and merges the merge price reads. */
export const PLAN_CONTEXT_DAYS = 14

const at = z.string().describe('an ISO timestamp')

export const PlanContextQuery = z.object({ repo: z.string().min(1) }).meta({ id: 'PlanContextQuery' })

/** A list cut to its cap: `total` is what there was, `cut` what was left out of `items`. */
const listOf = <T extends z.ZodType>(item: T) =>
  z.strictObject({ total: z.number().int().min(0), cut: z.number().int().min(0), items: z.array(item) })

/** What a wait comes from: a node nothing open holds back, and the word for why it is not moving. */
export const PlanContextRoot = z
  .strictObject({
    /** an Issue's id, or a plan row's `<project>:<key>` */
    id: z.string(),
    kind: z.enum(['issue', 'row']),
    /** the word its screen shows (`queued`, `stalled`, `drain`, `date`, `due`) */
    why: z.string(),
  })
  .meta({ id: 'PlanContextRoot' })
export type PlanContextRoot = z.infer<typeof PlanContextRoot>

export const PlanContextIssue = z
  .strictObject({
    issue: IssueRef,
    title: z.string(),
    state: z.string(),
    /** the word its screen shows beside the state */
    word: z.string(),
    since: at.nullable(),
    /** while it waits behind other work: the nodes at the root of that wait, at most 3 */
    roots: z.array(PlanContextRoot),
  })
  .meta({ id: 'PlanContextIssue' })
export type PlanContextIssue = z.infer<typeof PlanContextIssue>

export const PlanContextRow = z
  .strictObject({
    key: z.string(),
    title: z.string().nullable(),
    state: z.enum(ROW_STATES),
    reason: z.string().nullable(),
    after: z.array(z.string()),
    what: z.string().nullable(),
    roots: z.array(PlanContextRoot),
  })
  .meta({ id: 'PlanContextRow' })
export type PlanContextRow = z.infer<typeof PlanContextRow>

export const PlanContextHold = z
  .strictObject({
    kind: z.enum(['drain', 'date', 'chain', 'spec']),
    /** what is held: the project or the whole queue (a drain), the date, the blocking Issue, or the Spec */
    subject: z.string(),
    /** a drain's setter; null: nobody is recorded (every other kind is set by nobody) */
    setBy: z.enum(['owner', 'orchestrator']).nullable(),
    since: at,
    reason: z.string().nullable(),
    /** what ends it: a time, an Issue closing, a verdict, or the command that releases a drain */
    endsBy: z.string(),
    /** a drain's end the setter gave; null: only a word ends it */
    until: at.nullable(),
    /** the repo's open Issues it holds */
    held: listOf(IssueRef),
    /** what waits behind the held Issues (`holdsOf`): open Issues and plan rows, and the held Issues that carry the most */
    behind: z.strictObject({
      issues: z.number().int().min(0),
      rows: z.number().int().min(0),
      roots: z.array(
        z.strictObject({ id: z.string(), issues: z.number().int().min(0), rows: z.number().int().min(0) }),
      ),
    }),
  })
  .meta({ id: 'PlanContextHold' })
export type PlanContextHold = z.infer<typeof PlanContextHold>

export const PlanContext = z
  .strictObject({
    at,
    project: z.strictObject({
      name: z.string(),
      source: z.enum(['file', 'local', 'defaults']),
      work: z.boolean(),
      /** how many leads may work in the repo at once */
      leads: z.number().int(),
      /** how changes land: `push` or `pr`, one per `ship:` rule */
      ship: z.array(z.enum(['push', 'pr'])),
      checks: z.strictObject({ fast: z.string(), full: z.string(), ci: z.boolean() }).nullable(),
      ciAfterPush: z.boolean(),
      deploy: z.strictObject({
        mode: z.enum(['auto', 'make', 'agentic', 'none']),
        hold: z.string(),
        targets: z.array(z.strictObject({ name: z.string(), verify: z.string() })),
        probes: z.number().int().min(0),
      }),
      lanes: z.record(z.string(), z.number().int()),
      slotRun: z.string().nullable(),
      budgets: z.strictObject({
        fastMs: z.number().nullable(),
        peakMib: z.number().nullable(),
        failShare: z.number().nullable(),
      }),
      /** the sources the project listens to */
      signals: z.array(z.string()),
      projectError: z.string().nullable(),
      planError: z.string().nullable(),
    }),
    mergePrice: z.strictObject({
      /** `pr` when any ship rule is `via: pr`, else `push` */
      shipVia: z.enum(['push', 'pr']),
      /** the check a lead runs before each push (`make check-fast`) */
      fastCheck: z.string(),
      fastBudgetMs: z.number().nullable(),
      /** how long one slot run may hold a slot */
      slotRunMinutes: z.number(),
      lanes: z.record(z.string(), z.number().int()),
      ci: z.strictObject({
        days: z.number().int(),
        /** finished CI runs counted once each (the newest attempt of a run) */
        runs: z.number().int().min(0),
        /** every attempt that did not succeed */
        failedRuns: z.number().int().min(0),
        merges: z.number().int().min(0),
        /** runs over merges; null: no merge in the days */
        runsPerMerge: z.number().nullable(),
      }),
      /** the merge window over the same days: how long the repo's merges hold it and wait for it; null: none was held */
      window: ProjectMerge.nullable(),
    }),
    work: z.strictObject({
      issues: z.strictObject({
        open: z.number().int().min(0),
        byState: z.record(z.string(), z.number().int().min(0)),
        /** the longest wait or hold among them; null: none waits */
        oldestWait: PlanContextIssue.nullable(),
        list: listOf(PlanContextIssue),
      }),
      rows: z.strictObject({
        byState: z.record(z.string(), z.number().int().min(0)),
        filable: listOf(PlanContextRow),
        waiting: listOf(PlanContextRow),
      }),
    }),
    holds: listOf(PlanContextHold),
  })
  .meta({ id: 'PlanContext' })
export type PlanContext = z.infer<typeof PlanContext>
