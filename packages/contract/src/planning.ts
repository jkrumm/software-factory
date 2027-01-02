import * as z from 'zod'
import { WaitCause } from './wait-cause.ts'
import { CURE_LIMITS } from './limit-cure.ts'
import { PlanDocument } from './plan-document.ts'
import { ISSUE_ID_META, MAX_AFTER_IDS } from './issues.ts'
import { OrderedBy } from './ordered-by.ts'

/** An Issue as the API names it: `issue_<n>`, the number being "Issue 286". */
export const IssueRef = z
  .string()
  .regex(/^issue_[1-9][0-9]*$/, 'an Issue id like issue_286')
  .meta(ISSUE_ID_META)

export const IssueCureAnswer = z
  .object({
    issue: IssueRef,
    limit: z.enum(CURE_LIMITS),
    project: z.string().nullable(),
    /** false: it said so already */
    stored: z.boolean(),
  })
  .meta({ id: 'IssueCureAnswer' })

/**
 * The limits of a project's plan: a plan over any is broken. The server enforces them, the CLI states them. `maxBytes` is
 * `docs/plan.yaml`'s; `maxRowFileBytes` is one file's (a row file or `plan.md`) in a plan folder.
 */
export const PLAN_LIMITS = {
  maxBytes: 1024 * 1024,
  maxRowFileBytes: 64 * 1024,
  maxAliases: 100,
  maxAfter: MAX_AFTER_IDS,
} as const

export const ROW_STATES = ['done', 'open', 'filable', 'waiting'] as const

/** What holds an open row's Issue: its plan is later or paused and no lead has it, a lead has it, or it waits. */
export const ROW_STANDS = ['later', 'work', 'waits'] as const
export type RowStands = (typeof ROW_STANDS)[number]

/** One row of a project's `docs/plan.yaml` as the factory sees it now (derived at read, never stored). */
export const PlanRowStatus = z
  .object({
    project: z.string(),
    key: z.string(),
    state: z.enum(ROW_STATES),
    /** the row's Issue, once there is one */
    issue: IssueRef.nullable(),
    /** why a `waiting` row waits */
    reason: z.string().nullable(),
    /** the same as data; absent for any other row */
    waitCause: WaitCause.optional(),
    /** how a `done` row's Issue closed; `dropped` and `cancelled` mean the work may not have landed */
    outcome: z.string().nullable(),
    /** the project the row's Issue is filed in; null when the row names a project nobody knows */
    target: z.string().nullable(),
  })
  .meta({ id: 'PlanRowStatus' })

/** One row of a project's plan as a lead reads it: its derived state and the words that say what the row owns. */
export const PlanRowView = z
  .object({
    key: z.string(),
    /** the row's title; null for a row that adopts an Issue filed by hand */
    title: z.string().nullable(),
    /** the short name (at most 60 characters); null beside a null title */
    short: z.string().nullable(),
    kind: z.string().nullable().optional(),
    /** `open`: its Issue is not closed; `done`: its Issue closed; `filable`: due, not filed yet; `waiting`: see `reason` */
    state: z.enum(ROW_STATES),
    /** an open row only; absent for any other, and from a server before it was stored */
    stands: z.enum(ROW_STANDS).optional(),
    issue: IssueRef.nullable().optional(),
    reason: z.string().nullable().optional(),
    /** the same as data, of a `waiting` row; an `open=true` answer leaves it out */
    waitCause: WaitCause.optional(),
    /** how a `done` row's Issue closed (`done`, `healed`, `dropped`, `cancelled`, `shipped_elsewhere`); null for a row not done */
    outcome: z.string().nullable().optional(),
    /** when a `done` row's Issue closed (ISO); null for a row not done */
    closed: z.string().nullable().optional(),
    /** the project the row's Issue is filed in */
    target: z.string().nullable(),
    /** the row keys it waits for, as written in the plan */
    after: z.array(z.string()),
    /** the row's `facts.what`: the part of the repo it owns; null when the row says none */
    what: z.string().nullable(),
    /** the plan folder (`docs/plan/<plan>/`) the row is in; null for a row of `docs/plan.yaml` */
    plan: z.string().nullable(),
    /** the file that holds the row */
    path: z.string(),
    /** why the row's file was not taken over: the fields are its last good ones, and it is not filed */
    error: z.string().nullable().optional(),
  })
  .meta({ id: 'PlanRowView' })
export type PlanRowView = z.infer<typeof PlanRowView>

/** `plan show`'s query: `open=true` asks for the rows that are not `done`. */
export const PlanShowQuery = z.object({ open: z.enum(['true']).optional() })

