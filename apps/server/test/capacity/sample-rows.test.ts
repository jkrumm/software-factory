import { describe, expect, test } from 'bun:test'
import { type Held } from '../../src/kernel/refusals.ts'
import { sampleRows } from '../../src/domains/capacity/waits.ts'

const held = (project: string, first: string, all: string[] = [first]): Held => ({ project, first, all })

describe('the sample rows of the waits', () => {
  test('a drained Issue that also holds a claim is in the drain row, and in no claim count', () => {
    const rows = sampleRows(
      [
        ...Array.from({ length: 8 }, () => held('a', 'drain', ['drain', 'claim'])),
        held('b', 'doctor'),
        held('b', 'claim', ['claim']),
      ],
      false,
    )
    expect(rows.filter((row) => row.project === 'a')).toEqual([{ kind: 'drain', project: 'a', first: 8, any: 8 }])
    expect(rows.find((row) => row.kind === 'claim' && row.project === 'b')).toEqual({
      kind: 'claim',
      project: 'b',
      first: 1,
      any: 1,
    })
    expect(rows.find((row) => row.kind === 'total')).toEqual({ kind: 'total', project: '', first: 10, any: 10 })
  })
})
