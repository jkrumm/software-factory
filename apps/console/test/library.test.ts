import { describe, expect, test } from 'bun:test'
import { newDocuments, plainDays, plainSentence, shelvesOf, stopWords, titleIn } from '../src/lib/library.ts'

describe('the Library page words', () => {
  test('a record line shows no sentence', () => {
    for (const line of [
      'Window: 2026-12-18 02:38 to 2026-12-25 02:38 (+01:00), the 7 days after.',
      'The window runs from 2026-12-07T17:55:17Z on.',
      'Screenshots from the production build of head 8a15921.',
      '25 December 2026. Source: affaan-m/ECC at 88e768f, 330 skills.',
      'argo · planning sitting of 2026-12-23 · 67 rows in 7 repos',
      'Probe: one broken copy of a guard.',
    ])
      expect(plainSentence(line)).toBe('')
  })

  test('a sentence stays, its ISO days said as words', () => {
    expect(plainSentence('The loop ran from 2026-12-23 to 2026-12-24.')).toBe('The loop ran from 23 Dec to 24 Dec.')
    expect(plainSentence('Six minutes to read, longer if you play.')).toBe('Six minutes to read, longer if you play.')
    expect(plainDays('build 1234567 of 2026-13-01')).toBe('build 1234567 of 2026-13-01')
  })

  test('the new documents are counted once, what changed or was read is not', () => {
    const one = (id: string, mark: 'new' | 'changed' | null) => ({ id, mark }) as never
    const plan = (...documents: never[]) => ({ documents }) as never
    expect(
      newDocuments({
        current: [plan(one('a', 'new'), one('b', 'changed')), plan(one('c', null))],
        asks: [one('a', 'new'), one('d', 'new')],
      }),
    ).toBe(2)
  })

  test('a title under its plan drops the plan', () => {
    expect(titleIn('Plan: Mail: three looks', 'Mail')).toBe('Three looks')
  })
})

describe('the Documents shelves', () => {
  const one = (id: string, mark: 'new' | null = null, at = '2026-12-01T00:00:00Z') =>
    ({ id, mark, at, format: 'markdown', kind: 'report' }) as never
  const plan = (name: string, documents: never[], state = 'building') =>
    ({ plan: name, name, state, documents }) as never

  test('a document stands once: new to him first, then under its plan', () => {
    const shelves = shelvesOf({ current: [plan('a', [one('new', 'new'), one('old')])], asks: [] }, 'all')
    expect(shelves.fresh.map((d) => d.id)).toEqual(['new'])
    expect(shelves.plans.flatMap((g) => g.documents.map((d) => d.id))).toEqual(['old'])
  })

  test('where he stopped is said as read, a heading or minutes', () => {
    expect(stopWords(null, 16)).toBeNull()
    expect(stopWords({ at: 'Only you can try', part: 1 }, 16)).toBe('read')
    expect(stopWords({ at: 'Only you can try', part: 0.4 }, 16)).toBe('at "Only you can try"')
    expect(stopWords({ at: null, part: 0.375 }, 16)).toBe('6 of 16 min')
  })
})