/** A project's plan rows with their states, for a lead that must tell whether an open row owns a gap. */
export const ProjectPlanModel = z
  .object({
    project: z.string(),
    sha: z.string().nullable(),
    /** the plan now on the default branch does not parse; `rows` are the last valid plan's */
    error: z.string().nullable(),
    warnings: z.array(z.string()),
    /** done rows that left the plan file (pruned): they count as done and in the total; their Issue closed `done` */
    pruned: z.number().int().nonnegative(),
    rows: z.array(PlanRowView),
    /** the `chunks` of each plan.md that writes any, by plan folder: chunk name to row-key segments; a plan without them is absent */
    chunks: z.record(z.string(), z.record(z.string(), z.array(z.string()))),
    /**
     * what each plan released together waits for, by plan folder: `9 of 12 landed; all tests and one release after the
     * last`; absent where none is, from an older server, and for the read token
     */
    together: z.record(z.string(), z.string()).optional(),
    /** the chat that landed each plan, by plan folder; a plan no chat landed is absent, and the read token gets none */
    orderedBy: z.record(z.string(), OrderedBy).default({}),
    /** the documents of the one plan asked for (`<project>/<plan>`), newest first; empty for a whole project */
    documents: z.array(PlanDocument).default([]),
    /**
     * what an `open=true` answer left out, absent otherwise. Such an answer has `chunks`, `orderedBy` and
     * `documents` empty, and its rows drop `waitCause` and a null `kind`, `issue`, `reason`, `outcome`, `closed` or `error`
     */
    omitted: z.object({ done: z.number().int().nonnegative() }).optional(),
  })
  .meta({ id: 'ProjectPlanModel' })
export type ProjectPlanModel = z.infer<typeof ProjectPlanModel>

const FileError = z.object({ message: z.string(), sha: z.string().nullable() })

/** A project the factory has read: its `project.yaml` in force and its plan. */
export const ProjectView = z
  .object({
    /** the repo directory's name (`<name>~<hash>` for a second directory of that name) */
    name: z.string(),
    repo: z.string(),
    /** `file`: the last valid `project.yaml`; `local`: the last valid host-local project file, for a repo with no committed one; `defaults`: there is none */
    source: z.enum(['file', 'local', 'defaults']),
    /** a work repo (no `project.yaml`, or `work: true`): its plans are kept in `planStore`, never in the repo; absent from a server before it was sent */
    work: z.boolean().optional(),
    /** a work project: the bare repo on the server's host that holds its plans. Sent by `project show` only */
    planStore: z.string().optional(),
    /** the project's closed plans, as `<project>/<plan>`: they file nothing, ever. Sent by `project show` only */
    closedPlans: z.array(z.string()).optional(),
    branch: z.string().nullable(),
    syncedAt: z.string().nullable(),
    /** how many leads may work in the repo at once */
    leads: z.number().int(),
    /** the repo's lanes: how many leads of each run at once */
    lanes: z.record(z.string(), z.object({ leads: z.number().int() })),
    /** the test-slot run limit, `45m`; null: the default */
    slotRun: z.string().nullable(),
    /** the check tiers (`checks:`): `fast` is the lead's local check, `full` the complete gate, run by CI when `ci`; null: one `make check` */
    checks: z
      .object({ fast: z.string(), full: z.string(), ci: z.boolean(), ownSlots: z.boolean().optional() })
      .nullable(),
    /** `checks.ci` with no `via: pr` ship rule: CI runs after the push and gates nothing */
    ciAfterPush: z.boolean(),
    /** the automatic sources the project listens to; a work repo lists none and hears the owner only */
    signals: z.record(z.string(), z.unknown()),
    /** the content now on the default branch does not parse; the fields above are the last valid ones */
    projectError: FileError.nullable(),
    /** what reading `project.yaml` changed without refusing it: a `leads` above the bound (64) clamped to it */
    projectWarnings: z.array(z.string()),
    plan: z
      .object({ sha: z.string().nullable(), warnings: z.array(z.string()), rows: z.array(PlanRowStatus) })
      .nullable(),
    /** the plan now on the default branch does not parse; `plan` is the last valid one */
    planError: z.string().nullable(),
  })
  .meta({ id: 'ProjectView' })
export type ProjectView = z.infer<typeof ProjectView>

export const ProjectList = z.object({ projects: z.array(ProjectView) }).meta({ id: 'ProjectList' })

export const BrokenFile = z.object({
  project: z.string(),
  file: z.enum(['project.yaml', 'docs/plan.yaml']),
  message: z.string(),
  /** the Issue filed for a broken `project.yaml` */
  issue: IssueRef.nullable(),
})

/** `--fetch true` asks the remote for new commits first; absent, the default branch is read as last fetched. */
export const FetchQuery = z.object({ fetch: z.enum(['true', 'false']).optional() })

