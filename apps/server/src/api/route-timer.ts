import { Elysia } from 'elysia'
import type { RouteLatency } from '../domains/improve/selfwatch-model.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { knownCallerOf } from './auth.ts'

/** The window the p95 is read over: `GET /health`'s `routeP95Ms`. */
export const ROUTE_WINDOW_MS = 5 * 60_000

/**
 * Requests that begin within this long of the process start are not timed: a deploy restarts the server on a loaded host (cold
 * code, every lead and loop reconnecting at once) and those first answers say nothing about a server that is up but useless
 * (2026-11-18: 279 answers in the 75 s after a restart, p95 2.3 s at a load of 44, 333 ms two minutes on). A server that is
 * truly hung is still caught: every request begun after the grace counts, answered or not.
 */
export const ROUTE_WARMUP_MS = 120_000

/**
 * An answer this slow is logged as it ends, the outside monitor's own p95 limit: the snapshot is memory only and the
 * monitor's message names no route, so without the line nobody can say afterwards which routes lifted the p95 (2026-11-25).
 */
export const SLOW_ANSWER_MS = 2_000

/** A request still open after this long is logged then, once, and again as it ends: a pile shows while it stands (2026-12-24: 127 open answers and no line). */
const OPEN_ANSWER_MS = 30_000

/** The most answers kept; the oldest go first. A busy server answers a few hundred in five minutes. */
const MAX_SAMPLES = 20_000

export interface RouteTimer {
  /** the p95 of the answer times in the window; a request still unanswered counts at its age, so a hang shows before it ends */
  snapshot(): RouteLatency
  /** the Elysia plugin that times every route but `/health` and the event stream */
  plugin: Elysia
}

/** The slowest answers a snapshot names, so a slow p95 says which route it was. */
const SLOWEST_SHOWN = 3

/** `GET /v1/issues/:id/note`: the method and the path with every segment that holds a digit (but not `v1`) collapsed, so the label has no unbounded variety. */
export function routeLabel(request: Request): string {
  const path = new URL(request.url).pathname.replace(/\/(?!v\d+(?:\/|$))[^/]*\d[^/]*/g, '/:id')
  return `${request.method} ${path}`
}

/**
 * The routes that wait on a port by design, whose time is the port's and not the server's: filing a signal waits up to
 * `triageWaitMs` (8 s) for agw's triage, and a ship waits for git, agw's review read and GitHub's CI (2026-11-18: 6.4 s and
 * 4.8 s at a load of 45 lifted the p95 to 3 s while every other route answered). The routes that read or write only the database stay timed.
 */
const PORT_WAITING = [/^\/signals(?:\/(?:alerts|feedback))?$/, /^\/issues\/[^/]+\/ship$/]

/**
 * The report reads: each scans a window of days of events and Issues, so seconds are their cost and not a sign of a server
 * that is up but useless (2026-11-19, a quiet host: `GET /v1/retro` 9.7 s for one day and over 87 s for the default seven,
 * `/v1/throughput` 1.8 s, `/v1/kpis` 1.4 s with the seat figures `/v1/seats` now reads; one call of the weekly retro lead or a
 * Console page filed a slow-routes alert).
 * Every route the loops and the Console depend on stays timed, so a hung database still shows on those.
 */
const REPORT_READS = [/^\/v1\/(?:retro|throughput|kpis|seats)$/]

/** The routes whose time says nothing about the database: the health route (it never queries), a stream that stays open by design, the routes that wait on a port and the report reads. */
const untimed = (request: Request): boolean => {
  const { pathname } = new URL(request.url)
  return (
    pathname === '/health' ||
    (request.method === 'POST' && PORT_WAITING.some((route) => route.test(pathname))) ||
    (request.method === 'GET' && REPORT_READS.some((route) => route.test(pathname))) ||
    pathname.endsWith('/stream') ||
    (request.headers.get('accept') ?? '').includes('text/event-stream')
  )
}

/**
 * The 95th percentile by nearest rank; null for no value. Nearest rank on purpose (not `percentile()` of `read/stats.ts`,
 * which interpolates): the figure is a monitor's, and one answer that hangs among a few must show as itself, not be averaged
 * with its neighbour.
 */
