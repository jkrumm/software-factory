/** One call at a time per key, in the order they were asked; a failed one holds up none after it. */
export function serialized() {
  const tails = new Map<string, Promise<unknown>>()
  const run = <T>(key: string, step: () => Promise<T>): Promise<T> => {
    const next = (tails.get(key) ?? Promise.resolve()).then(step, step)
    const tail = next.then(
      () => undefined,
      () => undefined,
    )
    tails.set(key, tail)
    void tail.then(() => tails.get(key) === tail && tails.delete(key))
    return next
  }
  return Object.assign(run, { busy: (key: string): boolean => tails.has(key) })
}
