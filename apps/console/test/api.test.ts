import { describe, expect, test } from 'bun:test'
import { ApiError } from '../src/lib/api.ts'

describe('ApiError', () => {
  test('a refusal with a body throws the sentence the API said', () => {
    const error = new ApiError(409, '/v1/artifacts/a/verdict', 'This revision is closed.')
    expect(error.message).toBe('This revision is closed.')
    expect(error.status).toBe(409)
    expect(error.path).toBe('/v1/artifacts/a/verdict')
    expect(error.detail).toBe('This revision is closed.')
  })

  test('an answer without a body keeps the path and status', () => {
    const error = new ApiError(502, '/v1/x')
    expect(error.message).toBe('/v1/x answered 502')
    expect(error.detail).toBeNull()
  })
})
