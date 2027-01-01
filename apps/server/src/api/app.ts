import { openapi } from '@elysiajs/openapi'
import { ErrorBody, GOOD_ISSUE_LINE } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { CheckpointUses } from '../app/checkpoints-uses.ts'
import type { SessionEvents } from '../app/session-events.ts'
import type { Tokens } from '../settings.ts'
import type { SessionFacts } from '../read/artifact-writers.ts'
import type { ArtifactPlans } from '../read/artifact-plans.ts'
import { auth, Refusal, resolveCaller } from './auth.ts'
import { type CapacityApi, capacityRoutes } from './capacity.ts'
import type { Caller } from './policy.ts'
import { type ChatOfDocument, checkpointRoutes, documentOnlyUses, type OpenProjects } from './checkpoints.ts'
import { type HealthSource, healthRoutes } from './health.ts'
import { type QualityWrites, qualityRoutes, unwiredQuality } from './quality.ts'
import { type IntakeApi, intakeRoutes, unwiredIntake } from './intake.ts'
import { collectionRoutes } from './collections.ts'
import { readOpenForYouRoutes } from './read-open-for-you.ts'
import { type IssueApi, issueRoutes } from './issues.ts'
import type { MarksVerbs } from '../app/marks-verbs.ts'
import { markVerbRoutes } from './marks-verbs.ts'
import { markCropRoutes } from './mark-crops.ts'
import { shipPictureRoutes } from './ship-picture.ts'
import { batchRoutes, type BatchTransport } from './batch.ts'
import { nowRunner, readNowRoutes } from './read-now.ts'
import { atWorkReader, readAtWorkRoutes } from './read-at-work.ts'
import { findRoutes } from './find.ts'
import { readFlowMapRoutes } from './read-flow-map.ts'
import { readSpanRoutes } from './read-spans.ts'
import { leadRequestRoutes } from './lead-requests.ts'
import { type LeadRoutes, leadRoutes } from './leads.ts'
import { sessionEventRoutes } from './session-events.ts'
import { type LoopsApi, loopRoutes } from './loops.ts'
import { type PlanningApi, planningRoutes } from './planning.ts'
import { readRoutes } from './read.ts'
import { queryAsSent } from './query-text.ts'
import { remoteLeadScope } from './remote-lead.ts'
import { noteFields, refusalCounter, type RefusalSink } from './refusals.ts'
import type { RouteTimer } from './route-timer.ts'
import { type ReadModelDeps, readModelRoutes } from './read-models.ts'
import { type DoneDeps, doneRoutes } from './read-done.ts'
import { type EndedDeps, endedRoutes } from './read-ended.ts'
import { type ShippedDeps, shippedRoutes } from './read-shipped.ts'
import { type LookAtDeps, lookAtRoutes } from './read-look-at.ts'
import { type ProductsDeps, productsRoutes } from './read-products.ts'
import { productPageRoutes } from './read-product-page.ts'
import { type RoadmapDeps, roadmapRoutes } from './read-roadmap.ts'
import { type TeamApi, teamRoutes } from './team.ts'
import { changeRoutes } from './changes.ts'
import { macbookRoutes } from './macbook.ts'
import type { MacbookModes } from '../app/macbook-mode.ts'
import { queueNextRoutes } from './queue-next.ts'
import { deployRoutes } from './deploys.ts'
import { hostRoutes } from './hosts.ts'
import type { DeployNow } from '../app/deploy-now.ts'
import type { HostDrainApi } from '../app/host-drain.ts'
import type { QueuePlacesApi } from './queue-places.ts'
import type { MachineChanges } from '../app/machine-changes.ts'
import type { QueueNext } from '../app/queue-next.ts'
import { limitRoutes } from './limits.ts'
import type { InsightVerbs } from '../app/insights.ts'
import type { LimitHours } from '../app/limit-hours.ts'
import { threadRoutes } from './threads.ts'
import { threadActs } from './thread-acts.ts'
import type { Threads } from '../app/threads.ts'
import type { Words } from '../app/words.ts'
import { wordRoutes } from './words.ts'
import { viewRoutes, type ViewTransport } from './read-views.ts'
import type { ReadApi } from '../read/reader.ts'
import { databaseFault } from '../kernel/database-fault.ts'
import { noteChange, noteWrite } from '../kernel/fresh-for.ts'
import { LineFull, ReadAbandoned, readLine } from '../kernel/turns.ts'
import { errorAttrs, localLine, logEvent } from '../kernel/telemetry.ts'
import { noteThrown, requestTelemetry } from './telemetry.ts'