/** `landed`: the plan row the caller just landed (`<project>/<plan>/<key>`), kept with the caller's session. */
export const ProjectSyncQuery = FetchQuery.extend({
  landed: z
    .string()
    .max(300)
    .regex(/^[A-Za-z0-9._~-]+\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/, 'landed is <project>/<plan>/<key>')
    .optional(),
})

export const ProjectSyncAnswer = z
  .object({
    synced: z.number().int(),
    broken: z.array(BrokenFile),
    /** stored projects whose repo is gone from disk (or is a linked worktree); their rows are removed */
    retired: z.array(z.string()),
    /** repos that could not be read this time; their rows are left as they were */
    errors: z.array(z.string()),
  })
  .meta({ id: 'ProjectSyncAnswer' })
export type ProjectSyncAnswer = z.infer<typeof ProjectSyncAnswer>

export const PlanningPassAnswer = z
  .object({
    sync: ProjectSyncAnswer.nullable(),
    /** plan rows filed as Issues by this pass */
    filed: z.array(z.object({ project: z.string(), row: z.string(), issue: IssueRef })),
    /** chain edges whose blocker was seen closed */
    satisfied: z.number().int(),
    /** Issues whose dependency wait ended */
    woken: z.array(IssueRef),
    errors: z.array(z.string()),
  })
  .meta({ id: 'PlanningPassAnswer' })

export const SettleBody = z
  .object({
    issue: IssueRef,
    /** the Issues it must wait for; none is a known answer too */
    after: z.array(IssueRef).max(MAX_AFTER_IDS).default([]),
  })
  .meta({ id: 'SettleBody' })

export const SettleAnswer = z
  .object({
    issue: IssueRef,
    /** `settled`: queued now; `replayed`: settled before; `ignored`: it was not settling */
    result: z.enum(['settled', 'replayed', 'ignored']),
    edges: z.number().int(),
    state: z.string(),
  })
  .meta({ id: 'SettleAnswer' })

export const AfterBody = z
  .object({ issue: IssueRef, after: z.array(IssueRef).min(1).max(MAX_AFTER_IDS) })
  .meta({ id: 'AfterBody' })

export const AfterAnswer = z.object({ issue: IssueRef, edges: z.number().int() }).meta({ id: 'AfterAnswer' })

export const UnafterBody = z
  .object({ issue: IssueRef, after: z.array(IssueRef).min(1).max(MAX_AFTER_IDS) })
  .meta({ id: 'UnafterBody' })

export const UnafterAnswer = z.object({ issue: IssueRef, removed: z.number().int() }).meta({ id: 'UnafterAnswer' })

export const EDGE_KINDS = ['after', 'needs', 'follows', 'supersedes'] as const

const Targets = z.array(IssueRef).min(1).max(MAX_AFTER_IDS).optional()
const EdgeReason = z.string().trim().min(1).max(500).optional()

/**
 * `issue link`: one field per edge kind. Loose on purpose: the handler refuses a kind it does not know with a 422 that
 * names the four, which a strict object would answer as a bare contract mismatch.
 */
export const LinkBody = z
  .looseObject({
    /** it waits for these to close, in any outcome */
    after: Targets,
    /** it waits for these to ship; a close that did not ship breaks the edge */
    needs: Targets,
    /** it comes of these: holds nothing back */
    follows: Targets,
    /** it replaces these: holds nothing back */
    supersedes: Targets,
    /** a `needs` edge on this Issue, open or broken, becomes `after`, so any close releases it */
    relax: IssueRef.optional(),
    /** with `after` or `needs`: hold until this many days after the blocker closed */
    days: z.number().int().min(1).max(365).optional(),
    reason: EdgeReason,
  })
  .meta({ id: 'LinkBody' })

export const LinkAnswer = z
  .object({ issue: IssueRef, added: z.number().int(), relaxed: z.number().int() })
  .meta({ id: 'LinkAnswer' })

export const UnlinkBody = z
  .looseObject({ after: Targets, needs: Targets, follows: Targets, supersedes: Targets, reason: EdgeReason })
  .meta({ id: 'UnlinkBody' })

export const UnlinkAnswer = z.object({ issue: IssueRef, removed: z.number().int() }).meta({ id: 'UnlinkAnswer' })

export const SupersedeBody = z
  .strictObject({
    /** the Issue that keeps the work */
    by: IssueRef,
    reason: EdgeReason,
  })
  .meta({ id: 'SupersedeBody' })

export const SupersedeAnswer = z
  .object({
    issue: IssueRef,
    by: IssueRef,
    /** edges moved to `by`; one the dependent had to `by` already, and `by`'s own edge on `issue`, are only dropped */
    moved: z.number().int(),
  })
  .meta({ id: 'SupersedeAnswer' })

