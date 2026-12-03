import * as z from 'zod'

/**
 * What the Uptime Kuma pusher reads from `GET /health` (`.heartbeat.ok`, `.reason`, `.tickAt`, `.queueMovedAt`): a
 * client outside this repo, so the four names stay (a fifth and sixth, `routeP95Ms` and `routeSamples`, are new). `tickAt` is the last successful tick and `queueMovedAt` the last
 * change of the queue; both are null until there is one. `ok` is false only for a stopped factory; while it is true,
 * `reason` may still say why the factory is not at full pace: `starting`, `deploying`, `starved: …`, `failing: …`.
 */
export const Heartbeat = z
  .object({
    ok: z.boolean(),
    reason: z.string().nullable(),
    tickAt: z.iso.datetime({ offset: true }).nullable(),
    queueMovedAt: z.iso.datetime({ offset: true }).nullable(),
    /**
     * Added without a rename (optional, so an older server's answer still parses): the 95th percentile, in ms, of the
     * answer times of the server's own routes over the last five minutes (a request still unanswered counts at its age;
     * `/health` and the event stream are not timed), and how many requests it is over. `/health` never queries the
     * database, so it answers for a server that is up but useless; this figure does not: a monitor that reads it can
     * tell the two apart. Null with no request in the window.
     */
    routeP95Ms: z.number().nullable().optional(),
    routeSamples: z.number().int().min(0).optional(),
  })
  .meta({ id: 'Heartbeat' })

/** One of the door's health lines: what needs a look and is no question for the owner. They inform; they never fail the heartbeat. */
export const HealthLine = z
  .object({ source: z.string(), text: z.string(), since: z.iso.datetime({ offset: true }).nullable() })
  .meta({ id: 'HealthLine' })
export type HealthLine = z.infer<typeof HealthLine>

/**
 * One loop of the runner: when it last passed, how it last failed, how often it runs. `ok` is false while its last pass
 * is a failure, or while a pass in flight has used its limit: the loop's own hang limit, else three intervals and at least five
 * minutes, of the time the watchdog counts (not the time inside an agw or MacBook call). It never changes the heartbeat.
 */
export const HealthLoop = z
  .object({
    name: z.string(),
    ok: z.boolean(),
    lastOkAt: z.iso.datetime({ offset: true }).nullable(),
    lastPassAt: z.iso.datetime({ offset: true }).nullable().optional(),
    lastError: z.string().nullable(),
    /** additive: when the oldest pass in flight began, or null */
    passSince: z.iso.datetime({ offset: true }).nullable().optional(),
    intervalMs: z.number().int().min(0),
  })
  .meta({ id: 'HealthLoop' })
export type HealthLoop = z.infer<typeof HealthLoop>

/** `GET /health`: 200 with `status: ok`, or 503 with `status: unhealthy` and the reason, or `draining` while it stops, in the same shape. */
export const Health = z
  .object({
    status: z.enum(['ok', 'unhealthy', 'draining']),
    /** the deployed commit (`FACTORY_VERSION`), `dev` outside a release */
    version: z.string(),
    reason: z.string().nullable(),
    heartbeat: Heartbeat,
    /** additive: why the lifecycle calls the server degraded, short fixed codes */
    reasons: z.array(z.string()).optional(),
    /** additive (optional so an older server's answer still parses): the door's health lines and the loops; the server always sends both */
    lines: z.array(HealthLine).optional(),
    loops: z.array(HealthLoop).optional(),
  })
  .meta({ id: 'Health' })
export type Health = z.infer<typeof Health>
