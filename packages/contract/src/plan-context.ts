import * as z from 'zod'
import { PlanRoadmapWindow } from './plan-roadmap.ts'
import { ProjectMerge } from './project-page.ts'
import { IssueRef, ROW_STATES } from './planning.ts'

/**
 * `GET /v1/planning/context?repo=`: what a planning sitting reads of the factory before its first question, in one
 * packet: the repo's merge price, its open and unfiled work with the root of each wait, the queue (Issues the host holds back, closes per day), the holds, and the record of how
 * its work went (seats and cost, handovers, red steps, fix-follow, follow-ups, Decided and Idea lines). Only what the
 * factory knows: library pins, consumers, users and telemetry stay with the sitting's own reads.
 */

/** A list in the packet shows at most this many entries; `cut` counts what was left out. */
export const PLAN_CONTEXT_LIST = 10
/** The packet shows at most this many entries over all its lists. */
export const PLAN_CONTEXT_ROWS = 60
/** The whole packet as JSON is at most this many bytes. */
export const PLAN_CONTEXT_BYTES = 24_000
/** The standard days of CI runs and merges the merge price reads when the recent days hold too few merges, and of the record. */
export const PLAN_CONTEXT_DAYS = 14
/** The days the merge price reads first, and the merges they must hold for it to read them; fewer, and it reads `PLAN_CONTEXT_DAYS`. */
export const PLAN_CONTEXT_RECENT_DAYS = 3
export const PLAN_CONTEXT_RECENT_MERGES = 10
/** The days of Decided and Idea lines the record reads. */
export const PLAN_CONTEXT_DECIDED_DAYS = 30
/** The days the queue's closes count: one figure per day, oldest first. */
export const PLAN_CONTEXT_CLOSE_DAYS = 7
/** The record shows at most this many handovers and follow-ups, this many red steps, and this many lines of each kind. */
export const PLAN_CONTEXT_HANDOVERS = 10
export const PLAN_CONTEXT_FOLLOW_UPS = 10
export const PLAN_CONTEXT_RED_STEPS = 5
export const PLAN_CONTEXT_LINES = 20
/** A handover's reason and a Decided or Idea line are at most this long; shorter when the packet has to shrink. */
export const PLAN_CONTEXT_TEXT = 300
/** The seats an Issue's first lead is counted under: `other` is any seat that is none of the three. */
export const PLAN_CONTEXT_SEATS = ['light', 'lead', 'opus', 'other'] as const

const at = z.string().describe('an ISO timestamp')

export const PlanContextQuery = z.object({ repo: z.string().min(1) })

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
    short: z.string(),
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
    /** the project whose plan holds the row: the asked repo's own, or another project's whose `repo:` is it */
    plan: z.string(),
    key: z.string(),
    title: z.string().nullable(),
    short: z.string().nullable(),
    state: z.enum(ROW_STATES),
    reason: z.string().nullable(),
    after: z.array(z.string()),
    what: z.string().nullable(),
    roots: z.array(PlanContextRoot),
  })
  .meta({ id: 'PlanContextRow' })
export type PlanContextRow = z.infer<typeof PlanContextRow>

/** Two chains of unfinished plan rows that file into one repo, name the same paths and do not wait for each other. */
export const PlanContextOverlap = z
  .strictObject({
    repo: z.string(),
    /** the rows of each chain, as `<plan>:<key>` */
    left: listOf(z.string()),
    right: listOf(z.string()),
    paths: listOf(z.string()),
  })
  .meta({ id: 'PlanContextOverlap' })
export type PlanContextOverlap = z.infer<typeof PlanContextOverlap>

