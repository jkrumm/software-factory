import { describe, expect, test } from 'bun:test'
import { blockBodies, writtenText } from '../src/generated-drift.ts'

const text = 'intro\n<!-- generated:events:start (do not edit) -->\none\n<!-- generated:events:end -->\nafter\n'

describe('generated blocks', () => {
  test('only the inside of a block is not written text', () => {
    expect(writtenText(text)).toBe(writtenText(text.replace('one', 'two\nthree')))
    expect(writtenText(text)).not.toBe(writtenText(text.replace('after', 'later')))
    expect([...blockBodies(text)]).toEqual([['generated:events', 'one\n']])
  })

  test('a block never closed, or a marker inside a line, hides nothing', () => {
    const open = 'a\n<!-- kpi-table:start -->\nb\n'
    expect(writtenText(open)).toBe(open)
    const quoted = 'see `<!-- keys:start -->`\nb\n<!-- keys:end -->\n'
    expect(writtenText(quoted)).toBe(quoted)
  })
})
