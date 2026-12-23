import { describe, expect, test } from 'bun:test'
import { stepHostHoldFindings } from '../../src/domains/improve/selfwatch.ts'
import { HOLD_MS, holdWords, hostHold, type HostStartFault } from '../../src/kernel/host-hold.ts'

const AT = new Date('2026-12-23T20:00:00Z')
const after = (ms: number) => new Date(AT.getTime() + ms)
const fault = (project: string, ms = 0, host = 'alpha'): HostStartFault => ({
  host,
  project,
  at: after(ms),
  error: 'error: failed to download x: DNSResolveFailed',
})

describe('the hold on a step host', () => {
  test('two projects ending before the start hold it; one project twice, or two hosts, do not', () => {
    expect(hostHold([fault('p'), fault('p', 1000)], 'alpha')).toBeNull()
    expect(hostHold([fault('p'), fault('q', 1000, 'beta')], 'alpha')).toBeNull()
    expect(hostHold([fault('p'), fault('q', 1000)], 'alpha')).toMatchObject({
      since: after(1000),
      until: after(1000 + HOLD_MS),
      ends: 2,
    })
  })

  test('a failed trial holds it again and the episode keeps its start', () => {
    const hold = hostHold([fault('p'), fault('q'), fault('p', HOLD_MS)], 'alpha')
    expect(hold).toMatchObject({ since: AT, until: after(2 * HOLD_MS), ends: 3 })
  })

  test('the words change when the trial is due, not with the clock', () => {
    const hold = hostHold([fault('p'), fault('q')], 'alpha')
    if (!hold) throw new Error('no hold')
    expect(holdWords(hold, 'alpha', after(1))).toBe(holdWords(hold, 'alpha', after(HOLD_MS - 1)))
    expect(holdWords(hold, 'alpha', after(HOLD_MS))).toContain('on trial')
    expect(holdWords(hold, 'alpha', AT)).toContain('DNSResolveFailed')
  })

  test('held over 30 minutes it is one finding, its facts the same all episode', () => {
    const faults = [fault('p'), fault('q')]
    expect(stepHostHoldFindings(faults, after(30 * 60_000))).toEqual([])
    const [first] = stepHostHoldFindings(faults, after(31 * 60_000))
    const [later] = stepHostHoldFindings([...faults, fault('p', HOLD_MS)], after(50 * 60_000))
    expect(first?.subject).toBe('alpha')
    expect(later?.facts).toEqual(first?.facts ?? [])
  })
})
