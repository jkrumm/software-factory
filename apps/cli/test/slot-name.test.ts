import { expect, test } from 'bun:test'
import { quickLimitMs, unnamedStep } from '../src/slot.ts'

test('an unnamed make step is named after its targets, any other program after itself', () => {
  expect(unnamedStep('make', ['check-fast'])).toBe('make check-fast')
  expect(unnamedStep('/usr/bin/make', ['-B', '-C', '/src/p', '-j', '4', 'e2e', 'CI=1'])).toBe('make e2e')
  expect(unnamedStep('make', ['lint', 'test'])).toBe('make lint+test')
  expect(unnamedStep('make', ['-j8'])).toBe('make')
  expect(unnamedStep('make', ['-sC', 'dir', '--jobs', '4', 'e2e'])).toBe('make e2e')
  expect(unnamedStep('bun', ['test'])).toBe('bun')
  expect(unnamedStep('npm', ['run', 'typecheck'])).toBe('npm typecheck')
  expect(unnamedStep('npm', ['test'])).toBe('npm test')
  expect(unnamedStep('/opt/bin/pnpm', ['run', 'check:all'])).toBe('pnpm check:all')
  expect(unnamedStep('npm', ['ci'])).toBe('npm')
})

test("a quick run is held to 2 min; the caller's limit only lowers it", () => {
  expect(quickLimitMs(undefined)).toBe(120_000)
  expect(quickLimitMs(30 * 60_000)).toBe(120_000)
  expect(quickLimitMs(300)).toBe(300)
})
