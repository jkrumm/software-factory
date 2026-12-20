import { describe, expect, test } from 'bun:test'
import { applyMarksSwitch } from '../src/lib/marks-switch.ts'

/** One boot of the page on `href`, over what an earlier boot stored. */
function boot(href: string, stored: Map<string, string>) {
  const replaced: string[] = []
  const loaded: { src: string; repo: string }[] = []
  applyMarksSwitch({
    href,
    storage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => void stored.set(key, value),
      removeItem: (key) => void stored.delete(key),
    },
    replace: (path) => replaced.push(path),
    load: (script) => loaded.push(script),
  })
  return { replaced, loaded }
}

const TOOLBAR = { src: '/marks/toolbar.js', repo: 'software-factory' }

describe('the marks switch', () => {
  test('off until an address turns it on', () => {
    const stored = new Map<string, string>()
    expect(boot('https://console.example.test/work', stored)).toEqual({ replaced: [], loaded: [] })
    expect([...stored]).toEqual([])
  })

  test('marks=on is kept, leaves the address and loads the script on every boot', () => {
    const stored = new Map<string, string>()
    expect(boot('https://console.example.test/work?as=chain&marks=on#top', stored)).toEqual({
      replaced: ['/work?as=chain#top'],
      loaded: [TOOLBAR],
    })
    expect([...stored]).toEqual([['factory-marks', 'on']])
    expect(boot('https://console.example.test/', stored)).toEqual({ replaced: [], loaded: [TOOLBAR] })
  })

  test('marks=off removes it', () => {
    const stored = new Map([['factory-marks', 'on']])
    expect(boot('https://console.example.test/?marks=off', stored)).toEqual({ replaced: ['/'], loaded: [] })
    expect([...stored]).toEqual([])
  })

  test('another value changes nothing', () => {
    const stored = new Map<string, string>()
    expect(boot('https://console.example.test/?marks=1', stored)).toEqual({ replaced: [], loaded: [] })
    expect([...stored]).toEqual([])
  })
})