export interface ApiDeps {
  /** who may call: absent, no caller exists and every route but `GET /health` answers 401 */
  tokens?: Tokens
  /** serves the OpenAPI document and its page, public; off by default and in production (the CLI generator turns it on and reads it in-process) */
  docs?: boolean
  health: HealthSource
  /** times every route but `/health` and the stream, for `heartbeat.routeP95Ms`; absent, nothing is timed */
  routes?: RouteTimer
  /** where every 4xx answer is counted (operation, caller, status, field names; never a value); absent, nothing is counted */
  refusals?: RefusalSink
  /** the checkpoints use cases; absent (the CLI generator reads the document only), the routes exist and answer nothing */
  checkpoints?: CheckpointUses
  /** the projects that are not work, for the read token's by-id artifact read; absent, that token reads no artifact */
  openProjects?: OpenProjects
  /** the tool and machine of the sessions that wrote an artifact; absent, `artifact show` names the session alone */
  sessionFacts?: (sessions: readonly string[]) => Promise<SessionFacts>
  /** how a document's plans stand, for `artifact show`; absent, it names none */
  artifactPlans?: (artifactId: string) => Promise<ArtifactPlans>
  /** the chat a document belongs to; unset: no chat is named on a document's page */
  chatOfDocument?: ChatOfDocument
  /** the quality use cases (ship, reopen, what was recorded); absent, they answer unavailable */
  quality?: QualityWrites
  /** the lead's verbs and its session read (package 4); absent, the routes answer 503 */
  leads?: LeadRoutes
  /** what a lead or a chat's agent said and did, `GET /v1/sessions/:id/story` */
  story?: SessionEvents['story']
  /** the owner's Issue verbs (new, cancel, note, answer) and the session note; absent, the routes answer 503 */
  issues?: IssueApi
  /** signals in and the door's registry; absent, the routes answer 503 (the OpenAPI document needs no database) */
  intake?: IntakeApi
  /** projects, plans, the chain, priorities (package 3); unbound, the routes answer 503 */
  planning?: PlanningApi
  /** accounts, the host, claims, the queue, admission, test slots (package 3); unbound, the routes answer 503 */
  capacity?: CapacityApi
  /** the loop runner: every loop shown, one pass of one on demand; unbound, the routes answer 503 */
  loops?: LoopsApi
  /** the legacy-compatible read API and the change stream; unbound, the routes answer 503 */
  read?: ReadApi
  /** the computed screens (needs, flow, chain, kpis, friction); unbound, the routes answer 503 */
  readModels?: ReadModelDeps
  /** the roadmap, one row per product; unbound, the route answers 503 */
  roadmap?: RoadmapDeps
  /** the team record's verbs and the stop on member tokens; unbound, the routes answer 503 and no member is paused */
  team?: TeamApi
  /** what was done in a fixed window, `GET /v1/done`; unbound, the route answers 503 */
  done?: DoneDeps
  /** the agents that ended, `GET /v1/ended`; unbound, the route answers 503 */
  ended?: EndedDeps
  /** the list of what shipped, `GET /v1/shipped`; unbound, the route answers 503 */
  shipped?: ShippedDeps
  /** `GET /v1/look-at` and `POST /v1/looked`; unbound, the routes answer 503 */
  lookAt?: LookAtDeps
  /** which change each product's users have, `GET /v1/products/live`; unbound, the route answers 503 */
  products?: ProductsDeps
  /** the `factory mark` verbs; unbound, the routes answer 503 */
  marks?: MarksVerbs
  /** the chats; unbound, the routes answer 503 */
  threads?: Threads
  /** the Console's address, for the link to a chat in an answer */
  consoleUrl?: string | undefined
  changes?: MachineChanges
  /** `not useful` on an insight; unbound, the route answers 503 */
  insights?: InsightVerbs
  queueNext?: QueueNext
  /** `factory deploy now` */
  deploys?: DeployNow
  /** `factory host drain` and `return` */
  hosts?: HostDrainApi
  /** the owner's words behind Hermes' writes; unbound, nothing is recorded and `/v1/words` answers 503 */
  words?: Words
  queuePlaces?: QueuePlacesApi
  /** absent: no step host is a MacBook */
  macbook?: MacbookModes | undefined
  limits?: LimitHours
  /** aborted when the server stops: the change streams end at once */
  draining?: AbortSignal
  /** where an unexpected error is reported; the answer itself never carries its detail */
  log?: (message: string) => void
}

