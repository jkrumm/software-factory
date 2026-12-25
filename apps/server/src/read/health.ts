import type { Health, HealthLine, HealthLoop, LoopView } from '@software-factory/contract'

export interface HealthFacts {
  version: string
  /** null while the database answers, else why it does not (what the probe last saw, never a query of this call) */
  databaseFailure: string | null
  /** the last successful tick; null until the tick exists and has run */
  tickAt: string | null
  /** the last change of the queue; null until there is one */
  queueMovedAt: string | null
  /** why the factory is stopped as far as the tick shows (`judgeTick`), or null; left out, there is no tick to judge */
  tickFailure?: string | null
  /** the dead-man's failure (`judgeIdle`): ready work waits and nothing starts or ships; joins the tick's as a stopped factory */
  idleFailure?: string | null
  /** what is worth saying while the factory is still ok: `starting`, `deploying`, `starved: …` */
  notice?: string | null
  /** the door's health lines; they inform and never change the status */
  lines?: readonly HealthLine[]
  loops?: readonly HealthLoop[]
  /** the server's own routes over the last five minutes, timed in the process (`api/route-timer.ts`); left out, the heartbeat carries no figure */
  routes?: { p95Ms: number | null; samples: number }
}

/** How long a server that has not ticked yet is given for its first pass: a restart on a loaded host takes minutes. */
export const FIRST_TICK_GRACE_MS = 5 * 60_000
/** No successful tick for this long is a stopped factory. Shorter than that is a host too loaded to tick, which recovers by itself. */
export const TICK_DEAD_MS = 20 * 60_000
/** A deploy that has held its lock this long is not trusted to be running any more: it is a stopped factory again. */
export const DEPLOY_MAX_MS = 30 * 60_000

/** Ready work with no lead started, no Issue shipped and no lead woken for this long is a stopped factory (`judgeIdle`). */
export const IDLE_DEAD_MS = 3 * 60 * 60_000

/** What the dead-man reads: how many Issues are ready, and the last start, ship or wake within `IDLE_DEAD_MS` of the probe. */
export interface IdleFacts {
  /** null: not counted, a move in the window already answers the dead-man */
  ready: number | null
  lastMoveAt: string | null
}

export interface IdleInput {
  tickMs: number
  now: Date
  /** null or left out: the probe has not read them yet, or the queue could not be read */
  idle?: IdleFacts | null
  deployingSince?: Date | null
}

/**
 * The dead-man: the failure when Issues are ready and nothing has started, shipped or been woken for three hours, else null.
 * Ready is the Pulse's own (`readyCount`), so supply that is empty, a switch, a date, a chain and a closed window never count,
 * and the word is never `starved`: a host too loaded to tick is `judgeTick`'s. A deploy holding its lock mutes it.
 */
export function judgeIdle(input: IdleInput): string | null {
  const facts = input.idle
  if (input.tickMs === 0 || !facts || facts.ready === null || facts.ready === 0) return null
  const { now } = input
  if (input.deployingSince && now.getTime() - input.deployingSince.getTime() <= DEPLOY_MAX_MS) return null
  if (facts.lastMoveAt !== null && now.getTime() - new Date(facts.lastMoveAt).getTime() < IDLE_DEAD_MS) return null
  const hours = IDLE_DEAD_MS / 3_600_000
  return `no lead has started and nothing has shipped for ${hours} h while ${facts.ready} Issue${facts.ready === 1 ? ' is' : 's are'} ready`
}

/** A load average this many times the CPU count is a starved host: a first tick that has not come yet is the host's, not the server's. */
const STARVED_LOAD_PER_CORE = 2

export interface TickInput {
  tickMs: number
  now: Date
  startedAt: Date
  tickAt: Date | null
  /** when the running deploy took its lock; null when none runs */
  deployingSince?: Date | null
  /** how the leads tick last failed, or null */
  tickError?: string | null
  /** the host's one-minute load average, for the starved reason */
  load?: number | null
  /** the host's CPU count: a load of twice this or more is a host too busy to start anything (`STARVED_LOAD_PER_CORE`) */
  cores?: number
  /** the age that makes a tick dead, in place of `TICK_DEAD_MS`, and the grace of the first tick (`FACTORY_HEARTBEAT_STALE_MS`, for a scenario) */
  limitMs?: number
}

export interface TickJudgement {
  /** set: the factory is stopped, and this is why */
  failure: string | null
  /** set: the factory is ok and this is worth saying */
  notice: string | null
}

const ok = (notice: string | null = null): TickJudgement => ({ failure: null, notice })

