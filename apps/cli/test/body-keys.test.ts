import { describe, expect, test } from 'bun:test'
import { unknownBodyKeys } from '../src/body-schema.ts'
import { OPERATIONS } from '../src/generated/operations.ts'

const operation = (operationId: string) => {
  const op = OPERATIONS.find((one) => one.operationId === operationId)
  if (!op) throw new Error(`no operation ${operationId}`)
  return op
}

describe('unknownBodyKeys', () => {
  test('a body key the contract does not name is reported; the contract keys are not', () => {
    const ship = operation('issue.ship')
    expect(unknownBodyKeys(ship, { attempt: 1, call: 'ship-1', met: 'tests pass' })).toEqual(['met'])
    expect(unknownBodyKeys(ship, { attempt: 1, call: 'ship-1', acceptance: ['met: tests pass'] })).toEqual([])
  })

  test('a body that is not an object reports nothing', () => {
    expect(unknownBodyKeys(operation('issue.ship'), 'text')).toEqual([])
  })
})
