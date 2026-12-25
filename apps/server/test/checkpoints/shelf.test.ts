import { describe, expect, test } from 'bun:test'
import { sentenceOf } from '../../src/domains/checkpoints/search.ts'
import { isDocument, kindOf, minutesOf, type ShelfDocument, shelve } from '../../src/domains/checkpoints/shelf.ts'

const NOW = new Date('2026-12-25T12:00:00Z')
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000)

const doc = (id: string, over: Partial<ShelfDocument> = {}): ShelfDocument => ({
  id,
  kind: 'study',
  writtenAt: daysAgo(3),
  touchedAt: daysAgo(3),
  plans: [],
  held: false,
  ...over,
})

const placed = (documents: ShelfDocument[], plans: Record<string, Date | null> = {}) =>
  Object.fromEntries(
    shelve(documents, new Map(Object.entries(plans).map(([plan, overSince]) => [plan, { overSince }])), NOW),
  )

describe('past by rule', () => {
  test('its plan is over for 14 days, not for 13', () => {
    const documents = [doc('a', { plans: ['app/done'] }), doc('b', { plans: ['app/just'] })]
    expect(placed(documents, { 'app/done': daysAgo(14), 'app/just': daysAgo(13) })).toEqual({
      a: [],
      b: ['app/just'],
    })
  })

  test('a newer document of the same kind stands at the same plan', () => {
    const at = { plans: ['app/see'] }
    expect(
      placed([doc('old', { ...at, writtenAt: daysAgo(9) }), doc('new', at), doc('other', { ...at, kind: 'record' })], {
        'app/see': null,
      }),
    ).toEqual({ old: [], new: ['app/see'], other: ['app/see'] })
  })

  test('no plan and not touched for 14 days', () => {
    expect(placed([doc('a', { touchedAt: daysAgo(14) }), doc('b', { touchedAt: daysAgo(13) })])).toEqual({
      a: [],
      b: [null],
    })
  })

  test('two plans: it stays under the one where nothing replaced it and that is not long over', () => {
    const documents = [
      doc('both', { plans: ['app/one', 'app/two'], writtenAt: daysAgo(9) }),
      doc('newer', { plans: ['app/one'] }),
    ]
    expect(placed(documents, { 'app/one': null, 'app/two': null })).toMatchObject({ both: ['app/two'] })
    expect(placed(documents, { 'app/one': null, 'app/two': daysAgo(20) })).toMatchObject({ both: [] })
  })

  test('a held document is never past', () => {
    const documents = [
      doc('loose', { held: true, touchedAt: daysAgo(90) }),
      doc('over', { held: true, plans: ['app/done'] }),
    ]
    expect(placed(documents, { 'app/done': daysAgo(90) })).toEqual({ loose: [null], over: ['app/done'] })
  })
})

describe('what is a document, and what a list says of it', () => {
  const report = { kind: 'report', title: 'Final shots', issueId: 'issue_1', asked: false, ownerCommented: false }

  test('specs, decisions and the evidence of an Issue are none', () => {
    expect(isDocument({ ...report, collected: false })).toBe(false)
    expect(isDocument({ ...report, kind: 'spec', issueId: null, collected: false })).toBe(false)
    expect(isDocument({ ...report, kind: 'decision', collected: false })).toBe(false)
    for (const held of [{ issueId: null }, { asked: true }, { ownerCommented: true }, { title: 'Research: a UPS' }]) {
      expect(isDocument({ ...report, ...held, collected: false })).toBe(true)
    }
    expect(isDocument({ ...report, collected: true })).toBe(true)
  })

  test('its kind by title, and what asks is a choice', () => {
    const kind = (title: string, asked = false) => kindOf({ kind: 'report', title, asked })
    expect(kind('Plan: Draw, a drawing workspace')).toBe('plan')
    expect(kind('Lens U09 · Mail')).toBe('study')
    expect(kind('Issue page: final shots at 1800 and 390')).toBe('pictures')
    expect(kind('Design loop: the plan (seven decisions are yours)')).toBe('choice')
    expect(kind('Weekly retro', true)).toBe('choice')
    expect(kind('Away trial, two days')).toBe('record')
  })

  test('minutes are words over 220, at least 1', () => {
    expect([minutesOf(0), minutesOf(220), minutesOf(1100)]).toEqual([1, 1, 5])
  })

  test('the first sentence is the first paragraph after the title, at most 160 characters', () => {
    expect(sentenceOf('# Title\n\n## Part\n\n|a|\n|-|\n\nThe **first** words.\n\nMore.', 'markdown')).toBe(
      'The first words.',
    )
    expect(sentenceOf('<p>Before</p><h1>T</h1><p>After the <b>title</b>.</p>', 'html')).toBe('After the title.')
    const long = sentenceOf('word '.repeat(100), 'markdown')
    expect(long.length).toBeLessThanOrEqual(160)
    expect(long.endsWith('…')).toBe(true)
  })
})
