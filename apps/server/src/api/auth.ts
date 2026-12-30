import { createHash, timingSafeEqual } from 'node:crypto'
import { ErrorBody, whenWords } from '@software-factory/contract'
import { Elysia } from 'elysia'
import { leadKey, parseLeadKey } from '../domains/leads/names.ts'
import {
  type CollabActor,
  MEMBER_NAMES,
  type MemberActor,
  memberActor,
  type MemberName,
  type OwnerActor,
  threadActor,
} from '../kernel/events.ts'
import { leadToken, leadTokenKey, memberToken } from '../kernel/member-token.ts'
import { threadNumberOf, threadToken } from '../kernel/thread-token.ts'
import type { Tokens } from '../settings.ts'
import { type Caller, CALLERS, permits, remoteRuleFor, ruleFor } from './policy.ts'
import { remoteLeadOf } from './remote-lead.ts'

/** A request the policy refuses; `onError` in `app.ts` answers it as an `ErrorBody`. */
export class Refusal extends Error {
  constructor(
    /** 503: who may call could not be read, so nobody is let through (`app.ts`) */
    readonly status: 401 | 403 | 503,
    readonly body: ErrorBody,
  ) {
    super(body.error)
    this.name = 'Refusal'
  }
}

const refusal = (status: 401 | 403, error: string, code: string): Refusal =>
  new Refusal(status, ErrorBody.parse({ error, code }))

const digest = (text: string): Buffer => createHash('sha256').update(text).digest()

const BEARER = /^Bearer (.+)$/i

/** Who a token is: its caller, for `member` which member, for `thread` which chat, for a lead's own `agent` token which lead. */
export interface Principal {
  caller: Caller
  member?: MemberName
  thread?: number
  /** the terminal key of the lead; absent for the shared agent token */
  lead?: string
}

/** Every token a caller may present: the configured ones, then those derived from the owner's (members, conversations). */
function knownTokens(tokens: Tokens): { principal: Principal; token: string }[] {
  const known: { principal: Principal; token: string }[] = []
  for (const caller of CALLERS) {
    if (caller === 'member' || caller === 'thread') continue
    const token = tokens[caller]
    if (token !== undefined) known.push({ principal: { caller }, token })
  }
  for (const member of MEMBER_NAMES) {
    known.push({ principal: { caller: 'member', member }, token: memberToken(tokens.owner, member) })
  }
  return known
}

/**
 * Who presented a request's bearer token. Both sides are hashed first, so the comparison takes the same time for any two
 * tokens, and every known token (each member's derived one too) is compared, so nothing shows which caller a near miss
 * was close to.
 */
export function resolvePrincipal(tokens: Tokens | undefined, header: string | null): Principal | null {
  const presented = header ? BEARER.exec(header)?.[1] : undefined
  if (!tokens || !presented) return null
  const wanted = digest(presented)
  let found: Principal | null = null
  // a chat's token is derived from the number it names: chats come at any time, so none is listed
  const thread = threadNumberOf(presented)
  const chat =
    thread === null
      ? []
      : [{ principal: { caller: 'thread', thread } as const, token: threadToken(tokens.owner, thread) }]
  // likewise a lead's, from the key it names: what it may do is `agent`'s, the key only records who acted
  const key = leadTokenKey(presented)
  const lead =
    key === null || !parseLeadKey(key)
      ? []
      : [{ principal: { caller: 'agent', lead: key } as const, token: leadToken(tokens.owner, key) }]
  for (const { principal, token } of [...knownTokens(tokens), ...chat, ...lead]) {
    if (timingSafeEqual(digest(token), wanted)) found = principal
  }
  return found
}

/** Why a member's token is refused: the stop in force (`team pause`), looked up on every member request. */
export type PauseLookup = (member: MemberName) => Promise<{ reason: string; by: string; at: Date; all: boolean } | null>

/** The caller of a request, by its bearer token (`resolvePrincipal`). */
export const resolveCaller = (tokens: Tokens | undefined, header: string | null): Caller | null =>
  resolvePrincipal(tokens, header)?.caller ?? null

const resolved = new WeakMap<Request, Principal>()

/** The caller `auth` let through; only for a handler on a route that is not public. */
export function callerOf(request: Request): Caller {
  const principal = resolved.get(request)
  if (!principal) throw new Error('no caller was resolved for this request: the route is outside the auth plugin')
  return principal.caller
}

/** The caller class of an answered request, or null where `auth` let none through (a public route, a refusal): for the telemetry, never a handler. */
export const knownCallerOf = (request: Request): Caller | null => resolved.get(request)?.caller ?? null

/** The key of the lead whose own token `auth` let through; null for any other caller and the shared agent token. For the telemetry. */
export const knownLeadOf = (request: Request): string | null => resolved.get(request)?.lead ?? null

/** The member `auth` let through, or null for any other caller. */
export function memberOf(request: Request): MemberName | null {
  callerOf(request)
  return resolved.get(request)?.member ?? null
}

