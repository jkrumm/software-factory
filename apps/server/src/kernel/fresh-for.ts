/**
 * One run per key at a time: a caller that asks while a run for its key is in flight waits for that run and gets its
 * answer, and nothing is kept once it ends. For the Console's computed screens, which several tabs and the CLI poll: while
 * the host is loaded each answer takes seconds, every poll then starts another full run on top of the running ones, and
 * the database and the event loop spend their time on copies of one read (2026-12-09: /v1/needs 33 runs in a minute, 27 s
 * answers, `PUT /slots/:id` slow beside them). A run that rejects rejects its waiters; the next call starts again.
 */
export function sharedRun<K extends string, T>(read: (key: K) => Promise<T>): (key: K) => Promise<T> {
  const running = new Map<string, Promise<T>>()
  return (key) => {
    const shared = running.get(key)
    if (shared) return shared
    const run: Promise<T> = read(key).finally(() => {
      if (running.get(key) === run) running.delete(key)
    })
    running.set(key, run)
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
