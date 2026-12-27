import { describe, expect, test } from 'bun:test'
import * as z from 'zod'
import { createApp } from '../src/api/app.ts'

const TOKEN = 'owner-token-0123456789'
const app = createApp({
  tokens: { owner: TOKEN },
  health: { read: () => Promise.reject(new Error('unused')) },
  log: () => {},
})

const Refused = z.object({ details: z.object({ fields: z.array(z.string()) }).optional() })

/** The fields the server refused in a request whose one query parameter is `value`. */
async function refused(path: string, key: string, value: string): Promise<string[]> {
  const url = `http://localhost${path}?${new URLSearchParams({ [key]: value }).toString()}`
  const response = await app.handle(new Request(url, { headers: { authorization: `Bearer ${TOKEN}` } }))
  if (response.status !== 422) return []
  return Refused.parse(await response.json()).details?.fields ?? []
}

/** Every (route, query parameter) that takes text with no comma, read from the routes' own schemas. */
const parameters = app.routes.flatMap((route) => {
  const schema: unknown = route.hooks?.query
  if (route.method !== 'GET' || !(schema instanceof z.ZodObject)) return []
  const path = route.path.replace(/:[^/]+/g, '1')
  return Object.entries(schema.shape as Record<string, z.ZodType>).map(([key, field]) => ({ path, key, field }))
})

describe('a query value', () => {
  test('over HTTP, no parameter that takes text refuses it for a comma, brackets or braces', async () => {
    const texts = ['words, more words', '[words]', '{"words":1}']
    const failures: string[] = []
    let asked = 0
    for (const { path, key, field } of parameters) {
      for (const text of texts) {
        if (!field.safeParse(text).success) continue
        asked += 1
        if ((await refused(path, key, text)).includes(key)) failures.push(`${path} ${key}=${text}`)
      }
    }
    expect(asked).toBeGreaterThan(50)
    expect(failures).toEqual([])
  })

  test('sent twice stays refused', async () => {
    const url = 'http://localhost/v1/artifacts/search?q=one&q=two'
    const response = await app.handle(new Request(url, { headers: { authorization: `Bearer ${TOKEN}` } }))
    expect(response.status).toBe(422)
  })
})
