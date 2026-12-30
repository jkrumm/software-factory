import { describe, expect, test } from 'bun:test'
import * as z from 'zod'
import { ACT_WORDS } from '@software-factory/contract'
import { createApp, OPENAPI_PATH } from '../src/api/app.ts'
import { ruleFor } from '../src/api/policy.ts'
import { isNoAct } from '../src/api/thread-acts.ts'
import { LANDED_ACT } from '../src/kernel/filing-acts.ts'
import { JOIN_ACT } from '../src/domains/threads/thread.ts'

const TOKENS = { owner: 'owner-token-0123456789' }
const app = createApp({
  tokens: TOKENS,
  docs: true,
  health: { read: () => Promise.reject(new Error('unused')) },
  log: () => {},
})

const Operation = z.object({ operationId: z.string().optional() })
const Document = z.object({ paths: z.record(z.string(), z.record(z.string(), z.unknown())) })

/** The names acts are stored under: of every write route a chat may call that stores one, and what else the server stores. */
async function acts(): Promise<string[]> {
  const response = await app.handle(new Request(`http://localhost${OPENAPI_PATH}`))
  const found = Object.entries(Document.parse(await response.json()).paths).flatMap(([path, item]) =>
    Object.entries(item).flatMap(([method, operation]) => {
      const route = path.replace(/\{([^}]+)\}/g, ':$1')
      const verb = method.toUpperCase()
      const callers = ruleFor(verb, route)?.callers
      if (verb === 'GET' || !Array.isArray(callers) || !callers.includes('thread') || isNoAct(route)) return []
      const id = Operation.parse(operation).operationId ?? `${verb} ${route}`
      // one route pauses and runs a queue, and the act says which (`api/thread-acts.ts`)
      return id === 'queue.set' ? ['queue.pause', 'queue.run'] : [id]
    }),
  )
  return [...found, 'queue.run', 'queue.pause', JOIN_ACT, LANDED_ACT]
}

describe('the words of the acts', () => {
  test('name every write a chat may make', async () => {
    const all = await acts()
    expect(all.length).toBeGreaterThan(20)
    expect(all.filter((act) => ACT_WORDS[act] === undefined)).toEqual([])
  })
})
