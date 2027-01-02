import { Elysia, ElysiaCustomStatusResponse } from 'elysia'
import type { Threads } from '../app/threads.ts'
import type { Words } from '../app/words.ts'
import type { Tokens } from '../settings.ts'
import { resolvePrincipal } from './auth.ts'
import { callerFilerOf } from './filer.ts'
import { admitWrite, threadCallOf } from './thread-gate.ts'
import { admitWord, wordCallOf } from './word-hook.ts'

/**
 * The routes whose writes are no act: the chat's own verbs store what they say, a test slot is a lease, and a sync, a pass
 * and a merge window are what reading a landed plan takes, not something set going.
 */
const NO_ACT = ['/v1/threads', '/slots', '/projects/sync', '/planning/pass', '/merge-windows']

/** Whether a write of a chat's agent stores no act. */
export const isNoAct = (route: string): boolean =>
  NO_ACT.some((prefix) => route === prefix || route.startsWith(`${prefix}/`))

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
const fields = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}

/** The answer's body, to name what a write made; an answer that is no JSON names nothing. */
async function answered(response: unknown): Promise<Record<string, unknown>> {
  if (response instanceof ElysiaCustomStatusResponse) return fields(response.response)
  if (!(response instanceof Response)) return fields(response)
  if (!response.headers.get('content-type')?.includes('json')) return {}
  return fields(await response.clone().json())
}

const isIssueRoute = (route: string): boolean => /^\/(v1\/)?issues\/|^\/v1\/queue\/next/.test(route)

/** What a write acted on: what its path names, else what its answer or its body does. */
function targetOf(route: string, params: unknown, made: Record<string, unknown>, sent: unknown): string {
  const named = text(Object.values(fields(params))[0])
  if (named) return isIssueRoute(route) && /^\d+$/.test(named) ? `issue_${named}` : named
  const body = fields(sent)
  return (
    text(fields(made.artifact).id) ??
    text(fields(made.collection).id) ??
    text(fields(made.errand).id) ??
    text(made.issue) ??
    text(made.id) ??
    text(body.plan) ??
    (isIssueRoute(route) ? text(body.issue)?.replace(/^(?=\d+$)/, 'issue_') : text(body.issue)) ??
    text(body.project) ??
    ''
  )
}

/**
 * Admits each write of the agent of a chat before it happens (`thread-gate.ts`: a repo the factory knows), then stores it.
 *
 * Stores each write the agent of a chat made as an act of that chat, after a 2xx answer and before the caller has it, so
 * its next take sees what this one set going. One hook for every route: a row of the policy table is all a new one needs.
 * The write has happened, so an act that cannot be stored is logged and the answer stands.
 *
 * A write of Hermes is looked up and recorded the same way (`word-hook.ts`): the memo it names gives the handlers the
 * owner's sentences, and every 2xx one stores a row with them or with none. Its filings come under the signal token.
 */
/** Hermes holds two tokens: its own for the owner's verbs, the signal token for its filings. */
const isHermes = (caller: string | undefined): boolean => caller === 'hermes' || caller === 'signal'

export const threadActs = (options: {
  tokens: Tokens | undefined
  threads: Pick<Threads, 'admit' | 'record'> | undefined
  words?: Words | undefined
  /** `<METHOD> <route>` to the operation id */
  operations: ReadonlyMap<string, string>
  log: (message: string) => void
}) =>
  new Elysia({ name: 'thread-acts' })
    .onBeforeHandle({ as: 'global' }, ({ request, route, params, body, set }) => {
      const principal = resolvePrincipal(options.tokens, request.headers.get('authorization'))
      if (isHermes(principal?.caller))
        return options.words && request.method !== 'GET' ? admitWord(options.words, request, set.headers) : undefined
      if (principal?.thread === undefined) return
      return admitWrite(options.threads, { request, route, thread: principal.thread, params, body })
    })
    .onAfterHandle({ as: 'global' }, async (context) => {
      const { request, set, params, body, route } = context
      const { threads, words, tokens, operations, log } = options
      if (request.method === 'GET') return
      const principal = resolvePrincipal(tokens, request.headers.get('authorization'))
      const hermes = isHermes(principal?.caller) ? words : undefined
      const chat = principal?.thread !== undefined && !isNoAct(route) ? threads : undefined
      if (!hermes && !chat) return
      const response: unknown = context.response
      // a handler's `status(403, …)` is no Response and has not set `set.status` yet
      const status =
        response instanceof Response
          ? response.status
          : response instanceof ElysiaCustomStatusResponse
            ? Number(response.code)
            : Number(set.status ?? 200)
      if (status < 200 || status > 299) return
      if (hermes) {
        try {
          await hermes.record({
            route: `${request.method} ${route}`,
            target: targetOf(route, params, await answered(response), body),
            word: wordCallOf(request),
          })
        } catch (error) {
          log(
            `the write of Hermes on ${route} is not stored: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
        return
      }
      if (!chat || principal?.thread === undefined) return
      const operation = operations.get(`${request.method} ${route}`) ?? `${request.method} ${route}`
      // one route both pauses and runs a queue, and the chat page tells them apart
      const act = operation === 'queue.set' ? (fields(body).state === 'run' ? 'queue.run' : 'queue.pause') : operation
      try {
        const done = await chat.record(principal.thread, {
          act,
          target: targetOf(route, params, await answered(response), body),
          message: callerFilerOf(request)?.message ?? null,
          joins: threadCallOf(request)?.joins ?? [],
        })
        if (!done.ok) log(`the act ${act} of chat ${principal.thread} is not stored: ${done.error.kind}`)
      } catch (error) {
        log(
          `the act ${act} of chat ${principal.thread} is not stored: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    })
