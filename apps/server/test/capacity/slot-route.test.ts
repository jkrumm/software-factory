import { describe, expect, test } from 'bun:test'
import { createApp } from '../../src/api/app.ts'
import type { CapacityApi } from '../../src/api/capacity.ts'
import { ok } from '../../src/kernel/result.ts'

const OWNER = 'owner-token-0123456789'

describe('PUT /slots/:id', () => {
  test("the caller's merge window claim reaches the grant", async () => {
    const asked: Parameters<CapacityApi['touchSlot']>[0][] = []
    const capacity = {
      touchSlot: async (input: Parameters<CapacityApi['touchSlot']>[0]) => {
        asked.push(input)
        const view = { id: input.id, name: input.name, granted: true, slot: 1, leaseMs: 30_000, ahead: 0 }
        return ok({ ...view, runMs: 60_000, why: null, host: 'mini', remote: null })
      },
    } as unknown as CapacityApi
    const app = createApp({
      tokens: { owner: OWNER },
      health: { read: () => Promise.reject(new Error('unused')) },
      capacity,
    })
    const response = await app.handle(
      new Request('http://localhost/slots/a', {
        method: 'PUT',
        headers: { authorization: `Bearer ${OWNER}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'app check', landing: 'window' }),
      }),
    )
    expect(response.status).toBe(200)
    expect(asked[0]?.landing).toBe('window')
  })
})
