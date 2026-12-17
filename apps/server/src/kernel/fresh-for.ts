/**
 * One run per key at a time: a caller that asks while a run for its key is in flight waits for that run and gets its
 * answer. For the Console's computed screens, which several tabs and the CLI poll: while the host is loaded each answer
 * takes seconds, every poll then starts another full run on top of the running ones, and the database and the event loop
 * spend their time on copies of one read (2026-12-09: /v1/needs 33 runs in a minute, 27 s answers, `PUT /slots/:id` slow
 * beside them). With `keepMs`, a finished answer is also reused for that long per key (2026-12-17: /v1/needs, /v1/friction
 * and /v1/pulse polled every few seconds, each poll after the last one's run ended started a new one). A run that rejects
 * rejects its waiters and is not kept; the next call starts again.
 */
export function sharedRun<K extends string, T>(
  read: (key: K) => Promise<T>,
  options: { keepMs?: number; now?: () => number; keeps?: (key: K) => boolean } = {},
): ((key: K) => Promise<T>) & { clear: () => void } {
  const keepMs = options.keepMs ?? 0
  const now = options.now ?? Date.now
  const keeps = options.keeps ?? (() => true)
  const running = new Map<string, Promise<T>>()
  const kept = new Map<string, { value: T; at: number }>()
  /** a stored answer is dropped once it is stale: the map holds the keys of the last `keepMs`, not every key ever asked */
  const keep = (key: string, value: T) => {
    const at = now()
    for (const [other, answer] of kept) if (at - answer.at >= keepMs) kept.delete(other)
    kept.set(key, { value, at })
  }
  let generation = 0
  const ask = (key: K): Promise<T> => {
    const answer = kept.get(key)
    if (answer && now() - answer.at < keepMs) return Promise.resolve(answer.value)
    const shared = running.get(key)
    if (shared) return shared
    const started = generation
    const run: Promise<T> = read(key)
      .then((value) => {
        if (keepMs > 0 && keeps(key) && started === generation) keep(key, value)
        return value
      })
      .finally(() => {
        if (running.get(key) === run) running.delete(key)
      })
    running.set(key, run)
    return run
  }
  /** a write has landed: no answer computed before it is served, joined or kept */
  const clear = () => {
    generation += 1
    kept.clear()
    running.clear()
  }
  return Object.assign(ask, { clear })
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