/**
 * Whether the leads tick says the factory is stopped, and what is worth saying while it is not. A tick of 0 is off (the
 * scenarios drive it) and is never judged. Only a stopped factory is a failure:
 *
 * - a deploy that holds its lock is `deploying`, ok, for up to `DEPLOY_MAX_MS`;
 * - a server that has not had its first pass is `starting`, ok, for `FIRST_TICK_GRACE_MS`; after that, no tick is a failure
 *   on an idle host, and on a starved one (load at `STARVED_LOAD_PER_CORE` per core) it is ok, saying so, until `TICK_DEAD_MS`;
 * - a tick older than three intervals (and a minute) is ok but says why: starved (the process is alive, the host is
 *   loaded) or failing (its error); only `TICK_DEAD_MS` without a success is a failure.
 */
export function judgeTick(input: TickInput): TickJudgement {
  if (input.tickMs === 0) return ok()
  const { now } = input
  if (input.deployingSince && now.getTime() - input.deployingSince.getTime() <= DEPLOY_MAX_MS) return ok('deploying')

  const dead = input.limitMs ?? TICK_DEAD_MS
  const why = whyStopped(input)
  if (input.tickAt === null) {
    const grace = input.limitMs ?? FIRST_TICK_GRACE_MS
    const sinceStart = now.getTime() - input.startedAt.getTime()
    if (sinceStart <= grace) return ok('starting')
    if (starvedHost(input) && sinceStart <= dead)
      return ok(`${input.tickError ? 'failing' : 'starved'}: no tick has succeeded yet; ${why}`)
    return { failure: `no tick has succeeded yet; ${why}`, notice: null }
  }
  const age = now.getTime() - input.tickAt.getTime()
  const seconds = Math.round(age / 1000)
  if (age > dead) return { failure: `the last successful tick was ${seconds} s ago; ${why}`, notice: null }
  if (age > Math.min(Math.max(3 * input.tickMs, 60_000), dead)) {
    return ok(`${input.tickError ? 'failing' : 'starved'}: the last successful tick was ${seconds} s ago; ${why}`)
  }
  return ok()
}

const starvedHost = (input: TickInput): boolean =>
  input.load !== null &&
  input.load !== undefined &&
  input.cores !== undefined &&
  input.load >= STARVED_LOAD_PER_CORE * input.cores

function whyStopped(input: TickInput): string {
  if (input.tickError) return `the tick fails: ${input.tickError}`
  const load = input.load === null || input.load === undefined ? '' : ` (load ${input.load.toFixed(1)})`
  return `the process is alive but starved${load}`
}

/** A pass is hung once it has been in flight this many of its loop's intervals… */
const HUNG_INTERVALS = 3
/** …and at least this long: most loops tick every 10 s, and a leads pass that makes a worktree takes minutes. */
const HUNG_FLOOR_MS = 5 * 60_000

/**
 * Whether a loop has not finished a pass in time: the time of the pass in flight that the watchdog counts (not the time
 * inside an agw or MacBook call, and for a batch only since its last finished item) has reached the loop's own hang limit
 * (`LoopSpec.hangMs`), else three intervals and at least five minutes. One measure for the watchdog and for health.
 */
export function loopHung(loop: Pick<LoopView, 'intervalMs' | 'passCountedMs' | 'hangMs'>): boolean {
  if (loop.passCountedMs === null) return false
  return loop.passCountedMs >= (loop.hangMs ?? Math.max(HUNG_INTERVALS * loop.intervalMs, HUNG_FLOOR_MS))
}

/** The loops as `GET /health` shows them: not ok on a failed last pass or a hung one (`loopHung`). */
export function healthLoops(loops: readonly LoopView[]): HealthLoop[] {
  return loops.map((loop) => ({
    name: loop.name,
    ok: loop.lastError === null && !loopHung(loop),
    lastOkAt: loop.lastOkAt,
    lastPassAt: loop.lastPassAt,
    lastError: loop.lastError,
    passSince: loop.passSince,
    intervalMs: loop.intervalMs,
  }))
}

/**
 * `/health` from what the server holds in memory: the last probe of the database and the tick. A failure of either is the
 * status and the heartbeat's reason; a notice is the reason of a factory that is still ok.
 */
export function healthOf(facts: HealthFacts): Health {
  const failure = facts.databaseFailure ?? facts.tickFailure ?? facts.idleFailure ?? null
  const reason = failure ?? facts.notice ?? null
  return {
    status: failure === null ? 'ok' : 'unhealthy',
    version: facts.version,
    reason,
    heartbeat: {
      ok: failure === null,
      reason,
      tickAt: facts.tickAt,
      queueMovedAt: facts.queueMovedAt,
      ...(facts.routes ? { routeP95Ms: facts.routes.p95Ms, routeSamples: facts.routes.samples } : {}),
    },
    lines: [...(facts.lines ?? [])],
    loops: [...(facts.loops ?? [])],
  }
}
