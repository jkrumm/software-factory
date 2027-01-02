import { ErrorBody, QUEUE_REASON_MAX } from '@software-factory/contract'
import { namedMessage } from '../app/checkpoints.ts'
import type { Admitted, Threads, WriteRefs } from '../app/threads.ts'
import { type ArtifactId, type CollectionId } from '../domains/checkpoints/artifact.ts'
import { agentRepoOf } from '../kernel/events.ts'
import { idOf, type IssueId } from '../kernel/ids.ts'
import { callerFilerOf } from './filer.ts'
import { issueRef } from './issue-ref.ts'
import { refused } from './threads.ts'

/** The chat's own verbs check their own chat, and a test slot is a lease on the host: neither writes on a repo. */
const UNGATED = ['/v1/threads', '/slots']

type Fields = Record<string, unknown>
const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null ? (value as Fields) : {})
const words = (...values: unknown[]): string[] =>
  values.flat().filter((v): v is string => typeof v === 'string' && v !== '')

const issues = (...values: unknown[]): IssueId[] => words(...values).flatMap((text) => issueRef(text) ?? [])
const artifacts = (...values: unknown[]): ArtifactId[] =>
  words(...values).flatMap((text) => idOf('artifact', text) ?? [])
const collections = (...values: unknown[]): CollectionId[] =>
  words(...values).flatMap((text) => idOf('collection', text) ?? [])

const onIssue = (id: unknown): WriteRefs => ({ issues: issues(id) })
const onErrand = (id: unknown): WriteRefs => ({ errands: words(id).flatMap((text) => idOf('errand', text) ?? []) })
const onSession = (id: unknown): WriteRefs => ({ sessions: words(id) })
/** The repo a filing names beside `repo`, by its `agent:<repo>` source: both are written on. */
const reposWith = (body: Fields, source: unknown): string[] =>
  words(body.repo, typeof source === 'string' ? agentRepoOf(source) : undefined)
const onReport = (id: unknown): WriteRefs => ({ reports: artifacts(id) })
const onEdges = (id: unknown, body: Fields): WriteRefs => ({
  issues: issues(id, body.after, body.needs, body.follows, body.supersedes, body.relax),
})

/**
 * Every write a chat's agent has a policy row for, and what it writes on. A write with no entry here is refused to it,
 * so a new row in `policy.ts` comes with its entry.
 */
