import { describe, expect, test } from 'bun:test'
import {
  atWorkAnswer,
  changesAnswer,
  chatsAnswer,
  deskAnswer,
  libraryAnswer,
  lookAnswer,
  needsAnswer,
  readingAnswer,
  workAnswer,
  yoursAnswer,
} from '../src/lib/answers.ts'

const shown = (facts: (string | null)[] | undefined) => (facts ?? []).filter((fact) => fact !== null)

describe('the first sentence of a page', () => {
  test('one thing and several read as a sentence', () => {
    expect(needsAnswer({ yours: 1, intake: 0 }).sentence).toBe('1 thing needs you')
    expect(needsAnswer({ yours: 12, intake: 3 })).toEqual({
      sentence: '12 things need you',
      facts: ['3 in intake'],
    })
    expect(chatsAnswer({ threads: [{ state: 'works' }, { state: 'ended' }] })).toBe('1 chat open')
    expect(deskAnswer(1)).toBe('1 errand needs your hands')
    expect(atWorkAnswer(2)).toBe('2 agents at work')
    expect(changesAnswer(1)).toBe('1 change to the machine in the last year')
    expect(readingAnswer(4)).toBe('4 documents for you')
  })

  test('nothing is said in words, never as a zero', () => {
    const none = [
      needsAnswer({ yours: 0, intake: 0 }).sentence,
      deskAnswer(0),
      atWorkAnswer(0),
      changesAnswer(0),
      lookAnswer({ entries: [], minutes: 0 }).sentence,
      libraryAnswer({ current: [], asks: [] }).sentence,
      readingAnswer(0),
      chatsAnswer({ threads: [] }),
    ]
    for (const sentence of none) expect(sentence).toMatch(/^(No|Nothing)\b[^0]*$/)
  })

  test('a fact with nothing to say is left out', () => {
    expect(shown(needsAnswer({ yours: 2, intake: 0 }).facts)).toEqual([])
    expect(shown(lookAnswer({ entries: [{}], minutes: 0 }).facts)).toEqual([])
    expect(lookAnswer({ entries: [{}, {}], minutes: 1 }).facts).toEqual(['About 1 minute of reading'])
  })

  test('Work counts held changes as open and closed ones beside it', () => {
    const states = { held: 2, closed: 5 } as Parameters<typeof workAnswer>[0]
    expect(workAnswer(states)).toEqual({ sentence: '2 changes are open', facts: ['5 closed in the last day'] })
  })

  test('his list says why its figures are grey', () => {
    const head = { count: 0, sentence: 'Nothing is yours', here: { count: 0, sentence: 'Nothing is yours' } }
    const time = () => '14:10'
    const model = { head, blindSince: null } as Parameters<typeof yoursAnswer>[0]
    expect(yoursAnswer(model, { phone: false, readAt: null, time })).toMatchObject({
      sentence: 'Nothing is yours.',
      old: false,
    })
    const old = yoursAnswer(model, { phone: false, readAt: 1, time })
    expect(old.old).toBe(true)
    expect(shown(old.facts)).toEqual(['Read at 14:10'])
  })
})
