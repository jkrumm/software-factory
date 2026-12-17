import { describe, expect, test } from 'bun:test'
import { irisPinPort } from '../../src/adapters/iris/iris.ts'

describe('the Iris pin port', () => {
  test('PUTs the card under its key with the bearer token, and reads a refusal as refused', async () => {
    const seen: { method: string; path: string; auth: string | null; title: unknown }[] = []
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as { title: unknown }
        seen.push({
          method: request.method,
          path: new URL(request.url).pathname,
          auth: request.headers.get('authorization'),
          title: body.title,
        })
        return seen.length === 1
          ? Response.json({ key: 'factory' }, { status: 201 })
          : Response.json({ message: 'bad' }, { status: 400 })
      },
    })
    try {
      const token = 'a'.repeat(40)
      const port = irisPinPort({ url: `http://127.0.0.1:${server.port}`, token })
      const pin = {
        title: 'Factory',
        from: 'factory',
        content: { type: 'callout', tone: 'info', body: 'x' },
        staleAfter: 900,
      }
      const first = await port.put('factory', pin)
      expect(first.ok).toBe(true)
      expect(seen[0]).toEqual({ method: 'PUT', path: '/v1/pins/factory', auth: `Bearer ${token}`, title: 'Factory' })
      const second = await port.put('factory', pin)
      expect(second.ok).toBe(false)
      if (!second.ok) expect(second.error.kind).toBe('refused')
    } finally {
      void server.stop(true)
    }
  })
})
