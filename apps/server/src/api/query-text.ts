/**
 * Elysia 1.4 reads a query value for a zod schema by its looks: one with a comma arrives as a list, one in brackets or
 * braces as parsed JSON. No query parameter here is a list or an object, so a parameter sent once is put back as the text
 * that was sent. One sent twice stays a list, which its schema refuses.
 */
export function queryAsSent({ query, request }: { query: Record<string, unknown>; request: Request }): void {
  const keys = Object.keys(query).filter((key) => typeof query[key] !== 'string')
  if (keys.length === 0) return
  const sent = new URL(request.url).searchParams
  for (const key of keys) {
    const [value, ...more] = sent.getAll(key)
    if (value !== undefined && more.length === 0) query[key] = value
  }
}
