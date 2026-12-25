import { describe, expect, test } from 'bun:test'
import { errandVerdict } from '../../src/domains/errands/request.ts'

const errand = { doneWhen: 'probe', checkCommand: 'older', checkNeededAt: null }
const run = (exit: number | null, output = '') => ({ exit, timedOut: false, output })

describe('the verdict of a done-when', () => {
  test('exit 0 is done, 1 to 125 not yet, a missing or killed command broken, no answer unrunnable', () => {
    expect(errandVerdict(run(0), errand)).toBe('not_needed')
    expect(errandVerdict(run(1), errand)).toBe('needed')
    expect(errandVerdict(run(125), errand)).toBe('needed')
    expect(errandVerdict(run(126), errand)).toBe('broken')
    expect(errandVerdict(run(137), errand)).toBe('broken')
    expect(errandVerdict(run(0, 'sh: sysctl: command not found'), errand)).toBe('broken')
    expect(errandVerdict(run(255), errand)).toBe('unrunnable')
    expect(errandVerdict(run(null), errand)).toBe('unrunnable')
  })

  test('without one the check keeps its meaning', () => {
    expect(errandVerdict(run(0), { ...errand, doneWhen: null })).toBe('needed')
  })
})
