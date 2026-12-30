import {
  BUNDLE_HEADER,
  CLIENT_HEADER,
  PAGE_HEADER,
  RequestBundle,
  RequestClient,
  RequestPage,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import { beginRequestParts, errorAttrs, logEvent, recordRequest, telemetryOn } from '../kernel/telemetry.ts'
import { knownCallerOf, knownLeadOf } from './auth.ts'

/** The answers that say the caller sent a bad request: a body or field the contract refuses, a verb the policy refuses. */
const REFUSED = new Set([400, 403, 422])

/** The `error.type` of what a request's handler threw, by request: `onError` knows it, `onAfterResponse` records it. */
const threw = new WeakMap<Request, string>()

export function noteThrown(request: Request, error: unknown): void {
  const type = errorAttrs(error)['error.type']
  if (typeof type === 'string') threw.set(request, type)
}

/** A slot call this long is slow and keeps its span. */
const SLOW_SLOT_CALL_MS = 1000

/**
 * No span: a healthy `GET /health` (the monitors' own traffic), a stream that stays open by design, and a slot call
 * answered in time (over half of all server spans before, 2026-12-24): its spans are the slow and the refused ones.
 */
const unspanned = (request: Request, route: string, status: number, tookMs: number): boolean => {
  const { pathname } = new URL(request.url)
  return (
    (request.method === 'PUT' && route === '/slots/:id' && status < 400 && tookMs < SLOW_SLOT_CALL_MS) ||
    (request.method === 'GET' && pathname === '/health' && status < 500) ||
    pathname.endsWith('/stream') ||
    (request.headers.get('accept') ?? '').includes('text/event-stream')
  )
}

/** Who the request says asked (`request-client.ts`): a value outside the contract's is left out. */
const askedBy = (headers: Headers) => ({
  client: RequestClient.safeParse(headers.get(CLIENT_HEADER)).data,
  page: RequestPage.safeParse(headers.get(PAGE_HEADER)).data,
  bundle: RequestBundle.safeParse(headers.get(BUNDLE_HEADER)).data,
})

/** The chat of a path that starts `/v1/threads/<n>`. */
const threadOf = (url: string): number | undefined => {
  const found = /^\/v1\/threads\/(\d{1,15})(?:\/|$)/.exec(new URL(url).pathname)
  return found ? Number(found[1]) : undefined
}

/**
 * What a request leaves in the telemetry (`kernel/telemetry.ts`): one server span, in error for a 5xx, and one warning for
 * an answer the contract or the policy refuses (400, 403, 422). Both carry the method, the route pattern
 * (`/v1/issues/:id/note`, never the path), the status and the time it took: nothing of the body, the token or the caller's words.
 */
export function requestTelemetry() {
  const began = new WeakMap<Request, number>()
  const notes = new WeakMap<Request, ReturnType<typeof beginRequestParts>>()
  return new Elysia({ name: 'request-telemetry' })
    .onRequest(({ request }) => {
      if (!telemetryOn()) return
      began.set(request, Date.now())
      notes.set(request, beginRequestParts())
    })
    .onAfterResponse({ as: 'global' }, ({ request, response, route, set }) => {
      const startMs = began.get(request)
      if (startMs === undefined) return
      began.delete(request)
      // a handler's own `Response.json(…, { status })` never sets `set.status`: its answer is the status
      const status = response instanceof Response ? response.status : Number(set.status ?? 200)
      const { method } = request
      if (!unspanned(request, route, status, Date.now() - startMs))
        recordRequest({
          method,
          route: route || null,
          status,
          startMs,
          errorType: threw.get(request),
          caller: knownCallerOf(request),
          lead: knownLeadOf(request),
          asked: askedBy(request.headers),
          thread: threadOf(request.url),
          notes: notes.get(request),
        })
      if (REFUSED.has(status)) {
        logEvent('warn', 'api.request_refused', {
          'http.method': method,
          'http.route': route || 'unmatched',
          'http.status': status,
          'duration.ms': Date.now() - startMs,
          'factory.caller': knownCallerOf(request),
          'factory.lead': knownLeadOf(request),
        })
      }
    })
}