export const PlanContextHold = z
  .strictObject({
    kind: z.enum(['drain', 'date', 'gate', 'chain', 'plan_paused', 'plan_later']),
    /** what is held: the project or the whole queue (a drain), the date or the blocking Issue */
    subject: z.string(),
    /** a drain's setter; null: nobody is recorded (every other kind is set by nobody) */
    setBy: z.enum(['owner', 'orchestrator', 'owner:hermes']).nullable(),
    since: at,
    reason: z.string().nullable(),
    /** what ends it: a time, an Issue closing, an answer, or the command that releases a drain */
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

/** The Issues whose first lead started in the days, by that lead's seat, with the dollars an Issue of each. */
export const PlanContextSeats = z
  .strictObject({
    days: z.number().int(),
    issues: z.number().int().min(0),
    /** the light seat's Issues over all of them; null: no Issue started */
    lightShare: z.number().nullable(),
    lightMovedUp: z.number().int().min(0),
    /** moved up over the light seat's Issues; null: none started light */
    lightMovedUpShare: z.number().nullable(),
    seats: z.array(
      z.strictObject({
        seat: z.enum(PLAN_CONTEXT_SEATS),
        issues: z.number().int().min(0),
        /** every attempt counted; null: no Issue, or the usage records cannot be read */
        costPerIssue: z.number().nullable(),
      }),
    ),
  })
  .meta({ id: 'PlanContextSeats' })
export type PlanContextSeats = z.infer<typeof PlanContextSeats>

/** A block in which a lead said the work is beyond its seat (`issue block --out-of-depth`), with its reason. */
export const PlanContextHandover = z
  .strictObject({
    issue: IssueRef,
    title: z.string(),
    short: z.string(),
    /** the role, else the tier, the blocking lead ran on; null: not recorded */
    seat: z.string().nullable(),
    at,
    reason: z.string(),
  })
  .meta({ id: 'PlanContextHandover' })
export type PlanContextHandover = z.infer<typeof PlanContextHandover>

/** One slot step's runs that did not pass cleanly: `red` exited non-zero, `flaky` passed with a failed or flaky test. */
export const PlanContextRedStep = z
  .strictObject({ step: z.string(), red: z.number().int().min(0), flaky: z.number().int().min(0) })
  .meta({ id: 'PlanContextRedStep' })
export type PlanContextRedStep = z.infer<typeof PlanContextRedStep>

/** The shipped Issues of the days that another Issue's fix followed within 72 hours (`read fix-follow`). */
export const PlanContextFixFollow = z
  .strictObject({
    days: z.number().int(),
    ships: z.number().int().min(0),
    /** the ships whose 72 hours have passed */
    due72h: z.number().int().min(0),
    followed72h: z.number().int().min(0),
    share72h: z.number().nullable(),
  })
  .meta({ id: 'PlanContextFixFollow' })
export type PlanContextFixFollow = z.infer<typeof PlanContextFixFollow>

/** One thing the owner added after a ship (`read follow-ups`). */
export const PlanContextFollowUp = z
  .strictObject({
    issue: z.string(),
    act: z.enum(['filed', 'noted', 'amended']),
    at,
    title: z.string(),
    short: z.string(),
    /** the shipped Issue it followed */
    followed: z.string(),
    hoursSinceShip: z.number(),
    planRow: z.string().nullable(),
  })
  .meta({ id: 'PlanContextFollowUp' })
export type PlanContextFollowUp = z.infer<typeof PlanContextFollowUp>

/** One Decided or Idea line a lead stated on a ship (`read decided`). */
export const PlanContextLine = z
  .strictObject({ issue: z.string(), planRow: z.string().nullable(), shippedAt: at, text: z.string() })
  .meta({ id: 'PlanContextLine' })
export type PlanContextLine = z.infer<typeof PlanContextLine>

/** The queue: the open Issues the host holds back (the reason `the host`) by repo, and the Issues closed each day of the week. */
export const PlanContextQueue = z
  .strictObject({
    waitingOnHost: z.strictObject({
      issues: z.number().int().min(0),
      /** most Issues first; `cut` counts the repos left out */
      repos: listOf(z.strictObject({ repo: z.string(), issues: z.number().int().min(0) })),
    }),
    closeDays: z.number().int(),
    /** the Issues closed on each of the `closeDays` days, oldest first; a day with none is 0 */
    closesPerDay: z.array(z.number().int().min(0)),
  })
  .meta({ id: 'PlanContextQueue' })
export type PlanContextQueue = z.infer<typeof PlanContextQueue>

/** A plan of this repo, or one that builds it, in phase later: written, not being built yet. */
export const PlanContextLater = z
  .strictObject({
    /** `<project>/<plan>` */
    plan: z.string(),
    name: z.string(),
    outcome: z.string().nullable(),
    window: PlanRoadmapWindow.nullable(),
    /** what it waits for, in words */
    when: z.string().nullable(),
    /** the plans it waits for */
    after: z.array(z.string()),
    /** what ends the phase: `after` once those plans are built, else the owner */
    releasedBy: z.enum(['after', 'owner']),
    /** its open row files */
    rows: z.number().int().min(0),
    /** the id of the initiative that names it; null when none does */
    initiative: z.string().nullable(),
  })
  .meta({ id: 'PlanContextLater' })
export type PlanContextLater = z.infer<typeof PlanContextLater>

/** An initiative that names one of the later plans: its plans first to last, as `<project>/<plan>`. */
export const PlanContextInitiative = z
  .strictObject({
    id: z.string(),
    name: z.string(),
    outcome: z.string(),
    window: PlanRoadmapWindow.nullable(),
    plans: z.array(z.string()),
  })
  .meta({ id: 'PlanContextInitiative' })
export type PlanContextInitiative = z.infer<typeof PlanContextInitiative>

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
      checks: z
        .strictObject({ fast: z.string(), full: z.string(), ci: z.boolean(), ownSlots: z.boolean().optional() })
        .nullable(),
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
        /** finished runs of the repo's CI workflow on pull requests, counted once each (the newest attempt of a run) */
        runs: z.number().int().min(0),
        /** every attempt that did not succeed */
        failedRuns: z.number().int().min(0),
        merges: z.number().int().min(0),
        /** runs over merges; null: no merge in the days */
        runsPerMerge: z.number().nullable(),
      }),
      /** the merge window over the days the merge price reads: how long the repo's merges hold it and wait for it; null: none was held */
      window: ProjectMerge.nullable(),
      /** the leads admission takes in the repo (the smaller of `leads:` and its places count); null: the repo has none (it pushes) */
      places: z.number().int().min(0).nullable(),
      /** queued and working Issues of the repo, less those that wait on a date, on the owner, or on a later or paused plan */
      ahead: z.number().int().min(0),
      /** Issues closed done per day over `PLAN_CONTEXT_RECENT_DAYS` */
      landedPerDay: z.number().min(0),
      /** `ahead` over `landedPerDay`, in days; null: no Issue landed in those days */
      daysAhead: z.number().nullable(),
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
      /** likely duplicate chains that touch this project's plan or repo, the closest match first */
      overlaps: listOf(PlanContextOverlap),
    }),
    queue: PlanContextQueue,
    holds: listOf(PlanContextHold),
    /** the repo's later plans, by their place in the initiatives, then window, then name */
    later: listOf(PlanContextLater),
    /** the initiatives that name one of them */
    initiatives: listOf(PlanContextInitiative),
    seats: PlanContextSeats,
    /** newest first */
    handovers: listOf(PlanContextHandover),
    /** the steps with the most red or flaky runs in the days, most first */
    redSteps: z.array(PlanContextRedStep),
    fixFollow: PlanContextFixFollow,
    followUps: z.strictObject({
      days: z.number().int(),
      ships: z.number().int().min(0),
      per100Ships: z.number().nullable(),
      onPlanRows: z.number().int().min(0),
      /** newest first; `total` is every follow-up of the days */
      list: listOf(PlanContextFollowUp),
    }),
    /** over `PLAN_CONTEXT_DECIDED_DAYS`, newest first */
    decided: listOf(PlanContextLine),
    ideas: listOf(PlanContextLine),
  })
  .meta({ id: 'PlanContext' })
export type PlanContext = z.infer<typeof PlanContext>
