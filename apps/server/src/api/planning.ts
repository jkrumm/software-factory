import {
  AfterAnswer,
  AfterBody,
  EDGE_KINDS,
  ErrorBody,
  LinkAnswer,
  LinkBody,
  SupersedeAnswer,
  SupersedeBody,
  UnlinkAnswer,
  UnlinkBody,
  FetchQuery,
  GateAnswer,
  GateAnswerBody,
  PlanContext,
  PlanContextQuery,
  PlanRankBody,
  PlanSlateAnswer,
  PlanStatusBody,
  PlanningPassAnswer,
  IssueCureAnswer,
  IssueCureBody,
  PrioAnswer,
  PrioBody,
  ProjectList,
  PlanShowQuery,
  ProjectPlanModel,
  ProjectSyncAnswer,
  ProjectSyncQuery,
  ProjectView,
  ciAfterPush,
  ReplanAnswer,
  ReplanApplyAnswer,
  ReplanApplyBody,
  ReplanBody,
  type Filer,
  type ROW_STATES,
  SettleAnswer,
  SettleBody,
  UnafterAnswer,
  type WaitCause,
  UnafterBody,
} from '@software-factory/contract'
import { readProductRows } from '../read/product-rows.ts'
import { DEFAULT_PRODUCTS_FILE } from '../read/products.ts'
import { Elysia } from 'elysia'
import { readPlanDocuments } from '../read/plan-documents.ts'
import * as z from 'zod'
import { LEGACY_PLAN_PATH } from '@software-factory/contract/plan-folder'
import { rowStandsOf, type RowState } from '../domains/planning/plan.ts'
import type { EdgeTargets, SupersedeInput } from '../app/planning-chain.ts'
import type { CureSaid } from '../app/limit-cures.ts'
import type { PlanningError } from '../app/planning-deps.ts'
import type { GateAnswered } from '../app/planning-gates.ts'
import type { SlateError, SlateVerb, Slated } from '../app/planning-slate.ts'
import type { RankTarget } from '../domains/planning/slate.ts'
import { gateNumber } from '../kernel/gate-ref.ts'
import type { ReplanApplyInput, ReplanOpResult, Replanned } from '../app/planning-replan.ts'
import type { PassResult } from '../app/planning-pass.ts'
import type { SyncResult } from '../app/planning-sync.ts'
import type { ProjectState } from '../app/planning-views.ts'
import { type IssueId, idOf, issueNumber } from '../kernel/ids.ts'
import { threadActor, type CollabActor, type OwnerActor, type ThreadActor } from '../kernel/events.ts'
import type { PortError, Result } from '../kernel/result.ts'
import { orderedByOfPlans } from '../read/ordered-by.ts'
import { callerOf, collabActorOf, ownerActorOf, threadOf } from './auth.ts'
import { threadCallOf } from './thread-gate.ts'
import { callerFilerOf } from './filer.ts'
import { errorResponses } from './errors.ts'
import { issueRef } from './issue-ref.ts'
import type { ReadModelDeps } from './read-models.ts'
import { readPlanContext } from '../read/plan-context.ts'
import { onReadConnection, stoppingSql } from '../read/bounded.ts'
import { sharedRun } from '../kernel/fresh-for.ts'
import { readLine, type Turns } from '../kernel/turns.ts'
import { namedChange } from '../read/short-name.ts'

/** The contract's row states and the domain's are one list. */
const rowStatesMatch: [(typeof ROW_STATES)[number]] extends [RowState]
  ? [RowState] extends [(typeof ROW_STATES)[number]]
    ? true
    : never
  : never = true
rowStatesMatch satisfies true

/** The use cases the routes call, bound in `main.ts`. */
export interface PlanningApi {
  /** the closed plans of one project, as `<project>/<plan>` */
  closedPlans(project: string): Promise<Result<string[], PortError>>
  /** where this host keeps a work project's plans, for the CLI that writes them */
  planStore(project: string): string
  /** `signal` aborted, no further query is sent and the call throws its reason */
  projects(signal?: AbortSignal): Promise<Result<ProjectState[], PortError>>
  /** `landed`: the plan row the caller just landed, kept with its session before the sync reads anything */
  sync(input: {
    fetch: boolean
    landed?: { plan: string; key: string; session: string } | undefined
  }): Promise<Result<SyncResult, PortError>>
  pass(input: { fetch: boolean }): Promise<Result<PassResult, PortError>>
  settle(input: {
    issue: IssueId
    after: IssueId[]
    actor: OwnerActor
  }): Promise<
    Result<{ result: 'settled' | 'replayed' | 'ignored'; edges: number; state: string }, PlanningError | PortError>
  >
  after(input: {
    issue: IssueId
    after: IssueId[]
    actor: CollabActor
  }): Promise<Result<{ edges: number }, PlanningError | PortError>>
  unafter(input: {
    issue: IssueId
    after: IssueId[]
    actor: CollabActor
  }): Promise<Result<{ removed: number }, PlanningError | PortError>>
  replan(input: {
    project: string
    ask: string | undefined
    actor: OwnerActor
    filer?: Filer | undefined
  }): Promise<Result<Replanned, PlanningError | PortError>>
  applyReplan(input: ReplanApplyInput): Promise<Result<ReplanOpResult[], PlanningError | PortError>>
  link(input: {
    issue: IssueId
    targets: EdgeTargets
    relax?: IssueId | undefined
    days?: number | undefined
    reason?: string | undefined
    actor: CollabActor
  }): Promise<Result<{ added: number; relaxed: number }, PlanningError | PortError>>
  unlink(input: {
    issue: IssueId
    targets: EdgeTargets
    reason?: string | undefined
    actor: CollabActor
  }): Promise<Result<{ removed: number }, PlanningError | PortError>>
  supersede(input: SupersedeInput): Promise<Result<{ moved: number }, PlanningError | PortError>>
  answerGate(input: {
    gate: number
    answer: string
    note?: string | undefined
    actor: OwnerActor
  }): Promise<Result<GateAnswered, PlanningError | PortError>>
  prio(input: {
    issue: IssueId
    value: number
    key: string | undefined
    actor: CollabActor
  }): Promise<Result<{ recorded: boolean }, PlanningError | PortError>>
  cures(input: { issue: IssueId; limit: string; by: string }): Promise<Result<CureSaid, PlanningError | PortError>>
  rankPlan(input: {
    plan: string
    to: RankTarget
    reason: string
    actor: OwnerActor | ThreadActor
  }): Promise<Result<Slated, SlateError | PortError>>
  setPlanStatus(input: {
    plan: string
    verb: SlateVerb
    reason: string
    actor: OwnerActor | ThreadActor
    /** the owner's message the agent of a chat follows */
    his?: { n: number; at: Date } | null | undefined
  }): Promise<Result<Slated, SlateError | PortError>>
}

