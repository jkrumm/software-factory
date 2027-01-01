import { changeGroup, type ChangeGroup } from '@software-factory/contract'
import { noteAnswer, ofThisRequest, outsideRequest, reportLine, requestPart } from './telemetry.ts'
import { ReadAbandoned, type Turns } from './turns.ts'

/** Bumped by `noteWrite`: an answer computed before the latest counted write is never served or kept. */
const writes = { generation: 0 }

/** The API calls this for an answered write of a person's side (`PERSON_SIDE` in `api/app.ts`): the polled screens compute their next answer after it. */
export function noteWrite(): void {
  writes.generation += 1
}

export const writeGeneration = (): number => writes.generation

/** Counted apart from the writes: the stored readings follow a person's write alone, and a change is too often for them. */
const changes = { heard: 0, generation: 0 }

/** How many streamed cursors are remembered: a page that reconnects hears again what others heard, and that drops nothing. */
const CURSORS_KEPT = 5_000
/** What the change stream said, counted for each group; `unknown` is a change no table names, `all` every one. */
const streamed = {
  newest: 0,
  all: 0,
  unknown: 0,
  groups: new Map<ChangeGroup, number>(),
  cursors: new Set<string>(),
}
const generationNow = (): number => writes.generation + changes.generation + streamed.all
const generationOfGroups =
  (groups: readonly ChangeGroup[]): (() => number) =>
  () =>
    groups.reduce(
      (sum, group) => sum + (streamed.groups.get(group) ?? 0),
      writes.generation + changes.generation + streamed.unknown,
    )

/**
 * The change stream calls this for each change before a page hears of it: only the answers the change can alter are
 * outdated (`movedBy`). Once per cursor, and never by comparing cursors or times: a change can commit behind a later one.
 */
export function noteStreamed(change: { cursor: string; kind: string; subject: string | null; at: string }): void {
  if (streamed.cursors.has(change.cursor)) return
  streamed.cursors.add(change.cursor)
  if (streamed.cursors.size > CURSORS_KEPT) {
    const [oldest] = streamed.cursors
    if (oldest !== undefined) streamed.cursors.delete(oldest)
  }
  const group = changeGroup(change.kind, change.subject)
  if (group) streamed.groups.set(group, (streamed.groups.get(group) ?? 0) + 1)
  else streamed.unknown += 1
  streamed.all += 1
  streamed.newest = Math.max(streamed.newest, Date.parse(change.at))
}

/**
 * A page that follows the change stream names the newest change it was told of (`x-factory-since`, the change's own
 * time). One newer than any named before outdates the shared answers as a write does: the change was committed before the page heard of it, so
 * every answer computed from now on holds it, and none from before is served. A time far ahead of the clock is not believed.
 * One the stream of this process already told of (`noteStreamed`) outdated what it moves then, and does nothing here.
 */
export function noteChange(at: number, now: number = Date.now()): void {
  if (!(at > Math.max(changes.heard, streamed.newest)) || at > now + 60_000) return
  changes.heard = at
  changes.generation += 1
}

/**
 * One run per key at a time: a caller that asks while a run for its key is in flight waits for that run and gets its
 * answer. For the Console's computed screens, which several tabs and the CLI poll: while the host is loaded each answer
 * takes seconds, every poll then starts another full run on top of the running ones, and the database and the event loop
 * spend their time on copies of one read (2026-12-09: /v1/needs 33 runs in a minute, 27 s answers, `PUT /slots/:id` slow
 * beside them). With `keepMs`, a finished answer is also reused for that long per key, when `keeps` says so, and no
 * write of a person's side (`noteWrite`) has been answered since it was computed. A run that rejects rejects its waiters and is not kept.
 * With `staleMs` (at least `keepMs`), a kept answer older than `keepMs` and younger than `staleMs` is still served at once and one
 * background run replaces it: a poll never waits for the run that its own age started (2026-12-17: the first poll after each
 * 30 s keep waited 3 to 14 s on the full run and those waiters were the slow answers of the route p95).
 * With `line`, a run waits for its turn there, and a repeat joins the run in flight whatever was written since it began: a
 * pile of one read is what the line is for.
 * A caller that passes its `AbortSignal` can leave: once the last one has, a waiting run never starts and `signal`, which
 * `read` was given, aborts. A caller without a signal never leaves.
 */
