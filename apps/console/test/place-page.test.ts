import { describe, expect, test } from 'bun:test'
import { machineUseFixture } from '../../../tests/e2e/machines-fixture.ts'
import { githubFixture } from '../../../tests/e2e/now-fixture.ts'
import { macbookFixture, placesFixture } from '../../../tests/e2e/places-fixture.ts'
import { fullWords, macbookView, miniChecks, placeView, readsView } from '../src/lib/place-page.ts'

const now = Date.now()

describe('one place', () => {
  test('its address is the key, and the MacBook is macbook', () => {
    expect(placeView(placesFixture(), 'mini', now)?.full).toBe('full for 5 hours of the last 24')
    expect(placeView(placesFixture(), 'macbook', now)?.isMacbook).toBe(true)
    expect(placeView(placesFixture(), 'nowhere', now)).toBeNull()
  })

  test('the hours at the limit are words', () => {
    expect(fullWords(null)).toBe('hours at the limit not read')
    expect(fullWords(0)).toBe('not full in the last 24 hours')
    expect(fullWords(12)).toBe('full for 12 minutes of the last 24')
    expect(fullWords(60)).toBe('full for 1 hour of the last 24')
  })

  test('the runs stand by product, the largest first', () => {
    const view = placeView(placesFixture(), 'mini', now)
    expect(view?.running.map((group) => group.product)).toEqual(['argo', 'basalt-ui', 'software-factory'])
    expect(view?.workRunning).toBe(1)
  })

  test("the mini's five largest checks carry their reason and their repair", () => {
    const checks = miniChecks(machineUseFixture(24))
    expect(checks.length).toBeLessThanOrEqual(5)
    expect(checks.filter((check) => check.repair !== null)).toHaveLength(1)
    expect(checks.every((check) => check.reason !== '')).toBe(true)
  })

  test("GitHub's reads go by caller, the heaviest first", () => {
    const reads = readsView({ github: githubFixture(now) } as never, now)
    expect(reads?.callers.map((c) => c.caller)).toEqual(['merge wait', 'ci ledger', 'review check'])
    expect(reads?.next).toStartWith('The next hour starts in 22 min, at ')
    expect(readsView({ github: [] } as never, now)).toBeNull()
  })

  test('the switch says what the mode does now and why, and is off for a MacBook away', () => {
    expect(macbookView(macbookFixture({ state: 'off', offered: 0, reasons: ['away'] }), now).line).toBe(
      'Automatic decides for now: it takes no work: it is not at home.',
    )
    expect(macbookView(macbookFixture({ mode: 'on' }), now).line).toBe('Switched on. It offers 4 places.')
    const away = macbookView(macbookFixture({ reachable: false, mode: null, state: null, offered: null }), now)
    expect(away).toMatchObject({ disabled: true, selected: null, line: 'Not reachable, and no answer is on record.' })
  })
})
