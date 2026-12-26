import { describe, expect, test } from 'bun:test'
import { shippedFactors } from '../src/factors.ts'
import { type Offer, offerStatus, parseOffers, shippedOffers } from '../src/offers.ts'

const at = (iso: string) => Date.parse(iso)
const entry = {
  id: 'free-reset',
  kind: 'reset',
  from: '2026-11-09T00:00:00Z',
  to: '2027-03-09T00:00:00Z',
  accounts: 'all',
  note: 'n',
  source: 's',
}
const file = (...offers: unknown[]) => JSON.stringify({ checkedAt: '2026-12-25', offers })
const list = (...offers: unknown[]): Offer[] => parseOffers(file(...offers)).list
const NOW = at('2026-12-25T12:00:00Z')
const early = (iso: string) => ({ at: at(iso), manual: true })

describe('offers.json', () => {
  test('the shipped file reads, every entry with its source', () => {
    const offers = shippedOffers()
    expect(offers.warning).toBeNull()
    expect(offers.list.length).toBeGreaterThan(0)
    for (const offer of offers.list) expect(offer.source).toContain('read ')
  })

  test('the line for a person is read where it is written, and absent where it is not', () => {
    const [said, mute] = list({ ...entry, words: 'Half until 4 January' }, { ...entry, id: 'mute' })
    expect([said?.words, mute?.words]).toEqual(['Half until 4 January', undefined])
    expect(
      offerStatus(
        [said, mute].filter((o) => o !== undefined),
        {},
        NOW,
      ).map((o) => o.words),
    ).toEqual(['Half until 4 January', null])
    expect(parseOffers(file({ ...entry, words: ' ' })).list).toEqual([])
  })

  test('a price offer runs over the times of a factor, which the forecast reads', () => {
    const factors = shippedFactors().list.map((f) => [f.from, f.to])
    for (const offer of shippedOffers().list.filter((o) => o.kind === 'price'))
      expect(factors).toContainEqual([offer.from, offer.to])
  })

  test.each([
    ['no JSON', 'x'],
    ['no checkedAt', JSON.stringify({ offers: [] })],
    ['an entry that ends before it starts', file({ ...entry, to: entry.from })],
    ['an unknown kind', file({ ...entry, kind: 'gift' })],
    ['a repeated id', file(entry, entry)],
  ])('a wrong file (%s) is no offers and a warning', (_, text) => {
    expect(parseOffers(text)).toMatchObject({ list: [], checkedAt: null, warning: expect.stringContaining('offers') })
  })
})

describe('the offers that run', () => {
  test('a running offer is listed, one that is over or not yet begun is not', () => {
    const offers = list(
      entry,
      { ...entry, id: 'over', to: '2026-12-25T11:00:00Z' },
      { ...entry, id: 'later', from: '2027-01-01T00:00:00Z' },
    )
    expect(offerStatus(offers, {}, NOW).map((o) => o.id)).toEqual(['free-reset'])
  })

  test('used on one of three: the account whose reset came early inside the offer', () => {
    const resets = {
      a: [early('2026-12-01T10:00:00Z')],
      b: [{ at: at('2026-12-01T10:00:00Z'), manual: false }],
      c: [early('2026-10-01T10:00:00Z')],
    }
    expect(offerStatus(list(entry), resets, NOW)).toMatchObject([{ used: ['a'], maybe_used: [] }])
  })

  test('maybe used: an early reset inside a second reset offer too cannot be told apart', () => {
    const offers = list(entry, { ...entry, id: 'holiday', from: '2026-12-21T00:00:00Z' })
    const resets = { a: [early('2026-12-22T10:00:00Z')], b: [early('2026-12-01T10:00:00Z')] }
    expect(offerStatus(offers, resets, NOW)).toMatchObject([
      { id: 'free-reset', used: ['b'], maybe_used: ['a'] },
      { id: 'holiday', used: [], maybe_used: ['a'] },
    ])
  })

  test("a model's reset is only ever maybe used, and makes a full reset of the same time uncertain too", () => {
    const offers = list({ ...entry, id: 'model', model: 'Fable' }, { ...entry, id: 'full' })
    const resets = { a: [early('2026-12-01T10:00:00Z')] }
    expect(offerStatus(offers, resets, NOW)).toMatchObject([
      { id: 'model', used: [], maybe_used: ['a'] },
      { id: 'full', used: [], maybe_used: ['a'] },
    ])
  })

  test('a price offer names no account', () => {
    const offers = list({ ...entry, kind: 'price' })
    expect(offerStatus(offers, { a: [early('2026-12-01T10:00:00Z')] }, NOW)).toMatchObject([
      { used: [], maybe_used: [] },
    ])
  })
})