export function sharedRun<K extends string, T>(
  read: (key: K, signal: AbortSignal) => Promise<T>,
  options: {
    keepMs?: number
    staleMs?: number
    now?: () => number
    keeps?: (key: K) => boolean
    line?: Turns
    /** only a person's write outdates a kept answer; a change the stream told of does not (it is at most `staleMs` behind) */
    afterWritesOnly?: boolean
    /** of the changes the stream told of, only these outdate a kept answer, and one of an unknown kind; absent, every one does */
    movedBy?: readonly ChangeGroup[]
  } = {},
): (key: K, caller?: AbortSignal) => Promise<T> {
  const keepMs = options.keepMs ?? 0
  const staleMs = Math.max(options.staleMs ?? keepMs, keepMs)
  const now = options.now ?? Date.now
  const keeps = options.keeps ?? (() => true)
  const { line } = options
  const generationOf = options.afterWritesOnly
    ? writeGeneration
    : options.movedBy
      ? generationOfGroups(options.movedBy)
      : generationNow
  interface Run {
    run: Promise<T>
    generation: number
    /** who waits for it; at 0 it is stopped */
    callers: number
    stop: AbortController
  }
  const running = new Map<string, Run>()
  const kept = new Map<string, { value: T; at: number; generation: number }>()
  /** a stored answer is dropped once it is too stale to serve: the map holds the keys of the last `staleMs`, not every key ever asked */
  const keep = (key: string, value: T, generation: number) => {
    const at = now()
    for (const [other, answer] of kept) if (at - answer.at >= staleMs) kept.delete(other)
    kept.set(key, { value, at, generation })
  }
  const start = (key: K, generation: number): Run => {
    const stop = new AbortController()
    const work = ofThisRequest(() => read(key, stop.signal))
    const run: Promise<T> = (line ? line.take(work, stop.signal) : work())
      .then((value) => {
        if (keepMs > 0 && keeps(key) && generation === generationOf()) keep(key, value, generation)
        return value
      })
      .finally(() => {
        if (running.get(key)?.run === run) running.delete(key)
      })
    const started = { run, generation, callers: 0, stop }
    running.set(key, started)
    return started
  }
  const join = (key: K, joined: Run, caller: AbortSignal | undefined): Promise<T> => {
    joined.callers += 1
    if (!caller) return joined.run
    return new Promise<T>((resolve, reject) => {
      const leave = () => {
        joined.callers -= 1
        if (joined.callers === 0) {
          // the next ask starts anew: it must not join a run that is being stopped
          if (running.get(key) === joined) running.delete(key)
          joined.stop.abort(new ReadAbandoned())
        }
        reject(new ReadAbandoned())
      }
      caller.addEventListener('abort', leave, { once: true })
      void joined.run.then(resolve, reject).finally(() => caller.removeEventListener('abort', leave))
    })
  }
  return (key, caller) => {
    if (caller?.aborted) return Promise.reject(new ReadAbandoned())
    const generation = generationOf()
    const answer = kept.get(key)
    if (answer?.generation === generation) {
      const age = now() - answer.at
      if (age < staleMs) {
        noteAnswer('kept')
        if (age >= keepMs && running.get(key)?.generation !== generation)
          outsideRequest(() => join(key, start(key, generation), undefined)).catch((error: unknown) =>
            reportLine(
              'warn',
              `background refresh failed, the kept answer is served: ${String(error)}`,
              'read.refresh_failed',
            ),
          )
        return Promise.resolve(answer.value)
      }
    }
    noteAnswer('computed')
    const shared = running.get(key)
    const joins = shared !== undefined && (line !== undefined || shared.generation === generation)
    if (!joins) return join(key, start(key, generation), caller)
    // the parts of a run are recorded on the request that started it: a joiner says it waited for one
    return requestPart('wait.shared_run', () => join(key, shared, caller))
  }
}

/**
 * Wraps an async read so concurrent callers share one run and a finished answer is reused for `ttlMs`. For a read that
 * costs far more than the answer changes (the capacity queue view spawns `sysctl` several times and opens a unit of
 * work, and every read route asked for it on every request). A run that rejects is not kept: the next call tries again.
 */
export function freshFor<T>(ttlMs: number, read: () => Promise<T>, now: () => number = Date.now): () => Promise<T> {
  let running: Promise<T> | null = null
  let kept: { value: T; at: number } | null = null
  return () => {
    if (kept && now() - kept.at < ttlMs) return Promise.resolve(kept.value)
    if (running) return running
    const run: Promise<T> = read()
      .then((value) => {
        kept = { value, at: now() }
        return value
      })
      .finally(() => {
        if (running === run) running = null
      })
    running = run
    return run
  }
}
