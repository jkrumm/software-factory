import { expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { namedBody, NAMED_BY, NEVER_ASKED_AGAIN, REPLAYED_BY_CONTENT, replayableOf } from '../src/ask-again.ts'
import { OPERATIONS } from '../src/generated/operations.ts'

const writes = OPERATIONS.filter((op) => op.method !== 'GET')
const named = (id: string) => {
  const op = writes.find((o) => o.operationId === id)
  if (!op) throw new Error(`no write ${id}`)
  return op
}

test('every write is in exactly one table: named, replayed by content, or never asked again', () => {
  const tables = [Object.keys(NAMED_BY), [...REPLAYED_BY_CONTENT], Object.keys(NEVER_ASKED_AGAIN)]
  expect(tables.flat().toSorted()).toEqual(writes.map((op) => op.operationId).toSorted())
})

test('a named write has the body field that names it', () => {
  for (const [id, field] of Object.entries(NAMED_BY)) {
    expect([id, named(id).bodyFields.map((f) => f.name)]).toEqual([id, expect.arrayContaining([field])])
  }
})

test('docs/operations.md lists every verb that is never asked again', async () => {
  const docs = await readFile(join(import.meta.dir, '../../../docs/operations.md'), 'utf8')
  const missing = Object.keys(NEVER_ASKED_AGAIN).filter((id) => !docs.includes(`\`${id.replace('.', ' ')}\``))
  expect(missing).toEqual([])
})

test('a name is set where the caller gave none, once per invocation, and never over the caller or the contract', () => {
  const note = named('issue.note')
  const first = namedBody(note, { text: 'x' }) as { call: string }
  expect(first.call).toBeString()
  expect((namedBody(note, { text: 'x' }) as { call: string }).call).not.toBe(first.call)
  expect(namedBody(note, { text: 'x', call: 'mine' })).toEqual({ text: 'x', call: 'mine' })
  expect(namedBody(named('issue.new'), {})).toEqual({ key: expect.any(String) })
  expect(namedBody(named('session.note'), { text: 'x', id: 'mine' })).toEqual({ text: 'x', id: 'mine' })
  // required by the contract: the lead names its ship
  expect(namedBody(named('issue.ship'), { attempt: 1 })).toEqual({ attempt: 1 })
  expect(namedBody(named('issue.ask'), { question: 'q' })).toEqual({ question: 'q' })
  expect(namedBody(named('issue.answer'), { answer: 'a' })).toEqual({ answer: 'a' })
})

test("what the transport is told: a verb never asked again stays so whatever the caller's body names", () => {
  expect(replayableOf('issue.answer', { answer: 'a', call: 'c' })).toBe(false)
  expect(replayableOf('issue.ask', { question: 'q' })).toBe(true)
  expect(replayableOf('session.note', { id: 'mine' })).toBe(true)
  expect(replayableOf('issue.note', { call: 'c' })).toBeUndefined()
})
