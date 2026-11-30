import { expect, test } from 'bun:test'
import { checkLine } from '../../src/read/issue-history.ts'

const at = new Date('2026-01-01T00:00:00Z')
const line = (checks: unknown) => checkLine({ at, outcome: 'green', checks })
const verify = { name: 'make verify', ok: true, detail: 'exit 0' }
const old = { name: 'make drift', ok: false, inherited: true, detail: 'exit 2' }

test('a run whose CI was not read says so and is flagged, marked or stored before the mark', () => {
  for (const ci of [
    { name: 'ci', ok: true, unread: true, detail: 'CI was not read: no token' },
    { name: 'ci', ok: true, detail: 'no CI run found for abcdef0' },
  ]) {
    expect(line([verify, ci])).toMatchObject({ summary: '1 checks passed; CI not read.', ciUnread: true })
    expect(line([ci])).toMatchObject({ summary: 'CI not read.', ciUnread: true })
    expect(line([verify, old, ci]).summary).toBe(
      '1 checks passed; CI not read; make drift failed the same way before the ship and is not counted.',
    )
    expect(line([{ ...verify, ok: false, detail: 'exit 2' }, ci]).summary).toBe('make verify: exit 2; CI not read')
  }
})

test('a run that read CI, or has none, is as before', () => {
  const green = line([verify, { name: 'ci', ok: true, detail: 'CI green for abcdef0' }])
  expect(green.summary).toBe('All 2 checks passed.')
  expect(green.ciUnread).toBeUndefined()
  expect(line([verify, old]).summary).toBe(
    '1 checks passed; make drift failed the same way before the ship and is not counted.',
  )
})
