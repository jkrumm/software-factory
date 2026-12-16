import { describe, expect, test } from 'bun:test'
import { FactoryError } from '../src/exit.ts'

const lineOf = (error: FactoryError) => JSON.parse(error.toErrorLine()) as { error: Record<string, unknown> }
const bytesOf = (text: string) => new TextEncoder().encode(text)
const head = (text: string, bytes: number) => new TextDecoder().decode(bytesOf(text).slice(0, bytes))

describe('the error line', () => {
  test('a long message and hint are cut inside the first 400 bytes, their whole text moves into details, the fix stays whole', () => {
    const message = 'm'.repeat(2000)
    const hint = 'h'.repeat(500)
    const fix = `factory issue show 7 --format json ${'f'.repeat(300)}`
    const line = new FactoryError('usage', message, { hint, fix }).toErrorLine()
    const start = head(line, 400)
    expect(start).toContain('"kind":"usage"')
    expect(start).toContain(`"message":"${'m'.repeat(167)}…"`)
    expect(start).toContain(`"hint":"${'h'.repeat(147)}…"`)
    expect(lineOf(new FactoryError('usage', message, { hint, fix })).error).toEqual({
      kind: 'usage',
      code: null,
      message: `${'m'.repeat(167)}…`,
      hint: `${'h'.repeat(147)}…`,
      fix,
      details: { message, hint },
    })
  })

  test('a caller detail named message keeps the whole text, not its own value', () => {
    const message = 'm'.repeat(300)
    const error = lineOf(new FactoryError('usage', message, { details: { message: 'x', status: 422 } }))
    expect(error.error.message).toBe(`${'m'.repeat(167)}…`)
    expect(error.error.details).toEqual({ message, status: 422 })
  })

  test('a message and hint that fit are unchanged and keep the caller details beside them', () => {
    const line = new FactoryError('usage', 'short', { hint: 'try this', details: { status: 422 } }).toErrorLine()
    expect(line).toBe(
      JSON.stringify({
        error: { kind: 'usage', code: null, message: 'short', hint: 'try this', fix: '', details: { status: 422 } },
      }),
    )
  })

  test('a multi-byte message is cut on a character boundary within 170 bytes', () => {
    const message = '€'.repeat(100)
    const error = lineOf(new FactoryError('usage', message))
    expect(error.error.message).toBe(`${'€'.repeat(55)}…`)
    expect(bytesOf(error.error.message as string).length).toBeLessThanOrEqual(170)
    expect(error.error.details).toEqual({ message })
  })
})
