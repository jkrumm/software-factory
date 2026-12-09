import { describe, expect, test } from 'bun:test'
import { connectionView } from '../src/lib/connection-view.ts'

describe('the connection the header shows', () => {
  const base = { live: true, offline: false, restarting: false, lastEventAt: 1, newestDataAt: 2 }

  test('is live on an open stream, polling without one and offline without a network', () => {
    const at = (over: Partial<typeof base>) => connectionView({ ...base, ...over } as never)
    expect(at({}).state).toBe('live')
    expect(at({ live: false }).state).toBe('polling')
    expect(at({ offline: true }).state).toBe('offline')
    expect(at({ live: false, restarting: true }).stream).toBe('retrying')
  })
})
