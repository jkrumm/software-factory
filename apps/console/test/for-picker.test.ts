import { describe, expect, test } from 'bun:test'
import {
  forGroups,
  forWords,
  newChoice,
  productOfRepo,
  stateOf,
  usedLast,
  type ForProduct,
} from '../src/lib/for-picker.ts'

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

describe('the "For" list', () => {
  test('used last, then the groups in the order the products came', () => {
    const used = usedLast(['alpha', 'gone', 'c'], on)
    expect(used.map((one) => one.product)).toEqual(['alpha', 'c'])
    expect(forGroups(on, used, '').map((group) => group.label)).toEqual([
      '',
      'Used last',
      'Tooling',
      'Apps',
      'New product',
    ])
  })

  test('a search matches a name or a repo and lists each product once', () => {
    const groups = forGroups(on, on, 'server')
    expect(groups[0]).toEqual({ label: 'Apps', products: on.slice(1, 2) })
    expect(groups.map((group) => group.label)).toEqual(['Apps', 'New product'])
  })

  test('a name nobody has is offered as a new product, a taken one or no name is not', () => {
    const rows = (query: string, fresh: string[] = []) =>
      forGroups(on, [], query, fresh).flatMap((group) => group.products.map((one) => one.name))
    expect(rows('Garden')).toEqual(['New: Garden'])
    expect(rows('basalt-ui')).toEqual(['BASALT'])
    // a name the server would refuse as taken finds its product instead
    expect(rows('basalt_ui')).toEqual(['BASALT'])
    expect(rows('alpha.')).toEqual(['ALPHA'])
    expect(rows('a/b')).toEqual([])
    expect(rows('').at(-1)).toBe('A new product…')
    expect(rows('garden', ['Garden'])).toEqual(['Garden'])
    expect(forWords([newChoice('Garden')], on)).toBe('New: Garden')
  })

  test('one word of state, none where it was not read', () => {
    const row = (atWork: number | null, queued: number | null) => [{ product: 'A', atWork, queued }] as never
    expect(stateOf('A', row(3, 12))).toEqual({ words: '3 at work', atWork: true })
    expect(stateOf('A', row(0, 12))?.words).toBe('12 queued')
    expect(stateOf('A', row(0, 0))?.words).toBe('quiet')
    expect(stateOf('A', row(null, 1))).toBeNull()
    expect(stateOf('B', row(1, 1))).toBeNull()
  })

  test('the button says one name, two and more, or "Just talk"', () => {
    expect(forWords(['alpha'], on)).toBe('ALPHA')
    expect(forWords(['alpha', 'x'], on)).toBe('ALPHA, x')
    expect(forWords(['alpha', 'x', 'y', 'z'], on)).toBe('ALPHA, x and 2 more')
    expect(forWords([], on)).toBe('Just talk')
  })

  test('the product of a repo he came from', () => {
    expect(productOfRepo('basalt-server', on)).toBe('basalt')
    expect(productOfRepo('unknown', on)).toBeNull()
    expect(productOfRepo(null, on)).toBeNull()
  })
})
