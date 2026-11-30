import { expect, test } from 'bun:test'
import { createFixCommitReader } from '../../src/adapters/hygiene/fix-commits.ts'
import { parseFixSubject } from '../../src/domains/hygiene/fix-commits.ts'
import { PassStopped, withPassStop } from '../../src/kernel/pass-stop.ts'
import { ok } from '../../src/kernel/result.ts'

test('a conventional fix subject parses with or without scope and breaking mark; anything else does not', () => {
  expect(parseFixSubject('fix: a thing')).toEqual({ scope: null })
  expect(parseFixSubject('fix(ci): pin it')).toEqual({ scope: 'ci' })
  expect(parseFixSubject('fix(api)!: rename')).toEqual({ scope: 'api' })
  expect(parseFixSubject('feat: x')).toBeNull()
  expect(parseFixSubject('fixup: x')).toBeNull()
  expect(parseFixSubject('docs: fix a typo')).toBeNull()
})

test('a read the stop ended is no port error: it ends the pass, so the next boot runs it', async () => {
  const draining = new AbortController()
  draining.abort()
  const reader = createFixCommitReader({ repos: { locate: async () => ok('/tmp') } })
  const cut = await withPassStop(draining.signal, () => reader.read('any', new Date())).catch((error: unknown) => error)
  expect(cut).toBeInstanceOf(PassStopped)
})
