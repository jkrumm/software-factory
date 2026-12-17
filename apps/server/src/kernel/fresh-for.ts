/** Bumped by `noteWrite`: an answer computed before the latest counted write is never served or kept. */
const writes = { generation: 0 }

/** The API calls this for an answered write of a person's side (`PERSON_SIDE` in `api/app.ts`): the polled screens compute their next answer after it. */
export function noteWrite(): void {
  writes.generation += 1
}

/**
 * One run per key at a time: a caller that asks while a run for its key is in flight waits for that run and gets its
 * answer. For the Console's computed screens, which several tabs and the CLI poll: while the host is loaded each answer
 * takes seconds, every poll then starts another full run on top of the running ones, and the database and the event loop
 * spend their time on copies of one read (2026-12-09: /v1/needs 33 runs in a minute, 27 s answers, `PUT /slots/:id` slow
 * beside them). With `keepMs`, a finished answer is also reused for that long per key, when `keeps` says so, and no
 * write of a person's side (`noteWrite`) has been answered since it was computed. A run that rejects rejects its waiters and is not kept.
 */
export function sharedRun<K extends string, T>(
  read: (key: K) => Promise<T>,
  options: { keepMs?: number; now?: () => number; keeps?: (key: K) => boolean } = {},
): (key: K) => Promise<T> {
  const keepMs = options.keepMs ?? 0
  const now = options.now ?? Date.now
  const keeps = options.keeps ?? (() => true)
  const running = new Map<string, { run: Promise<T>; generation: number }>()
  const kept = new Map<string, { value: T; at: number; generation: number }>()
  /** a stored answer is dropped once it is stale: the map holds the keys of the last `keepMs`, not every key ever asked */
  const keep = (key: string, value: T, generation: number) => {
    const at = now()
    for (const [other, answer] of kept) if (at - answer.at >= keepMs) kept.delete(other)
    kept.set(key, { value, at, generation })
  }
  return (key) => {
    const generation = writes.generation
    const answer = kept.get(key)
    if (answer?.generation === generation && now() - answer.at < keepMs) return Promise.resolve(answer.value)
    const shared = running.get(key)
    if (shared?.generation === generation) return shared.run
    const run: Promise<T> = read(key)
      .then((value) => {
        if (keepMs > 0 && keeps(key) && generation === writes.generation) keep(key, value, generation)
        return value
      })
      .finally(() => {
        if (running.get(key)?.run === run) running.delete(key)
      })
    running.set(key, { run, generation })
    return run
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