export const PrioBody = z
  .strictObject({
    value: z.number().int().min(-1000).max(1000),
    /** a repeated key records nothing again; generated when absent */
    key: z.string().min(1).max(200).optional(),
  })
  .meta({ id: 'PrioBody' })

export const PrioAnswer = z
  .object({ issue: IssueRef, value: z.number().int(), recorded: z.boolean() })
  .meta({ id: 'PrioAnswer' })

export const ReplanBody = z
  .strictObject({
    project: z.string().min(1),
    /** what the owner wants the plan to take account of, in words */
    ask: z.string().max(2000).optional(),
  })
  .meta({ id: 'ReplanBody' })

export const ReplanAnswer = z
  .object({ issue: IssueRef, filed: z.boolean(), existing: z.boolean() })
  .meta({ id: 'ReplanAnswer' })

const ReplanEdgeOp = z.strictObject({
  issue: IssueRef,
  after: z.array(IssueRef).min(1).max(MAX_AFTER_IDS),
})

/**
 * What a Replan's lead applies once the owner approved its Spec: edge changes and cancellations of the project's own
 * Issues. At least one op; `call` makes a repeated call one change.
 */
export const ReplanApplyBody = z
  .strictObject({
    attempt: z.number().int().min(1),
    call: z.string().trim().min(1).max(80).optional(),
    edges: z
      .strictObject({
        add: z.array(ReplanEdgeOp).max(50).default([]),
        remove: z.array(ReplanEdgeOp).max(50).default([]),
      })
      .optional(),
    cancel: z
      .array(z.strictObject({ issue: IssueRef, reason: z.string().trim().min(1).max(500) }))
      .max(50)
      .optional(),
  })
  .refine(
    (body) => (body.edges?.add.length ?? 0) + (body.edges?.remove.length ?? 0) + (body.cancel?.length ?? 0) > 0,
    'give at least one of edges.add, edges.remove or cancel',
  )
  .meta({ id: 'ReplanApplyBody' })

export const ReplanApplyAnswer = z
  .object({
    results: z.array(
      z.object({
        op: z.enum(['add', 'remove', 'cancel']),
        issue: IssueRef,
        ok: z.boolean(),
        detail: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: 'ReplanApplyAnswer' })

/** A plan as the slate names it: `<project>/<plan>`. */
const PlanRef = z
  .string()
  .trim()
  .min(3)
  .max(200)
  .regex(/^[^/\s]+\/[^/\s]+$/, 'a plan is <project>/<plan>')

/** `plan pause|resume|shelve|close`: the plan, and the owner's words for why. */
export const PlanStatusBody = z
  .strictObject({ plan: PlanRef, reason: z.string().trim().min(1).max(2_000) })
  .meta({ id: 'PlanStatusBody' })

/** `plan rank`: exactly one of `top`, `above` and `below`. */
export const PlanRankBody = z
  .strictObject({
    plan: PlanRef,
    top: z.boolean().optional(),
    above: PlanRef.optional(),
    below: PlanRef.optional(),
    reason: z.string().trim().min(1).max(2_000),
  })
  .meta({ id: 'PlanRankBody' })

export const PlanSlateAnswer = z
  .object({
    plan: z.string(),
    /** `later`: its plan.md says so (a `later` block nothing has released yet) */
    status: z.enum(['later', 'active', 'paused', 'closed']),
    /** its place among all plans, 1 first; null: unranked, later or closed */
    rank: z.number().int().positive().nullable(),
    /** false when the plan stood so already: nothing was recorded */
    changed: z.boolean(),
    /** the unstarted Issues `close` cancelled */
    cancelled: z.array(IssueRef),
  })
  .meta({ id: 'PlanSlateAnswer' })

/** One answer an owner gate offers, and what it does. */
export const GateOption = z.strictObject({ answer: z.string(), does: z.string() }).meta({ id: 'GateOption' })
export type GateOption = z.output<typeof GateOption>

/** `factory gate answer`: the owner's answer to an owner gate, and what the owner adds for the lead. */
export const GateAnswerBody = z
  .strictObject({
    answer: z.string().trim().min(1).max(500),
    note: z.string().trim().min(1).max(2_000).optional(),
  })
  .meta({ id: 'GateAnswerBody' })

export const GateAnswer = z
  .strictObject({
    /** `gate_<n>` */
    gate: z.string(),
    issue: z.string(),
    answer: z.string(),
    /** `replayed`: this caller had given this answer already */
    result: z.enum(['answered', 'replayed']),
    /** the answer this one replaced (the default taken for the owner, or the orchestrator's); null for an open gate */
    replaced: z.string().nullable(),
  })
  .meta({ id: 'GateAnswer' })
