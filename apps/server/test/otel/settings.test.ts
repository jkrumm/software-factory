import { describe, expect, test } from 'bun:test'
import { loadOtelEnv } from '../../src/adapters/otel/settings.ts'

describe('settings', () => {
  test('defaults, a trailing slash dropped, and a bad value named', () => {
    expect(loadOtelEnv({})).toEqual({ endpoint: null, everyMs: 60_000 })
    expect(loadOtelEnv({ FACTORY_OTEL_ENDPOINT: 'https://otel.example//' }).endpoint).toBe('https://otel.example')
    expect(() => loadOtelEnv({ FACTORY_OTEL_EVERY_MS: '10' })).toThrow('FACTORY_OTEL_EVERY_MS')
  })
})