export function p95Of(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.ceil(0.95 * sorted.length) - 1] ?? null
}

/**
 * Times the server's own routes in the process, so a server that is up but answers nothing in time shows from its own
 * numbers (the database-backed routes timed out for hours on 2026-11-14 while `/health`, which never queries, answered).
 * A request that never reports its end (a client that left) is dropped from the in-flight set once it is older than the window.
 */
export function routeTimer(
  options: { windowMs?: number; warmupMs?: number; openMs?: number; now?: () => number } = {},
): RouteTimer {
  const windowMs = options.windowMs ?? ROUTE_WINDOW_MS
  const warmupMs = options.warmupMs ?? ROUTE_WARMUP_MS
  const openMs = options.openMs ?? OPEN_ANSWER_MS
  const now = options.now ?? Date.now
  const timedFrom = now() + warmupMs
  const pending = new Map<Request, number>()
  /** the route pattern of a pending request, once it is matched, and the timer that logs it as open */
  const patterns = new WeakMap<Request, string>()
  const watches = new WeakMap<Request, ReturnType<typeof setTimeout>>()
  let answered: { endedAt: number; ms: number; route: string }[] = []

  const prune = (at: number): void => {
    const from = at - windowMs
    const start = answered.findIndex((sample) => sample.endedAt >= from)
    answered = start < 0 ? [] : answered.slice(start)
    if (answered.length > MAX_SAMPLES) answered = answered.slice(answered.length - MAX_SAMPLES)
    for (const [request, began] of pending) if (began < from) pending.delete(request)
  }

  const logOpen = (request: Request): void => {
    if (!pending.has(request)) return
    const pattern = patterns.get(request) ?? 'unmatched'
    const caller = knownCallerOf(request) ?? 'none'
    reportLine(
      'warn',
      `slow answer: ${request.method} ${pattern} still open after ${openMs} ms (caller ${caller}, ${pending.size} answers open)`,
      'api.answer_open',
      {
        'http.method': request.method,
        'factory.caller': caller,
        'http.route': pattern,
        'duration.ms': openMs,
        'answers.open': pending.size,
      },
    )
  }

  return {
    snapshot() {
      const at = now()
      prune(at)
      const timed = [
        ...answered.map((sample) => ({ ms: sample.ms, route: sample.route })),
        ...[...pending].map(([request, began]) => ({ ms: at - began, route: routeLabel(request) })),
      ]
      const times = timed.map((sample) => sample.ms)
      const slowest = timed
        .sort((a, b) => b.ms - a.ms)
        .slice(0, SLOWEST_SHOWN)
        .map(({ route, ms }) => ({ route, ms }))
      return { p95Ms: p95Of(times), samples: times.length, windowMs, slowest }
    },
    plugin: new Elysia({ name: 'route-timer' })
      .onRequest(({ request }) => {
        const began = now()
        if (began < timedFrom || untimed(request)) return
        pending.set(request, began)
        const watch = setTimeout(() => logOpen(request), openMs)
        watch.unref()
        watches.set(request, watch)
      })
      .onTransform({ as: 'global' }, ({ request, route }) => {
        if (pending.has(request)) patterns.set(request, route)
      })
      .onAfterResponse({ as: 'global' }, ({ request, route }) => {
        const began = pending.get(request)
        if (began === undefined) return
        pending.delete(request)
        clearTimeout(watches.get(request))
        const at = now()
        const ms = at - began
        answered.push({ endedAt: at, ms, route: routeLabel(request) })
        if (ms >= SLOW_ANSWER_MS) {
          // the route pattern, never the path: a path may name a work repo, and the record leaves the host
          const pattern = route || 'unmatched'
          // the caller class (owner, agent, read, ...), never a token or a name: it says who the slow route's traffic is
          const caller = knownCallerOf(request) ?? 'none'
          reportLine(
            'warn',
            `slow answer: ${request.method} ${pattern} took ${ms} ms (caller ${caller})`,
            'api.slow_answer',
            {
              'http.method': request.method,
              'factory.caller': caller,
              'http.route': pattern,
              'duration.ms': ms,
            },
          )
        }
        if (answered.length > MAX_SAMPLES * 2) prune(at)
      }),
  }
}