/** Where the OpenAPI document is served; the CLI generator reads it in-process through `app.handle`. */
export const OPENAPI_PATH = '/openapi/json'

const failure = (error: string, code: string, details?: Record<string, unknown>): ErrorBody =>
  ErrorBody.parse({ error, code, ...(details ? { details } : {}) })

/** When a caller the read line sent away should ask again: about the time a full line takes to move on. */
const LINE_RETRY_S = 30

/** The fields a refused request names in its sentence; the rest count in the words `and N more`. */
const NAMED_FIELDS = 3

/**
 * The sentence of a refused body, query or params: the fields it names first, then the validator's summary of the first
 * issue. `the field prio of the body is wrong: Expected string`, or `the fields a and b of the body are wrong: ...`.
 */
const refusedSentence = (type: string, fields: readonly string[], summary: string | undefined): string => {
  const named = fields.slice(0, NAMED_FIELDS)
  const rest = fields.length - named.length
  const names = [...named, ...(rest > 0 ? [`${rest} more`] : [])]
  const subject =
    names.length === 1 ? `the field ${names[0]}` : `the fields ${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  return `${subject} of the ${type} ${fields.length === 1 ? 'is' : 'are'} wrong${summary ? `: ${summary}` : ''}`
}

/** The names of the fields a validation refused, from the paths Elysia's standard-schema issues carry. */
const fieldsOf = (all: readonly unknown[]): string[] => [
  ...new Set(
    all.flatMap((issue) =>
      typeof issue === 'object' && issue && 'path' in issue && typeof issue.path === 'string' && issue.path
        ? [issue.path.replace(/^\//, '')]
        : [],
    ),
  ),
]

/**
 * The callers whose answered write ends the kept answers of the Console's polled screens: the owner's Console and CLI
 * (a settle refetch after his own write must see it) and the people beside him. A lead's hook or slot call, the door and
 * the signal filers answer by the hundred a minute; counting them kept no answer for 30 s and the polls ran in full
 * (2026-12-17: /v1/needs 3 to 13 s at a load of 40, route p95 3.8 s), and what they change a poll may show 30 s late.
 * The callers of `COLLAB` in `policy.ts` and the Console listener, his Console's own token; kept apart because that set names who may write a verb, this one whose write a poll must see.
 */
const PERSON_SIDE: ReadonlySet<Caller> = new Set<Caller>(['owner', 'orchestrator', 'hermes', 'member', 'console'])

/**
 * The Elysia app: the OpenAPI document from the contract's zod schemas, every failure as an `ErrorBody`, and the route
 * groups. Built without a port, so tests and the CLI generator use it through `app.handle`.
 */
export function createApp(deps: ApiDeps) {
  const log = deps.log ?? ((message: string) => localLine('error', message))
  /** `<METHOD> <route>` to the operation id, read from the routes once they are registered (below) */
  const operations = new Map<string, string>()
  /**
   * A write by a caller of `PERSON_SIDE`: the token is read here, before `auth` runs, and `auth` still refuses what it must.
   * A slot call is none, whoever makes it: an orchestrator's step renews every few seconds.
   */
  const personWrite = (request: Request): boolean => {
    if (request.method === 'GET') return false
    const { pathname } = new URL(request.url)
    if (pathname === '/slots' || pathname.startsWith('/slots/')) return false
    const caller = resolveCaller(deps.tokens, request.headers.get('authorization'))
    return caller !== null && PERSON_SIDE.has(caller)
  }
  /** how a view reaches the reads it binds to, filled once the routes exist (below) */
  const views: ViewTransport = { paths: new Map() }
  const batch: BatchTransport = {}
  const line = readLine()
  // the day's reads in one plugin: the chain below is as long as Elysia's types can follow
  const dayReads = new Elysia()
    .use(doneRoutes(deps.done))
    .use(endedRoutes(deps.ended))
    .use(shippedRoutes(deps.shipped))
    .use(lookAtRoutes(deps.lookAt))
    .use(productsRoutes(deps.products))
    .use(productPageRoutes(deps.readModels, deps.threads))
  const atWork = atWorkReader(deps.readModels)
  const now = nowRunner(deps.readModels)
  const app = new Elysia()
    .use(
      deps.docs
        ? openapi({
            mapJsonSchema: { zod: z.toJSONSchema },
            documentation: { info: { title: 'software-factory', version: '0.0.0' } },
          })
        : new Elysia(),
    )
    .use(deps.routes?.plugin ?? new Elysia())
    .use(deps.refusals ? refusalCounter({ tokens: deps.tokens, sink: deps.refusals, operations }) : new Elysia())
    .use(requestTelemetry())
    // before any route: every query schema reads the text the caller sent
    .onTransform({ as: 'global' }, queryAsSent)
    .onRequest(({ request }) => {
      // a write of a person's side begins: no answer computed from now on is kept from before it
      if (personWrite(request)) noteWrite()
      // a page that heard of a change wants no answer from before it
      const since = request.headers.get('x-factory-since')
      if (since) noteChange(Number(since))
    })
    .onAfterResponse({ as: 'global' }, ({ request }) => {
      // and answered: a run that started while it was in flight is not kept either
      if (personWrite(request)) noteWrite()
    })
    .use(
      auth(deps.tokens, async (member) => {
        const lookup = await deps.team?.pausedFor(member)
        if (!lookup) return null
        // the stop is a safety control: a record that cannot be read refuses the member (503), never lets it through
        if (!lookup.ok)
          throw new Refusal(503, failure(`the team record cannot be read: ${lookup.error.detail}`, 'unavailable'))
        return lookup.value
      })
        // inside this step: one more `.use` on the chain is past TypeScript's instantiation depth
        .use(remoteLeadScope({ checkpoints: deps.checkpoints, marks: deps.marks, openProjects: deps.openProjects }))
        .use(threadActs({ tokens: deps.tokens, threads: deps.threads, words: deps.words, operations, log })),
    )
    .onError(({ code, error, set, request }) => {
      if (error instanceof Refusal) {
        set.status = error.status
        return error.body
      }
      if (error instanceof ReadAbandoned) {
        // nobody hears it: the caller closed the connection (nginx's word for it), and it is no refusal
        set.status = 499
        return failure('the caller left before the answer', 'caller_left')
      }
      if (error instanceof LineFull) {
        noteThrown(request, error)
        set.status = 503
        set.headers['retry-after'] = String(LINE_RETRY_S)
        return failure(
          `the server is busy: ${error.waiting} reads wait already; ask again in ${LINE_RETRY_S} s`,
          'busy',
          { retryAfterS: LINE_RETRY_S },
        )
      }
      switch (code) {
        case 'NOT_FOUND':
          // An unknown route tells a caller without a token nothing: 401 like every other route.
          if (!resolveCaller(deps.tokens, request.headers.get('authorization'))) {
            set.status = 401
            return failure('a bearer token is required: set FACTORY_TOKEN', 'unauthorized')
          }
          set.status = 404
          return failure('no such route', 'not_found')
        case 'PARSE':
          set.status = 400
          return failure('the body is not valid JSON', 'unparseable')
        case 'VALIDATION': {
          const first = error.all[0]
          const summary = first && 'summary' in first && first.summary ? first.summary : undefined
          const detail = summary ?? error.type
          // Elysia 1.4 answers a response that fails its schema with 422 too: that is the server's bug, a 500.
          if (error.type === 'response') {
            set.status = 500
            return failure(`the server built an answer its contract refuses: ${detail}`, 'invalid_response')
          }
          set.status = error.status
          const fields = fieldsOf(error.all)
          noteFields(request, fields)
          const filing = request.method === 'POST' && new URL(request.url).pathname === '/issues'
          const sentence =
            fields.length > 0
              ? refusedSentence(error.type, fields, summary)
              : `the ${error.type} does not match the contract: ${detail}`
          return failure(
            `${sentence}${filing ? `\n${GOOD_ISSUE_LINE}` : ''}`,
            'invalid_request',
            fields.length ? { fields } : undefined,
          )
        }
        default:
          log(`unexpected error (${String(code)}): ${error instanceof Error ? error.message : String(error)}`)
          noteThrown(request, error)
          // a timeout or a lost database is the caller's to retry, not a crash: the 5xx server span is the error record
          if (databaseFault(error)) {
            logEvent('warn', 'api.database_fault', { ...errorAttrs(error), result: String(code) })
            set.status = 503
            return failure('the database did not answer in time', 'unavailable')
          }
          logEvent('error', 'api.unexpected_error', { ...errorAttrs(error), result: String(code) })
          set.status = 500
          return failure('internal error', 'internal')
      }
    })
    .use(healthRoutes(deps.health))
    .use(qualityRoutes(deps.quality ?? unwiredQuality))
    .use(shipPictureRoutes(deps.quality ?? unwiredQuality, deps.openProjects))
    .use(
      checkpointRoutes(
        deps.checkpoints ?? documentOnlyUses,
        deps.openProjects,
        deps.sessionFacts,
        deps.artifactPlans,
        deps.chatOfDocument,
      ),
    )
    // one step for both, as above: the chain is at TypeScript's instantiation depth
    .use(
      leadRoutes(deps.leads, deps.openProjects)
        .use(leadRequestRoutes(deps.leads?.requests))
        .use(sessionEventRoutes(deps.story, deps.draining)),
    )
    .use(issueRoutes(deps.issues))
    .use(collectionRoutes(deps.issues))
    .use(readOpenForYouRoutes(deps.readModels))
    .use(readSpanRoutes(deps.readModels))
    .use(readNowRoutes(deps.readModels, now))
    .use(new Elysia().use(readAtWorkRoutes(atWork)).use(readFlowMapRoutes(deps.readModels, deps.loops, atWork)))
    .use(intakeRoutes(deps.intake ?? unwiredIntake))
    .use(planningRoutes(deps.planning, deps.readModels, line))
    .use(capacityRoutes(deps.capacity))
    .use(hostRoutes(deps.hosts))
    .use(loopRoutes(deps.loops))
    .use(readRoutes(deps.read, deps.draining, line, atWork, now))
    .use(readModelRoutes(deps.readModels, undefined, line))
    .use(roadmapRoutes(deps.roadmap))
    .use(teamRoutes(deps.team))
    .use(dayReads)
    .use(markVerbRoutes(deps.marks))
    .use(markCropRoutes(deps.marks))
    .use(threadRoutes(deps.threads, deps.readModels, atWork, deps.consoleUrl, deps.words))
    .use(changeRoutes(deps.changes))
    .use(
      new Elysia()
        .use(queueNextRoutes(deps.queueNext, deps.queuePlaces))
        .use(deployRoutes(deps.deploys))
        .use(batchRoutes(batch))
        .use(macbookRoutes(deps.macbook))
        .use(wordRoutes(deps.words))
        .use(findRoutes(deps.readModels, deps.threads)),
    )
    .use(limitRoutes(deps.limits, deps.insights))
    .use(viewRoutes(deps.checkpoints ?? documentOnlyUses, deps.openProjects, views, undefined, deps.artifactPlans))
  for (const route of app.routes) {
    const id: unknown = route.hooks?.detail?.operationId
    if (typeof id !== 'string') continue
    operations.set(`${route.method} ${route.path}`, id)
    if (route.method === 'GET') views.paths.set(id, route.path)
  }
  views.handle = (request) => app.handle(request)
  batch.handle = (request) => app.handle(request)
  return app
}

export type App = ReturnType<typeof createApp>