const failure = (error: string, code: string, details?: Record<string, unknown>): ErrorBody =>
  ErrorBody.parse({ error, code, ...(details ? { details } : {}) })

type Failure = { status: 404 | 409 | 503; body: ErrorBody }

type TargetBody = Partial<Record<(typeof EDGE_KINDS)[number], string[] | undefined>>

/** The targets of `link` and `unlink` as Issue ids; null when one is not an Issue id. */
function targetsOf(body: TargetBody): EdgeTargets | null {
  const targets: EdgeTargets = {}
  for (const kind of EDGE_KINDS) {
    const ids = (body[kind] ?? []).map(issueOf)
    if (ids.includes(null)) return null
    if (ids.length > 0) targets[kind] = ids.filter((id): id is IssueId => id !== null)
  }
  return targets
}

/** The 422 for a body key that is no edge kind (or other field of the verb); null when every key is known. */
function unknownKind(body: object, fields: Readonly<Record<string, unknown>>): ErrorBody | null {
  const unknown = Object.keys(body).filter((name) => !Object.hasOwn(fields, name))
  if (unknown.length === 0) return null
  return failure(`unknown edge kind ${unknown.join(', ')}: an edge kind is ${EDGE_KINDS.join(', ')}`, 'unknown_kind', {
    fields: unknown,
  })
}

const nameOf = (issue: IssueId) => `Issue ${issueNumber(issue)}`

/** Every way a planning verb says no, as the status and the body a person reads. */
export function failureOf(error: PlanningError | PortError): Failure {
  switch (error.kind) {
    case 'unknown_issue':
      return { status: 404, body: failure(`no ${nameOf(error.issue)}`, 'not_found') }
    case 'issue_closed':
      return { status: 409, body: failure(`${nameOf(error.issue)} is closed: nothing can wait for it`, 'issue_closed') }
    case 'wrong_state':
      return { status: 409, body: failure(error.detail, 'wrong_state') }
    case 'cycle':
      return {
        status: 409,
        body: failure(`that closes a cycle: ${error.path.map(nameOf).join(' waits for ')}`, 'cycle', {
          path: error.path,
        }),
      }
    case 'unknown_edge':
      return {
        status: 404,
        body: failure(
          error.edge
            ? `${nameOf(error.issue)} has no open ${error.edge} edge to ${nameOf(error.after)}`
            : `${nameOf(error.issue)} does not wait for ${nameOf(error.after)} by a stored edge`,
          'not_found',
        ),
      }
    case 'unknown_gate':
      return { status: 404, body: failure(`no owner gate ${error.gate}`, 'not_found') }
    case 'unknown_project':
      return { status: 404, body: failure(`no project ${error.project}`, 'not_found') }
    case 'not_a_replan':
      return { status: 409, body: failure(`${nameOf(error.issue)} is not a Replan`, 'not_a_replan') }
    case 'not_approved':
      return {
        status: 409,
        body: failure(
          `${nameOf(error.issue)} has no approved Spec: its latest Spec revision needs a Looks good verdict`,
          'not_approved',
        ),
      }
    case 'outside_project':
      return {
        status: 409,
        body: failure(
          `${error.issues.map(nameOf).join(', ')} not open Issues of project ${error.project} (a Replan changes its own project only; a removed edge may free another project's Issue waiting after this project's); nothing was applied`,
          'outside_project',
          { issues: error.issues },
        ),
      }
    case 'version_conflict':
      return { status: 409, body: failure(`${nameOf(error.issue)} moved meanwhile; try again`, 'version_conflict') }
    case 'refused':
      return { status: 409, body: failure(error.detail, 'refused') }
    default:
      return { status: 503, body: failure(`unavailable: ${error.detail}`, 'unavailable') }
  }
}

const issueOf = (text: string): IssueId | null => idOf('issue', text)

