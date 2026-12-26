import { ArtifactPlansView, ErrorBody, ResolvedView, type ViewReadId, ViewSpec } from '@software-factory/contract'
import { Elysia } from 'elysia'
import type { CheckpointUses } from '../app/checkpoints-uses.ts'
import { idOf } from '../kernel/ids.ts'
import { resolveBlocks, type ReadResult, type ViewReader } from '../read/view-resolve.ts'
import { callerOf, memberOf } from './auth.ts'
import { errorResponses } from './errors.ts'
import { failed, type OpenProjects, readTokenSees } from './checkpoints.ts'
import type { ArtifactId } from '../domains/checkpoints/artifact.ts'
import type { ArtifactPlans } from '../read/artifact-plans.ts'

/** How long one reading of a view is served again: a figure is at most this old. */
const VIEW_CACHE_MS = 60_000
const CACHE_ENTRIES = 200

/**
 * How a view reaches the reads it binds to: the app's own handler, and the path of each read's route by its operation id. `createApp`
 * fills both once its routes exist, so a read runs through the same route as a call from outside: its policy row, its handler and its redaction
 * answer for the caller's own token.
 */
export interface ViewTransport {
  handle?: (request: Request) => Promise<Response>
  /** operation id to the route path of its GET, `/v1/plans/:name/stats` */
  paths: Map<string, string>
}

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })

type Args = Readonly<Record<string, string | number | boolean>>

/** The request a read is: path parameters filled from the arguments, every other argument a query value. */
function readRequest(path: string, args: Args, origin: string, authorization: string): Request | string {
  const params = new Set<string>()
  const missing: string[] = []
  const filled = path.replace(/:([A-Za-z0-9_]+)/g, (_, name: string) => {
    params.add(name)
    const value = args[name]
    if (value === undefined || String(value).trim() === '') missing.push(name)
    return encodeURIComponent(String(value))
  })
  if (missing.length > 0) return `it needs the argument ${missing.join(', ')}`
  const url = new URL(filled, origin)
  for (const [key, value] of Object.entries(args)) if (!params.has(key)) url.searchParams.set(key, String(value))
  return new Request(url.href, { headers: { authorization } })
}

/** Runs a read in-process under the caller's own token. A refusal or a failure is the read's, never an answer. */
function readerFor(transport: ViewTransport, request: Request): ViewReader {
  const authorization = request.headers.get('authorization') ?? ''
  const origin = new URL(request.url).origin
  return async (read: ViewReadId, args: Args): Promise<ReadResult> => {
    const path = transport.paths.get(read)
    if (!path || !transport.handle) return { ok: false, detail: `${read} has no route in this process` }
    const built = readRequest(path, args, origin, authorization)
    if (typeof built === 'string') return { ok: false, detail: `${read}: ${built}` }
    const response = await transport.handle(built)
    if (response.ok) return { ok: true, value: await response.json() }
    const body = ErrorBody.safeParse(await response.json().catch(() => null))
    return { ok: false, detail: `${read} answered ${response.status}${body.success ? ` ${body.data.code}` : ''}` }
  }
}

/** The readings in the last minute: one per artifact revision and caller, since the same read answers each caller differently. */
type Cache = Map<string, { at: number; view: Promise<ResolvedView> }>

/**
 * `GET /v1/artifacts/:id/view`: the latest revision of an artifact of the format `view`, every binding read now (or at most
 * `VIEW_CACHE_MS` ago for the same caller) with the caller's own class, so the read token's redaction stays. The artifact is
 * visible to the caller as `GET /v1/artifacts/:id` makes it.
 */
export const viewRoutes = (
  uses: Pick<CheckpointUses, 'artifact'>,
  openProjects: OpenProjects | undefined,
  transport: ViewTransport,
  now: () => Date = () => new Date(),
  plans: (artifactId: string) => Promise<ArtifactPlans> = async () => ({ plans: [], newer: null }),
) => {
  const cache: Cache = new Map()
  // a document's plans are read apart from it, which never waits for the roadmap; the read token gets no route to them
  return new Elysia({ prefix: '/v1' })
    .get(
      '/artifacts/:id/plans',
      async ({ params }) => {
        const id = idOf('artifact', params.id) ?? idOf('decision', params.id)
        if (!id) return failure(404, `no artifact ${params.id}`, 'not_found')
        return Response.json(ArtifactPlansView.parse(await plans(id)))
      },
      {
        response: { 200: ArtifactPlansView, ...errorResponses(404) },
        // a document's plans are read apart from it, which never waits for the roadmap; the read token gets no route to them
        detail: {
          'x-cli': { hidden: true },
          summary: 'the plans of an artifact as they stand now, and the newest document of one of them',
        },
      },
    )
    .get(
      '/artifacts/:id/view',
      async ({ params, request }) => {
        const id = idOf('artifact', params.id)
        if (!id) return failure(404, `no artifact ${params.id}`, 'not_found')
        const result = await uses.artifact({ artifactId: id as string as ArtifactId, revision: null })
        const redact = callerOf(request) === 'read'
        // a database that did not answer is a 503 to retry, never a missing artifact
        if (!result.ok) {
          const unanswered = result.error.kind === 'timeout' || result.error.kind === 'gone'
          return redact && !unanswered ? failure(404, `no artifact ${params.id}`, 'not_found') : failed(result.error)
        }
        const { artifact, revision, content } = result.value
        if (redact && !readTokenSees(artifact, openProjects ? await openProjects() : [])) {
          return failure(404, `no artifact ${params.id}`, 'not_found')
        }
        if (artifact.format !== 'view')
          return failure(422, `${params.id} is not a view: its format is ${artifact.format}`, 'not_a_view')
        let raw: unknown
        try {
          raw = JSON.parse(content)
        } catch {
          return failure(422, `revision ${revision} of ${params.id} is not JSON`, 'invalid_view')
        }
        const spec = ViewSpec.safeParse(raw)
        if (!spec.success) {
          const first = spec.error.issues[0]
          return failure(
            422,
            `revision ${revision} of ${params.id} is no view: ${first?.path.join('.') ?? ''} ${first?.message ?? ''}`.trim(),
            'invalid_view',
          )
        }

        const at = now().getTime()
        for (const [key, held] of cache) if (at - held.at >= VIEW_CACHE_MS) cache.delete(key)
        const key = `${artifact.id}@${revision}|${callerOf(request)}|${memberOf(request) ?? ''}`
        let held = cache.get(key)
        if (!held) {
          const resolvedAt = new Date(at).toISOString()
          const view = resolveBlocks(spec.data, readerFor(transport, request)).then((blocks) =>
            ResolvedView.parse({
              artifact: artifact.id,
              revision,
              version: spec.data.version,
              title: spec.data.title,
              resolvedAt,
              blocks,
            }),
          )
          held = { at, view }
          if (cache.size >= CACHE_ENTRIES) cache.delete(cache.keys().next().value ?? '')
          cache.set(key, held)
          view.catch(() => cache.delete(key))
        }
        return Response.json(await held.view)
      },
      {
        response: { 200: ResolvedView, ...errorResponses(404, 422, 503) },
        detail: {
          operationId: 'read.artifact-view',
          summary:
            "a view (an artifact of the format view) with its figures filled in: its latest revision's every binding is read now, in-process, as the caller's own token reads it (the read token's redaction stays), and the path taken from the answer. Each block answers its bindings with a status (ok, no_such_path, read_failed); a block with one that is not ok degrades to a plain table of what resolved, never to an invented number. The same artifact, revision and caller are served from one reading for 60 seconds. 404 for an artifact the caller may not see, 422 when it is no view",
        },
      },
    )
}
