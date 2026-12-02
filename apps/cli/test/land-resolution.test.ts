import { describe, expect, test } from 'bun:test'
import { resolution } from '../src/land-resolution.ts'

const SIZE = 7
const merged = [
  'one',
  `${'<'.repeat(SIZE)} ours`,
  'base side',
  '='.repeat(SIZE),
  'reviewed side',
  `${'>'.repeat(SIZE)} theirs`,
  'two',
  '',
].join('\n')

describe('resolution', () => {
  test('each side, and both sides in either order, resolve a conflict', () => {
    for (const middle of ['base side\n', 'reviewed side\n', 'base side\nreviewed side\n', 'reviewed side\nbase side\n'])
      expect(resolution(merged, `one\n${middle}two\n`, SIZE)).toEqual({ conflicts: 1, ok: true })
  })

  test('text of the resolver is no resolution', () => {
    expect(resolution(merged, 'one\nsomething else\ntwo\n', SIZE).ok).toBe(false)
    expect(resolution(merged, 'one\nreviewed side\ntwo\nmore\n', SIZE).ok).toBe(false)
    expect(resolution(merged, 'one\nreviewed side\n', SIZE).ok).toBe(false)
  })

  test('a conflict that never closes matches nothing', () => {
    expect(resolution(`one\n${'<'.repeat(SIZE)} ours\nbase side\n`, 'one\n', SIZE).ok).toBe(false)
  })

  test('a clean merge has no conflicts and resolves to itself only', () => {
    expect(resolution('a\nb\n', 'a\nb\n', SIZE)).toEqual({ conflicts: 0, ok: true })
    expect(resolution('a\nb\n', 'a\nb\nc\n', SIZE).ok).toBe(false)
  })
})