function slateFailure(error: SlateError | PortError): Failure {
  if (error.kind === 'unknown_plan') {
    return {
      status: 404,
      body: failure(`no plan ${error.plan}: a plan is <project>/<folder under docs/plan>`, 'not_found'),
    }
  }
  if (error.kind === 'plan_closed' || error.kind === 'ranked_beside_itself' || error.kind === 'his_hold') {
    return { status: 409, body: failure(error.detail, 'refused') }
  }
  return { status: 503, body: failure(`unavailable: ${error.detail}`, 'unavailable') }
}

/** The slate verbs with a route: a plan is made later by its `plan.md` (`factory plan shelve`), never here. */
const SLATE_ROUTES = ['pause', 'resume', 'close'] as const

const SLATE_SUMMARY: Record<(typeof SLATE_ROUTES)[number], string> = {
  pause: "pause a plan, the owner's: its queued Issues are not admitted until `plan resume`; running leads go on",
  resume: 'make a paused plan active again: its queued Issues are candidates',
  close: 'close a plan for good: cancels its Issues no lead has had; started ones run on',
}

const view = ({ project, plan }: ProjectState): ProjectView =>
  ProjectView.parse({
    name: project.name,
    repo: project.repo,
    source: project.source,
    branch: project.branch,
    syncedAt: project.syncedAt?.toISOString() ?? null,
    leads: project.project.leads,
    lanes: project.project.lanes,
    work: isWorkProject({ project, plan }),
    slotRun: project.project.slots.run ?? null,
    checks: project.project.checks,
    ciAfterPush: ciAfterPush(project.project),
    signals: project.project.signals,
    projectError: project.projectError,
    projectWarnings: project.projectWarnings,
    plan:
      plan || project.plan
        ? { sha: project.planSha, warnings: plan?.warnings ?? project.planWarnings, rows: plan?.rows ?? [] }
        : null,
    planError: project.planError?.message ?? null,
  })

/** A work project: no `project.yaml` of its own, or one that says `work: true` (`read/work.ts`, the one rule). */
const isWorkProject = ({ project }: ProjectState): boolean => project.source !== 'file' || project.project.work

/** The projects the read token may and may not hear of: the stored ones with a `project.yaml` of their own, and the work ones. */
interface Scope {
  open: ReadonlySet<string>
  work: ReadonlySet<string>
}

/** The project part of a `<project>:<key>` ref; null for a key of the row's own project. */
const projectOf = (ref: string): string | null => (ref.includes(':') ? (ref.split(':')[0] ?? null) : null)

/**
 * What the read token sees of a plan row's words: an `after` key of a project that is not open reads `private:<key>`; in
 * the reason the same names (the work projects, and the prefixes of this row's own `after` keys, which a work repo with
 * no stored project can only be) read `private:`, and `unknown project <name>` loses its name. Only known names are
 * replaced, never a pattern: a timestamp's colon is no ref.
 */
function maskerFor(
  scope: Scope,
  after: readonly string[],
): { key: (ref: string) => string; reason: (text: string) => string } {
  const hidden = new Set(scope.work)
  for (const ref of after) {
    const project = projectOf(ref)
    if (project !== null && !scope.open.has(project)) hidden.add(project)
  }
  const names = [...hidden].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const refs = names.length === 0 ? null : new RegExp(`(?<![\\w.~-])(?:${names.join('|')}):`, 'g')
  return {
    key: (ref) => {
      const project = projectOf(ref)
      return project !== null && !scope.open.has(project) ? `private:${ref.slice(project.length + 1)}` : ref
    },
    reason: (text) => (refs ? text.replace(refs, 'private:') : text).replace(/^unknown project .*$/, 'unknown project'),
  }
}

/** A plan row's ref names its repo's product, as the queue and Issue reads do; the planning domain knows only projects. */
const inProduct = (cause: WaitCause, productOf: ProductOf): WaitCause => ({
  ...cause,
  on: cause.on.map((ref) => {
    if (ref.product === null) return ref
    const product = productOf(ref.product)
    return ref.kind === 'product'
      ? { ...ref, id: product, short: product, title: product, product }
      : { ...ref, product }
  }),
})

type ProductOf = (project: string) => string

const planModel = (state: ProjectState, scope: Scope | null, productOf: ProductOf): ProjectPlanModel => {
  const written = new Map((state.plan?.written ?? []).map((served) => [served.row.key, served]))
  const words = scope ? maskerFor(scope, []).reason : (text: string) => text
  return ProjectPlanModel.parse({
    project: state.project.name,
    sha: state.plan?.sha ?? null,
    error: state.plan?.error == null ? null : words(state.plan.error),
    warnings: (state.plan?.warnings ?? []).map(words),
    pruned: state.plan?.pruned ?? 0,
    chunks: state.plan?.chunks ?? {},
    ...(state.plan?.together && Object.keys(state.plan.together).length > 0 && !scope
      ? { together: state.plan.together }
      : {}),
    rows: (state.plan?.rows ?? []).map((row) => {
      const served = written.get(row.key)
      const source = served?.row
      const error = served?.error ?? null
      const what = source?.facts?.what
      const mask = scope ? maskerFor(scope, source?.after ?? []) : null
      return {
        key: row.key,
        ...(source?.title
          ? namedChange(source.name, source.title, row.target ?? state.project.name)
          : { title: null, short: null }),
        kind: source?.kind ?? null,
        state: row.state,
        ...(row.held ? { stands: rowStandsOf(row.held.issueState, row.held.plan) } : {}),
        issue: row.issue,
        outcome: row.outcome,
        closed: row.closedAt?.toISOString() ?? null,
        reason: row.reason === null || !mask ? row.reason : mask.reason(row.reason),
        // a ref is a name too: the read token gets the cause only where it names no work project
        ...(row.waitCause && (!scope || row.waitCause.on.every((ref) => scope.open.has(ref.product ?? '')))
          ? { waitCause: inProduct(row.waitCause, productOf) }
          : {}),
        // the read token never learns the name of a work project a row files into, or waits for (`mask`)
        target: scope && row.target !== null && scope.work.has(row.target) ? 'private' : row.target,
        after: mask ? (source?.after ?? []).map(mask.key) : (source?.after ?? []),
        what: typeof what === 'string' ? what : null,
        plan: served?.plan ?? null,
        path: served?.path ?? LEGACY_PLAN_PATH,
        error: error === null || !mask ? error : mask.reason(error),
      }
    }),
  })
}

