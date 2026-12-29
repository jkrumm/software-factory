import { describe, expect, test } from 'bun:test'
import { ApiError, READ_ONLY_WORDS, refusalWords } from '../src/lib/api.ts'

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

describe('refusalWords', () => {
  test('a 401 that names FACTORY_TOKEN is said as what the person can do', () => {
    const words = refusalWords(401, 'a bearer token is required: set FACTORY_TOKEN')
    expect(words).toBe(READ_ONLY_WORDS)
    expect(words).not.toContain('FACTORY_TOKEN')
  })

  test('no toast the Console shows names FACTORY_TOKEN for a 401 without a body', () => {
    expect(refusalWords(401, null)).toBeNull()
  })

  test('any other refusal keeps the sentence the API said', () => {
    expect(refusalWords(403, 'the member token may not use POST /v1/issues')).toBe(
      'the member token may not use POST /v1/issues',
    )
    expect(refusalWords(409, 'This revision is closed.')).toBe('This revision is closed.')
    expect(refusalWords(401, 'the session has ended')).toBe('the session has ended')
  })
})
