import { describe, expect, test } from 'bun:test'
import { createApp } from '../../src/api/app.ts'
import type { CapacityApi } from '../../src/api/capacity.ts'
import { sharedRun } from '../../src/kernel/fresh-for.ts'
import { ok } from '../../src/kernel/result.ts'

const OWNER = 'owner-token-0123456789'

describe('PUT /slots/:id', () => {
  test("the caller's merge window claim and the slot it stands under reach the grant", async () => {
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
        body: JSON.stringify({ name: 'app check', landing: 'window', under: 'outer' }),
      }),
    )
    expect(response.status).toBe(200)
    expect(asked[0]?.landing).toBe('window')
    expect(asked[0]?.under).toBe('outer')
  })

  test("the owner's slot call leaves a kept answer standing, his other writes end it", async () => {
    const app = createApp({ tokens: { owner: OWNER }, health: { read: () => Promise.reject(new Error('unused')) } })
    let runs = 0
    const read = sharedRun(async (_key: string) => ++runs, { keepMs: 60_000 })
    const call = async (method: string, path: string) => {
      await app.handle(
        new Request(`http://localhost${path}`, { method, headers: { authorization: `Bearer ${OWNER}` } }),
      )
      // the answered write is noted after the answer is handed back
      await Bun.sleep(10)
    }
    expect(await read('needs')).toBe(1)
    await call('PUT', '/slots/a')
    await call('DELETE', '/slots/a')
    await call('POST', '/slots/a/cost')
    expect(await read('needs')).toBe(1)
    await call('POST', '/v1/issues/1/note')
    expect(await read('needs')).toBe(2)
  })
})