const ABSENT_IF_NULL = new Set(['kind', 'issue', 'reason', 'outcome', 'closed', 'error'])

/**
 * The `open=true` answer: the rows that are not done, each without `waitCause` (its `reason` in words stays) and
 * without the fields its contract lets be absent when they are null, and nothing that is not a row. The plan of a long project is mostly closed rows.
 */
const openOnly = (model: ProjectPlanModel, rows: ProjectPlanModel['rows']): ProjectPlanModel => ({
  ...model,
  rows: rows
    .filter((row) => row.state !== 'done')
    .map(
      (row) =>
        Object.fromEntries(
          Object.entries(row).filter(
            ([key, value]) => key !== 'waitCause' && (value !== null || !ABSENT_IF_NULL.has(key)),
          ),
        ) as typeof row,
    ),
  chunks: {},
  orderedBy: {},
  documents: [],
  omitted: { done: rows.filter((row) => row.state === 'done').length },
})

/** What a shared read answers every caller that joined it. */
type Answered<T> = { status: 200; body: T } | { status: 404 | 503; body: ErrorBody }

const syncAnswer = (result: SyncResult): ProjectSyncAnswer => ProjectSyncAnswer.parse(result)

/**
 * Projects, the plans, the chain and the owner's priorities. The routes exist whether or not the use cases are bound,
 * so the OpenAPI document (and the generated CLI) is the same everywhere; unbound they answer 503.
 */