/** The number of the chat the `thread` caller holds, or null for any other caller. */
export function threadOf(request: Request): number | null {
  callerOf(request)
  return resolved.get(request)?.thread ?? null
}

/**
 * Who an owner-rights call is recorded as: the orchestrator and Hermes under their own names, every other caller that may
 * make it as the owner, the Console listener among them. A member never reaches an owner-only row; one that does is a policy fault, refused here rather than written
 * as the owner's act.
 */
export function ownerActorOf(request: Request): OwnerActor {
  const caller = callerOf(request)
  if (caller === 'member' || caller === 'thread')
    throw new Error(`a ${caller} reached a route that records the owner: give the row a collab actor`)
  if (caller === 'orchestrator') return 'orchestrator'
  return caller === 'hermes' ? 'owner:hermes' : 'owner'
}

/**
 * Who a call on a relayed or judgment row (a verdict, an approve, the owner's read mark) is recorded as: the owner or his
 * delegate. Hermes is off those rows (`policy.ts`); one that reaches one is a policy fault, refused here rather than
 * written as the owner's act.
 */
export function delegateActorOf(request: Request): 'owner' | 'orchestrator' {
  const actor = ownerActorOf(request)
  if (actor === 'owner:hermes') throw new Error("Hermes reached a route that is the owner's or his delegate's alone")
  return actor
}

/** Who a team verb with no row for a chat's agent (an Errand's join or return) is recorded as; one that reaches it is a policy fault. */
export function teamActorOf(request: Request): OwnerActor | MemberActor {
  const member = memberOf(request)
  return member ? memberActor(member) : ownerActorOf(request)
}

/** Who a collab verb (`policy.ts`) is recorded as: a member or a chat's agent under its own actor, else as `ownerActorOf`. */
export function collabActorOf(request: Request): CollabActor {
  const member = memberOf(request)
  if (member) return memberActor(member)
  const thread = threadOf(request)
  return thread === null ? ownerActorOf(request) : threadActor(thread)
}

/**
 * Authenticates every route registered after it, before the request is validated: resolves the caller from the bearer
 * token and checks it against the policy table (`policy.ts`). A route without a row is a 403 for everyone. Routes
 * registered before it (the OpenAPI document, when it is served) stay public. A transform hook, never `derive`: Elysia 2
 * runs `derive` after validation, so a caller without a token would read what the schema refuses.
 */
export const auth = (tokens: Tokens | undefined, paused?: PauseLookup) =>
  new Elysia({ name: 'auth' }).onTransform({ as: 'global' }, async ({ request, route }) => {
    const rule = ruleFor(request.method, route)
    if (!rule) throw refusal(403, `no caller may use ${request.method} ${route}`, 'forbidden')
    // a lead on another machine: the socket names it, no token is read, and its own list decides
    const remote = remoteLeadOf(request)
    if (remote) {
      if (!remoteRuleFor(request.method, route)) {
        const why = 'a lead on another machine may not use'
        throw refusal(403, `${why} ${request.method} ${route}`, 'forbidden')
      }
      resolved.set(request, { caller: 'agent', lead: leadKey(remote.issue, remote.attempt) })
      return
    }
    if (rule.callers === 'public') return
    const principal = resolvePrincipal(tokens, request.headers.get('authorization'))
    if (!principal) throw refusal(401, 'a bearer token is required: set FACTORY_TOKEN', 'unauthorized')
    const { caller, member } = principal
    // the stop: a paused member's token is refused on every route, whatever its row says; the owner's and the orchestrator's never are
    const stop = member && paused ? await paused(member) : null
    if (member && stop) {
      const scope = stop.all ? 'the whole team is paused' : `the member ${member} is paused`
      throw refusal(
        403,
        `${scope} by ${stop.by} since ${whenWords(stop.at)}: ${stop.reason}. The owner or the orchestrator lifts it with factory team resume`,
        'paused',
      )
    }
    if (!permits(rule, caller, member)) {
      const listed = rule.callers.includes(caller)
      // the listener's own token is nobody's to present, so a refusal does not name it
      const holders = rule.callers.filter((name) => name !== 'console')
      const who = listed
        ? `only the members ${(rule.members ?? []).join(', ')} may use it`
        : `only the ${holders.join(', ')} token${holders.length === 1 ? '' : 's'} may use it`
      const hint =
        caller === 'agent' && request.method === 'POST' && route === '/issues'
          ? `: a lead files a signal, \`factory signal file --repo <repo>\`, and triage makes the Issue; Issues that must run in order are row files docs/plan/<plan>/<key>.yaml with \`after\` (\`factory plan schema\`; \`factory plan new\` where the repo has no plan) (${who})`
          : `: ${who}`
      const named = member ? `the member token (${member})` : `the ${caller} token`
      throw refusal(403, `${named} may not use ${request.method} ${route}${hint}`, 'forbidden')
    }
    resolved.set(request, principal)
  })
