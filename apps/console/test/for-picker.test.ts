import { describe, expect, test } from 'bun:test'
import { forGroups, forWords, productOfRepo, stateOf, usedLast, type ForProduct } from '../src/lib/for-picker.ts'

const product = (slug: string, group: string, repos: string[] = [slug]): ForProduct => ({
  product: slug,
  name: slug.toUpperCase(),
  group,
  repos,
})
const on = [
  product('alpha', 'Tooling'),
  product('basalt', 'Apps', ['basalt-ui', 'basalt-server']),
  product('c', 'Apps'),
]
const chat = (slug: string | null, day: number) => ({ product: slug, madeAt: `2026-01-0${day}T00:00:00Z` })

describe('the "For" list', () => {
  test('used last, then the groups in the order the products came', () => {
    const used = usedLast([chat('c', 1), chat('alpha', 3), chat('c', 2), chat(null, 4)] as never, on)
    expect(used.map((one) => one.product)).toEqual(['alpha', 'c'])
    expect(forGroups(on, used, '').map((group) => group.label)).toEqual(['Used last', 'Tooling', 'Apps'])
  })

  test('a search matches a name or a repo and lists each product once', () => {
    const groups = forGroups(on, on, 'server')
    expect(groups).toEqual([{ label: 'Apps', products: on.slice(1, 2) }])
    expect(forGroups(on, on, 'nothing')).toEqual([])
  })

  test('one word of state, none where it was not read', () => {
    const row = (atWork: number | null, queued: number | null) => [{ product: 'A', atWork, queued }] as never
    expect(stateOf('A', row(3, 12))).toEqual({ words: '3 at work', atWork: true })
    expect(stateOf('A', row(0, 12))?.words).toBe('12 not started')
    expect(stateOf('A', row(0, 0))?.words).toBe('quiet')
    expect(stateOf('A', row(null, 1))).toBeNull()
    expect(stateOf('B', row(1, 1))).toBeNull()
  })

  test('the button says one name, two and more, or several', () => {
    expect(forWords(['alpha'], on)).toBe('ALPHA')
    expect(forWords(['alpha', 'basalt', 'c'], on)).toBe('ALPHA and 2 more')
    expect(forWords([], on)).toBe('Several products')
  })

  test('the product of a repo he came from', () => {
    expect(productOfRepo('basalt-server', on)).toBe('basalt')
    expect(productOfRepo('unknown', on)).toBeNull()
    expect(productOfRepo(null, on)).toBeNull()
  })
})