export const planningRoutes = (
  api?: PlanningApi,
  /** what `plan context` reads beyond the plans: the database, the queue reasons, the host and the test slots */
  reads?: Pick<ReadModelDeps, 'sql' | 'queueReasons' | 'machine' | 'slots' | 'now' | 'productsFile'>,
  line: Turns = readLine(),
) => {
  const unbound = failure('planning is not wired in this process', 'unavailable')
  /** What one of the shared reads below depends on: the name asked for and whether the read token asks. */
  const readKey = (name: string, request: Request, open = false) =>
    JSON.stringify({ name, redact: callerOf(request) === 'read', open })
  const askedOf = (key: string) => JSON.parse(key) as { name: string; redact: boolean; open: boolean }
  const scopeOf = (projects: readonly ProjectState[]): Scope => ({
    open: new Set(projects.filter((p) => !isWorkProject(p)).map((p) => p.project.name)),
    work: new Set(projects.filter(isWorkProject).map((p) => p.project.name)),
  })
  /** unwired: a ref keeps its project's name */
  const productNames = async (signal: AbortSignal): Promise<ProductOf> => {
    if (!reads) return (project) => project
    const rows = await readProductRows(stoppingSql(reads.sql, signal), reads.productsFile ?? DEFAULT_PRODUCTS_FILE)
    return rows.shownAs
  }
  const planRun = sharedRun(
    async (key: string, signal): Promise<Answered<ProjectPlanModel>> => {
      if (!api) return { status: 503, body: unbound }
      const projects = await onReadConnection(() => api.projects(signal), signal)
      if (!projects.ok) return { status: 503, body: failureOf(projects.error).body }
      // the read token hears no word of a work project, not even that it exists (NL18); a lead and the owner read all
      const { name: asked, redact, open } = askedOf(key)
      // `<project>/<plan>` arrives as one path segment, its slash still encoded
      const [name = '', ...rest] = asked.replace(/%2F/gi, '/').split('/')
      const found = projects.value.find((p) => p.project.name === name)
      if (!found || (redact && isWorkProject(found))) {
        return { status: 404, body: failure(`no project ${name}`, 'not_found') }
      }
      const model = planModel(found, redact ? scopeOf(projects.value) : null, await productNames(signal))
      /** the chat that landed each of these plans; his words, so the read token gets none */
      const orderedBy = async (plans: readonly string[]): Promise<ProjectPlanModel['orderedBy']> => {
        if (!reads || redact) return {}
        const found = await orderedByOfPlans(
          stoppingSql(reads.sql, signal),
          plans.map((plan) => `${name}/${plan}`),
        )
        return Object.fromEntries([...found].map(([ref, by]) => [ref.slice(name.length + 1), by]))
      }
      if (rest.length === 0 && open) return { status: 200, body: openOnly(model, model.rows) }
      if (rest.length === 0) {
        const plans = [...new Set(model.rows.flatMap((row) => row.plan ?? []))]
        return { status: 200, body: { ...model, orderedBy: await orderedBy(plans) } }
      }
      const plan = rest.join('/')
      const rows = model.rows.filter((row) => row.plan === plan)
      const waits = model.together?.[plan]
      const together = waits === undefined ? undefined : { [plan]: waits }
      if (rows.length === 0) {
        return { status: 404, body: failure(`project ${name} has no plan ${plan}`, 'not_found') }
      }
      if (open) return { status: 200, body: openOnly({ ...model, together, pruned: 0 }, rows) }
      const chunks = model.chunks[plan]
      // the pruned count is the project's, of rows that no longer say which plan they were in
      const id = `${name}/${plan}`
      const documents = reads
        ? await readPlanDocuments(stoppingSql(reads.sql, signal), {
            plans: [id],
            open: redact
              ? projects.value
                  .filter((p) => !isWorkProject(p))
                  .map((p) => ({ name: p.project.name, repo: p.project.repo }))
              : undefined,
          })
        : null
      return {
        status: 200,
        body: {
          ...model,
          together,
          rows,
          chunks: chunks ? { [plan]: chunks } : {},
          pruned: 0,
          orderedBy: await orderedBy([plan]),
          documents: documents?.get(id) ?? [],
        },
      }
    },
    { line },
  )
  const contextRun = sharedRun(
    async (key: string, signal): Promise<Answered<PlanContext>> => {
      if (!api || !reads) return { status: 503, body: unbound }
      const projects = await onReadConnection(() => api.projects(signal), signal)
      if (!projects.ok) return { status: 503, body: failureOf(projects.error).body }
      // the read token hears no word of a work project, not even that it exists (NL18); a lead and the owner read all
      const { name, redact } = askedOf(key)
      const scope = redact ? scopeOf(projects.value) : null
      const [queue, host, slots] = await Promise.all([
        reads.queueReasons?.().catch(() => null),
        reads.machine?.().catch(() => null),
        reads.slots?.().catch(() => null),
      ])
      const productOf = await productNames(signal)
      const context = await readPlanContext(stoppingSql(reads.sql, signal), {
        now: (reads.now ?? (() => new Date()))(),
        name,
        redact,
        queue,
        host,
        slots,
        plan: (project) => {
          const state = projects.value.find((p) => p.project.name === project.name)
          return state
            ? planModel(state, scope, productOf)
            : ProjectPlanModel.parse({
                project: project.name,
                sha: null,
                error: null,
                warnings: [],
                pruned: 0,
                chunks: {},
                rows: [],
              })
        },
      })
      return context
        ? { status: 200, body: PlanContext.parse(context) }
        : { status: 404, body: failure(`no project ${name}`, 'not_found') }
    },
    { line },
  )
  return new Elysia()
    .get(
      '/projects',
      async ({ status }) => {
        if (!api) return status(503, unbound)
        const projects = await api.projects()
        if (!projects.ok) return status(503, failureOf(projects.error).body)
        return status(200, ProjectList.parse({ projects: projects.value.map(view) }))
      },
      {
        response: { 200: ProjectList, ...errorResponses(503) },
        detail: { operationId: 'project.list', summary: 'the projects the factory has read, with their plans' },
      },
    )
    .get(
      '/projects/:name',
      async ({ params, status }) => {
        if (!api) return status(503, unbound)
        const projects = await api.projects()
        if (!projects.ok) return status(503, failureOf(projects.error).body)
        const found = projects.value.find((p) => p.project.name === params.name)
        if (!found) return status(404, failure(`no project ${params.name}`, 'not_found'))
        const closedPlans = await api.closedPlans(found.project.name)
        if (!closedPlans.ok) return status(503, failureOf(closedPlans.error).body)
        const planStore = isWorkProject(found) ? { planStore: api.planStore(found.project.name) } : {}
        return status(200, { ...view(found), ...planStore, closedPlans: closedPlans.value })
      },
      {
        params: z.object({ name: z.string() }),
        response: { 200: ProjectView, ...errorResponses(404, 503) },
        detail: {
          operationId: 'project.show',
          summary:
            'one project: its project.yaml in force and every plan row with its state (the plan format: docs/plan.md)',
        },
      },
    )
    .get(
      '/v1/projects/:name/plan',
      async ({ params, query, request, status }) => {
        if (!api) return status(503, unbound)
        const answer = await planRun(readKey(params.name, request, query.open === 'true'), request.signal)
        return answer.status === 200 ? status(200, answer.body) : status(answer.status, answer.body)
      },
      {
        params: z.object({ name: z.string() }),
        query: PlanShowQuery,
        response: { 200: ProjectPlanModel, ...errorResponses(404, 422, 503) },
        detail: {
          operationId: 'plan.show',
          summary:
            "one project's plan rows with their state, or with `<project>/<plan>` for the name the rows of that plan folder (open: its Issue is not closed; done: it closed; filable: due, not filed; waiting: see reason), each with its title, kind, after rows and what it owns; for a lead judging whether an open row owns a gap",
        },
      },
    )
    .get(
      '/v1/planning/context',
      async ({ query, request, status }) => {
        if (!api || !reads) return status(503, unbound)
        const answer = await contextRun(readKey(query.repo, request), request.signal)
        return answer.status === 200 ? status(200, answer.body) : status(answer.status, answer.body)
      },
      {
        query: PlanContextQuery,
        response: { 200: PlanContext, ...errorResponses(404, 422, 503) },
        detail: {
          operationId: 'plan.context',
          summary:
            "what a planning sitting reads before its first question, in one packet: the project's setup (deploy, ship via, checks, lanes, slots, budgets), its merge price (the fast-check budget, the slot length, CI runs per merge over 3 days when they hold 10 merges, else 14, the merge window), its open Issues by state with the oldest wait, the queue (the Issues the host holds back by repo, and the closes of each of the last 7 days), its filable and waiting plan rows (its own, and other projects' rows whose `repo:` is it, each with its plan) with the root of each wait, likely duplicate chains (two unfinished chains of rows that file into one repo, name the same paths and do not wait for each other), the holds (a drain, a filed date, a Spec) with who set each, what ends it and what waits behind it, its later plans (its own and those whose `about` names it) with the initiatives that name them, and the record of how the repo's work went over 14 days: seats with their cost, out-of-depth handovers, the red and flaky slot steps, the 72-hour fix-follow share, the owner's follow-ups, and the Decided and Idea lines of 30 days. Lists are capped at 10 (the lines at 20) with the cut counted, the packet at 24,000 bytes; the read token gets 404 for a work project",
        },
      },
    )
    .post(
      '/projects/sync',
      async ({ query, request, status }) => {
        if (!api) return status(503, unbound)
        const [project, plan, key] = query.landed?.split('/') ?? []
        const session = callerFilerOf(request)?.session
        const landed = project && plan && key && session ? { plan: `${project}/${plan}`, key, session } : undefined
        const synced = await api.sync({ fetch: query.fetch === 'true', landed })
        return synced.ok ? status(200, syncAnswer(synced.value)) : status(503, failureOf(synced.error).body)
      },
      {
        query: ProjectSyncQuery,
        response: { 200: ProjectSyncAnswer, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'project.sync',
          summary:
            'read project.yaml, the plans (docs/plan/ and docs/plan.yaml) and docs/roadmap/ of every repo from its default branch',
        },
      },
    )
    .post(
      '/planning/pass',
      async ({ query, status }) => {
        if (!api) return status(503, unbound)
        const pass = await api.pass({ fetch: query.fetch === 'true' })
        if (!pass.ok) return status(503, failureOf(pass.error).body)
        const { sync, filed, satisfied, woken, errors } = pass.value
        return status(
          200,
          PlanningPassAnswer.parse({ sync: sync ? syncAnswer(sync) : null, filed, satisfied, woken, errors }),
        )
      },
      {
        query: FetchQuery,
        response: { 200: PlanningPassAnswer, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'plan.pass',
          summary:
            'sync the projects, file the plan rows whose after rows closed, wake the Issues whose chain is done, and print what it filed and woke (factory loop run planning runs this pass and then admission, and prints only its problems)',
        },
      },
    )
    .post(
      '/planning/settle',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const issue = issueOf(body.issue)
        if (!issue) return status(404, failure(`no ${body.issue}`, 'not_found'))
        const after = body.after.map(issueOf)
        if (after.some((id) => id === null)) return status(404, failure('an after is not an Issue id', 'not_found'))
        const settled = await api.settle({
          issue,
          after: after.filter((id): id is IssueId => id !== null),
          actor: ownerActorOf(request),
        })
        if (!settled.ok) {
          const out = failureOf(settled.error)
          return out.status === 404
            ? status(404, out.body)
            : out.status === 409
              ? status(409, out.body)
              : status(503, out.body)
        }
        return status(200, SettleAnswer.parse({ issue: body.issue, ...settled.value }))
      },
      {
        body: SettleBody,
        response: { 200: SettleAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'plan.settle',
          summary: 'record settled on a settling Issue once its after edges are known (none is a known answer)',
        },
      },
    )
    .post(
      '/planning/after',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const issue = issueOf(body.issue)
        if (!issue) return status(404, failure(`no ${body.issue}`, 'not_found'))
        const after = body.after.map(issueOf)
        if (after.some((id) => id === null)) return status(404, failure('an after is not an Issue id', 'not_found'))
        const added = await api.after({
          issue,
          after: after.filter((id): id is IssueId => id !== null),
          actor: collabActorOf(request),
        })
        if (!added.ok) {
          const out = failureOf(added.error)
          return out.status === 404
            ? status(404, out.body)
            : out.status === 409
              ? status(409, out.body)
              : status(503, out.body)
        }
        return status(200, AfterAnswer.parse({ issue: body.issue, edges: added.value.edges }))
      },
      {
        body: AfterBody,
        response: { 200: AfterAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'plan.after',
          summary: 'make a queued, working or watching Issue wait for others to close (refuses a cycle)',
        },
      },
    )
    .post(
      '/planning/unafter',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const issue = issueOf(body.issue)
        if (!issue) return status(404, failure(`no ${body.issue}`, 'not_found'))
        const after = body.after.map(issueOf)
        if (after.some((id) => id === null)) return status(404, failure('an after is not an Issue id', 'not_found'))
        const removed = await api.unafter({
          issue,
          after: after.filter((id): id is IssueId => id !== null),
          actor: collabActorOf(request),
        })
        if (!removed.ok) {
          const out = failureOf(removed.error)
          return out.status === 404
            ? status(404, out.body)
            : out.status === 409
              ? status(409, out.body)
              : status(503, out.body)
        }
        return status(200, UnafterAnswer.parse({ issue: body.issue, removed: removed.value.removed }))
      },
      {
        body: UnafterBody,
        response: { 200: UnafterAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'plan.unafter',
          summary: 'remove stored after edges from an open Issue (refuses an edge it does not have)',
        },
      },
    )
    .post(
      '/planning/replan',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const filed = await api.replan({
          project: body.project,
          ask: body.ask,
          actor: ownerActorOf(request),
          filer: callerFilerOf(request),
        })
        if (!filed.ok) {
          const out = failureOf(filed.error)
          return out.status === 404
            ? status(404, out.body)
            : out.status === 409
              ? status(409, out.body)
              : status(503, out.body)
        }
        const { issue, filed: isNew, existing } = filed.value
        return status(200, ReplanAnswer.parse({ issue: issue.id, filed: isNew, existing }))
      },
      {
        body: ReplanBody,
        response: { 200: ReplanAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'plan.replan',
          summary:
            "file the project's Replan: an Issue whose lead proposes plan changes as a Spec (one open per project; an ask is added to it)",
          'x-cli': { args: ['project'] },
        },
      },
    )
    .post(
      '/v1/issues/:id/replan',
      async ({ params, body, request, status }) => {
        if (!api) return status(503, unbound)
        const issue = issueRef(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const edges = (list: { issue: string; after: string[] }[]) =>
          list.map((edge) => ({ issue: issueOf(edge.issue), after: edge.after.map(issueOf) }))
        const add = edges(body.edges?.add ?? [])
        const remove = edges(body.edges?.remove ?? [])
        const cancel = (body.cancel ?? []).map((target) => ({ issue: issueOf(target.issue), reason: target.reason }))
        const unknown = [...add, ...remove].some((edge) => edge.issue === null || edge.after.includes(null))
        if (unknown || cancel.some((target) => target.issue === null)) {
          return status(404, failure('an id in the body is not an Issue id', 'not_found'))
        }
        const applied = await api.applyReplan({
          issue,
          attempt: body.attempt,
          call: body.call,
          edges: {
            add: add as ReplanApplyInput['edges']['add'],
            remove: remove as ReplanApplyInput['edges']['remove'],
          },
          cancel: cancel as ReplanApplyInput['cancel'],
          filer: callerFilerOf(request),
        })
        if (!applied.ok) {
          const out = failureOf(applied.error)
          return out.status === 404
            ? status(404, out.body)
            : out.status === 409
              ? status(409, out.body)
              : status(503, out.body)
        }
        return status(200, ReplanApplyAnswer.parse({ results: applied.value }))
      },
      {
        params: z.object({ id: z.string() }),
        body: ReplanApplyBody,
        response: { 200: ReplanApplyAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.replan',
          summary:
            'the Replan lead applies its approved Spec to its own project: body {"attempt":1,"edges":{"add":[{"issue":"issue_7","after":["issue_5"]}],"remove":[]},"cancel":[{"issue":"issue_9","reason":"..."}]}',
        },
      },
    )
    .post(
      '/issues/:id/link',
      async ({ params, body, request, status }) => {
        if (!api) return status(503, unbound)
        const refused = unknownKind(body, LinkBody.shape)
        if (refused) return status(422, refused)
        const issue = issueRef(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const targets = targetsOf(body)
        const relax = body.relax === undefined ? undefined : issueOf(body.relax)
        if (!targets || relax === null) return status(404, failure('a target is not an Issue id', 'not_found'))
        if (!relax && Object.keys(targets).length === 0) {
          return status(422, failure(`give one of ${EDGE_KINDS.join(', ')} or relax`, 'refused'))
        }
        if (body.days !== undefined && !targets.after && !targets.needs) {
          return status(422, failure('days holds an after or needs edge: give one', 'refused'))
        }
        const linked = await api.link({
          issue,
          targets,
          relax,
          days: body.days,
          reason: body.reason,
          actor: collabActorOf(request),
        })
        if (!linked.ok) {
          const out = failureOf(linked.error)
          return status(out.status, out.body)
        }
        return status(200, LinkAnswer.parse({ issue, ...linked.value }))
      },
      {
        params: z.object({ id: z.string() }),
        body: LinkBody,
        response: { 200: LinkAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.link',
          summary:
            'add edges of any kind to a queued or settling Issue (after, needs, follows, supersedes; refuses a cycle), or --relax a needs edge into after',
        },
      },
    )
    .post(
      '/issues/:id/unlink',
      async ({ params, body, request, status }) => {
        if (!api) return status(503, unbound)
        const refused = unknownKind(body, UnlinkBody.shape)
        if (refused) return status(422, refused)
        const issue = issueRef(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const targets = targetsOf(body)
        if (!targets) return status(404, failure('a target is not an Issue id', 'not_found'))
        if (Object.keys(targets).length === 0) {
          return status(422, failure(`give one of ${EDGE_KINDS.join(', ')}`, 'refused'))
        }
        const unlinked = await api.unlink({ issue, targets, reason: body.reason, actor: collabActorOf(request) })
        if (!unlinked.ok) {
          const out = failureOf(unlinked.error)
          return status(out.status, out.body)
        }
        return status(200, UnlinkAnswer.parse({ issue, ...unlinked.value }))
      },
      {
        params: z.object({ id: z.string() }),
        body: UnlinkBody,
        response: { 200: UnlinkAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.unlink',
          summary: 'remove open edges of any kind from a queued or settling Issue (refuses an edge it does not have)',
        },
      },
    )
    .post(
      '/issues/:id/supersede',
      async ({ params, body, request, status }) => {
        if (!api) return status(503, unbound)
        const issue = issueRef(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const by = issueOf(body.by)
        if (!by) return status(404, failure(`no ${body.by}`, 'not_found'))
        const superseded = await api.supersede({ issue, by, reason: body.reason, actor: collabActorOf(request) })
        if (!superseded.ok) {
          const out = failureOf(superseded.error)
          return status(out.status, out.body)
        }
        return status(200, SupersedeAnswer.parse({ issue, by, ...superseded.value }))
      },
      {
        params: z.object({ id: z.string() }),
        body: SupersedeBody,
        response: { 200: SupersedeAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.supersede',
          summary:
            "move a closed Issue's open after and needs dependents to the Issue that replaces it, and record that it supersedes it",
        },
      },
    )
    .post(
      '/v1/gates/:id/answer',
      async ({ params, body, request, status }) => {
        if (!api) return status(503, unbound)
        const gate = gateNumber(params.id)
        if (gate === null) return status(404, failure(`no owner gate ${params.id}`, 'not_found'))
        const answered = await api.answerGate({ gate, ...body, actor: ownerActorOf(request) })
        if (!answered.ok) {
          const out = failureOf(answered.error)
          return status(out.status, out.body)
        }
        return status(200, GateAnswer.parse(answered.value))
      },
      {
        params: z.object({ id: z.string() }),
        body: GateAnswerBody,
        response: { 200: GateAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'gate.answer',
          summary:
            "answer an owner gate (gate_12 or 12): the Issue it holds is free to start, and its lead reads the answer; a default taken for the owner, or the orchestrator's answer, is replaced",
        },
      },
    )
    .post(
      '/issues/:id/prio',
      async ({ params, body, request, status }) => {
        if (!api) return status(503, unbound)
        const issue = issueRef(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const set = await api.prio({ issue, value: body.value, key: body.key, actor: collabActorOf(request) })
        if (!set.ok) {
          const out = failureOf(set.error)
          return out.status === 404
            ? status(404, out.body)
            : out.status === 409
              ? status(409, out.body)
              : status(503, out.body)
        }
        return status(200, PrioAnswer.parse({ issue, value: body.value, recorded: set.value.recorded }))
      },
      {
        params: z.object({ id: z.string() }),
        body: PrioBody,
        response: { 200: PrioAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.prio',
          summary: "set an Issue's priority, the owner's: higher runs first within its plan rank",
          'x-cli': { args: ['value'] },
        },
      },
    )
    .post(
      '/issues/:id/cures',
      async ({ params, body, request, status }) => {
        if (!api) return status(503, unbound)
        const issue = issueRef(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const by = callerOf(request) === 'agent' ? 'agent' : collabActorOf(request)
        const said = await api.cures({ issue, limit: body.limit, by })
        if (!said.ok) {
          const out = failureOf(said.error)
          return out.status === 404 ? status(404, out.body) : status(503, out.body)
        }
        const { kind, project, stored } = said.value
        return status(200, IssueCureAnswer.parse({ issue, limit: kind, project, stored }))
      },
      {
        params: z.object({ id: z.string() }),
        body: IssueCureBody,
        response: { 200: IssueCureAnswer, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'issue.cures',
          summary: 'say which limit an Issue cures: it goes first by itself while that limit holds',
          'x-cli': { args: ['limit'] },
        },
      },
    )
    .use(slateRoutes(api, unbound))
}

/** Who a slate write is recorded as: the agent of a chat under its own actor, else an owner actor. */
function slateActorOf(request: Request): OwnerActor | ThreadActor {
  const thread = threadOf(request)
  return thread === null ? ownerActorOf(request) : threadActor(thread)
}

/** The slate's writes (`app/planning-slate.ts`): the owner's, the orchestrator's and a chat's agent's, never a member's or a lead's. */
function slateRoutes(api: PlanningApi | undefined, unbound: ErrorBody) {
  const answer = (slated: Slated) => PlanSlateAnswer.parse(slated)
  const routes = new Elysia().post(
    '/v1/plans/rank',
    async ({ body, request, status }) => {
      if (!api) return status(503, unbound)
      const targets: RankTarget[] = [
        ...(body.top ? [{ kind: 'top' as const }] : []),
        ...(body.above ? [{ kind: 'above' as const, other: body.above }] : []),
        ...(body.below ? [{ kind: 'below' as const, other: body.below }] : []),
      ]
      const [to] = targets
      if (!to || targets.length > 1) return status(422, failure('give exactly one of top, above or below', 'refused'))
      const ranked = await api.rankPlan({ plan: body.plan, to, reason: body.reason, actor: slateActorOf(request) })
      if (!ranked.ok) {
        const out = slateFailure(ranked.error)
        return status(out.status, out.body)
      }
      return status(200, answer(ranked.value))
    },
    {
      body: PlanRankBody,
      response: { 200: PlanSlateAnswer, ...errorResponses(400, 404, 409, 422, 503) },
      detail: {
        operationId: 'plan.rank',
        summary:
          "put a plan in the one rank order across all repos, the owner's: --top, --above <plan> or --below <plan>",
        'x-cli': { args: ['plan'] },
      },
    },
  )
  for (const verb of SLATE_ROUTES) {
    routes.post(
      `/v1/plans/${verb}`,
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const set = await api.setPlanStatus({
          ...body,
          verb,
          actor: slateActorOf(request),
          his: threadCallOf(request)?.his,
        })
        if (!set.ok) {
          const out = slateFailure(set.error)
          return status(out.status, out.body)
        }
        return status(200, answer(set.value))
      },
      {
        body: PlanStatusBody,
        response: { 200: PlanSlateAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: { operationId: `plan.${verb}`, summary: SLATE_SUMMARY[verb], 'x-cli': { args: ['plan'] } },
      },
    )
  }
  return routes
}