const WRITES: Readonly<Record<string, (id: unknown, body: Fields) => WriteRefs>> = {
  // a mark of a chat is of a product whose chats are on; the use case holds it to the caller's own chat
  'POST /v1/marks/:id/reply': () => ({}),
  'POST /v1/marks/file': () => ({}),
  'POST /issues': (_, body) => ({ repos: words(body.repo), issues: issues(body.after), plans: words(body.plan) }),
  'POST /v1/issues/:id/amend': onIssue,
  'POST /v1/issues/:id/name': onIssue,
  'POST /issues/:id/cancel': (id, body) => ({ issues: issues(id, body.by), movedFrom: body.by ? issues(id) : [] }),
  'POST /issues/:id/seat': onIssue,
  'POST /issues/:id/prio': onIssue,
  'POST /issues/:id/note': onIssue,
  'POST /issues/:id/pause': onIssue,
  'POST /issues/:id/refile': (id) => ({ issues: issues(id), movedFrom: issues(id) }),
  'POST /issues/:id/link': onEdges,
  'POST /issues/:id/unlink': onEdges,
  'POST /issues/:id/supersede': (id, body) => ({ issues: issues(id, body.by), movedFrom: issues(id) }),
  'POST /planning/after': (_, body) => ({ issues: issues(body.issue, body.after) }),
  'POST /planning/unafter': (_, body) => ({ issues: issues(body.issue, body.after) }),
  'POST /signals': (_, body) => ({ repos: reposWith(body, body.from) }),
  'POST /v1/sessions/:session/note': onSession,
  'POST /v1/errands/requests': (_, body) => ({ repos: reposWith(body, body.source), plans: words(body.plan) }),
  'POST /v1/errands/:id/check': onErrand,
  // its `--confirmed-by` may name the message of his the close follows, in place of FACTORY_MESSAGE
  'POST /v1/errands/:id/done': (id, body) => ({
    ...onErrand(id),
    message: namedMessage(words(body.confirmedBy)[0]),
  }),
  'POST /v1/errands/:id/turn-back': onErrand,
  // what a landing of `plan put --folder` does: read and file every repo's plans, and report its merge window
  'POST /projects/sync': () => ({}),
  'POST /planning/pass': () => ({}),
  'POST /merge-windows': (_, body) => ({ repos: words(body.project) }),
  'PUT /queue': (_, body) => ({ repos: words(body.project) }),
  'POST /v1/queue/next': (_, body) => ({ issues: issues(body.issue), onWord: 'unless_own' }),
  'DELETE /v1/queue/next/:issue': (id) => ({ issues: issues(id), onWord: 'unless_own' }),
  'PUT /v1/queue/places/:project': (project) => ({ repos: words(project), onWord: 'always' }),
  'DELETE /v1/queue/places/:project': (project) => ({ repos: words(project), onWord: 'always' }),
  'POST /v1/deploys/:project/now': (project) => ({ repos: words(project), onWord: 'always' }),
  'POST /v1/plans/rank': (_, body) => ({ plans: words(body.plan, body.above, body.below) }),
  'POST /v1/plans/pause': (_, body) => ({ plans: words(body.plan) }),
  'POST /v1/plans/resume': (_, body) => ({ plans: words(body.plan) }),
  'POST /v1/plans/close': (_, body) => ({ plans: words(body.plan) }),
  'POST /v1/artifacts': (_, body) => ({ repos: words(body.repo), issues: issues(body.issue), plans: words(body.plan) }),
  'POST /v1/artifacts/:id/links': (id, body) => ({
    ...onReport(id),
    issues: issues(body.issue),
    plans: words(body.plan),
  }),
  'POST /v1/artifacts/:id/revisions': onReport,
  'POST /v1/artifacts/:id/retire': onReport,
  'POST /v1/artifacts/:id/restore': onReport,
  // a comment on any document of his may reach a chat, so its reply is not held to Reports
  'POST /v1/artifacts/:id/annotations/:annotationId/reply': (id) => ({ artifacts: artifacts(id) }),
  'POST /v1/artifact-collections': (_, body) => ({
    repos: words(body.repo),
    artifacts: artifacts(body.add, body.lead),
  }),
  'POST /v1/artifact-collections/:id': (id, body) => ({
    collections: collections(id),
    artifacts: artifacts(body.add, body.remove, body.lead),
  }),
  'POST /v1/artifact-collections/:id/pin': (id) => ({ collections: collections(id) }),
  'POST /v1/artifact-collections/:id/unpin': (id) => ({ collections: collections(id) }),
}

/** What the gate found about an admitted write of a chat's agent. */
export type ThreadCall = Admitted & { thread: number }

const calls = new WeakMap<Request, ThreadCall>()

/** The chat whose agent makes this write, and the owner's message it follows; null for every other caller. */
export const threadCallOf = (request: Request): ThreadCall | null => calls.get(request) ?? null

const forbidden = (error: string): Response =>
  Response.json(ErrorBody.parse({ error, code: 'forbidden' }), { status: 403 })

/**
 * The reason a chat's write stores: its number and, on a message of the owner, that number and his words, never the
 * agent's (`PUT /queue` does the same).
 */
export function chatWhy(call: ThreadCall, own: string | null): string {
  const said = call.his ? `, message ${call.his.n}: ${call.his.text}` : own ? `: ${own}` : ''
  return `chat ${call.thread}${said}`.replace(/\s+/g, ' ').slice(0, QUEUE_REASON_MAX)
}

/** Lets a write of the chat's agent through, or answers why not. */
export async function admitWrite(
  threads: Pick<Threads, 'admit'> | undefined,
  input: { request: Request; route: string; thread: number; params: unknown; body: unknown },
): Promise<Response | undefined> {
  const { request, route, thread, params, body } = input
  if (request.method === 'GET') return
  if (UNGATED.some((prefix) => route === prefix || route.startsWith(`${prefix}/`))) return
  if (!threads) {
    return Response.json(ErrorBody.parse({ error: 'the chats are not wired in this process', code: 'unavailable' }), {
      status: 503,
    })
  }
  const refsOf = WRITES[`${request.method} ${route}`]
  if (!refsOf) return forbidden(`the agent of a chat has no ${request.method} ${route}`)
  // a route names its target `:id`, the session note `:session`, the queue `:issue` or `:project`
  const refs = refsOf(
    fields(params).id ?? fields(params).session ?? fields(params).issue ?? fields(params).project,
    fields(body),
  )
  const done = await threads.admit(thread, {
    ...refs,
    message: refs.message ?? callerFilerOf(request)?.message ?? null,
  })
  if (!done.ok) return refused(done.error)
  calls.set(request, { thread, ...done.value })
  return
}
