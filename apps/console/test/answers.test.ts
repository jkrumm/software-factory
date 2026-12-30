import { describe, expect, test } from 'bun:test'
import { libraryAnswer, readingAnswer, yoursAnswer } from '../src/lib/answers.ts'

const shown = (facts: (string | null)[] | undefined) => (facts ?? []).filter((fact) => fact !== null)

describe('the first sentence of a page', () => {
  test('one thing and several read as a sentence', () => {
    expect(readingAnswer(4)).toBe('4 documents for you')
  })

  test('nothing is said in words, never as a zero', () => {
    const none = [atWorkAnswer(0), libraryAnswer({ current: [], asks: [] }).sentence, readingAnswer(0)]
    for (const sentence of none) expect(sentence).toMatch(/^(No|Nothing)\b[^0]*$/)
  })

  test('his list says why its figures are grey', () => {
    const head = { count: 0, sentence: 'Nothing is yours' }
    const time = () => '14:10'
    const model = { head, blindSince: null } as Parameters<typeof yoursAnswer>[0]
    expect(yoursAnswer(model, { readAt: null, time })).toMatchObject({
      sentence: 'Nothing is yours.',
      old: false,
    })
    const old = yoursAnswer(model, { readAt: 1, time })
    expect(old.old).toBe(true)
    expect(shown(old.facts)).toEqual(['Read at 14:10'])
  })
})
