import { describe, expect, test } from 'bun:test'
import { libraryAnswer, yoursAnswer } from '../src/lib/answers.ts'

const shown = (facts: (string | null)[] | undefined) => (facts ?? []).filter((fact) => fact !== null)

describe('the first sentence of a page', () => {
  const empty = { current: [], asks: [], past: { count: 0 }, agents: { count: 0 } }
  const library = (kind: 'all' | 'agents' = 'all') => libraryAnswer(empty, { kind, product: '', newest: () => 'today' })

  test('one thing and several read as a sentence', () => {
    const one = { ...empty, current: [{ documents: [{ id: 'a', mark: 'new', minutes: 4 }] }] }
    expect(libraryAnswer(one as never, { kind: 'all', product: 'argo', newest: () => 'today' }).sentence).toBe(
      'One document of argo is new to you',
    )
  })

  test('nothing is said in words, never as a zero', () => {
    for (const sentence of [library().sentence, library('agents').sentence]) expect(sentence).toMatch(/^[^0]*$/)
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
