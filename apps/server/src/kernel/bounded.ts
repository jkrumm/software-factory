/**
 * `fn` over `items` with at most `limit` running at once; results in item order. After one call throws, no lane starts another
 * item, and the first throw is the one the caller sees.
 */
export async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let next = 0
  let stopped = false
  const open = () => next < items.length && !stopped
  const worker = async (): Promise<void> => {
    while (open()) {
      const i = next++
      results[i] = await fn(items[i] as T, i).catch((error: unknown) => {
        stopped = true
        throw error
      })
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}
