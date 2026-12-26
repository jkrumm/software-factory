import { describe, expect, test } from 'bun:test'
import type { MarkRecord } from '../../src/domains/marks/mark.ts'
import {
  batchFacts,
  batchTitle,
  holdNote,
  MARKS_ACCEPTANCE,
  MARKS_NOT,
  MARKS_ORDER,
} from '../../src/domains/marks/route.ts'
import type { Key } from '../../src/kernel/keys.ts'

const SENT = new Date('2026-12-19T10:00:00Z')

function mark(n: number, comment: string, over: Partial<MarkRecord> = {}): MarkRecord {
  return {
    n,
    key: `mark:${n}` as Key,
    sessionId: 'marksession_1',
    repo: 'software-factory',
    url: 'https://example.com/issues?tab=log',
    pathname: '/issues',
    comment,
    element: 'h1',
    elementPath: 'main > h1',
    fullPath: null,
    reactComponents: ['App', 'IssuePage'],
    sourceFile: null,
    sourceLoc: null,
    boundingBox: null,
    viewport: { width: 1800, height: 1200, dpr: 2 },
    payload: {},
    batch: 'batch_1',
    issueId: null,
    holder: null,
    thread: null,
    threadMessage: null,
    disposition: null,
    note: null,
    reopens: null,
    cropBefore: null,
    cropAfter: null,
    refiled: 0,
    lostAt: null,
    createdAt: SENT,
    sentAt: SENT,
    answeredAt: null,
    closedAt: null,
    editedAt: null,
    rev: n,
    ...over,
  }
}

describe('the title', () => {
  test('quotes the first 60 characters of the first comment, on one line', () => {
    const long = `${'x'.repeat(59)}\n\n${'y'.repeat(30)}`
    expect(batchTitle([mark(1, long)])).toBe(`Marks on /issues: "${'x'.repeat(59)}"`)
    expect(batchTitle([mark(1, 'a'.repeat(100))])).toBe(`Marks on /issues: "${'a'.repeat(60)}"`)
  })

  test('counts the other marks', () => {
    const marks = [mark(1, 'smaller'), mark(2, 'bigger'), mark(3, 'bluer')]
    expect(batchTitle(marks)).toBe('Marks on /issues: "smaller" and 2 more')
    expect(batchTitle(marks.slice(0, 2))).toBe('Marks on /issues: "smaller" and 1 more')
  })

  test('does not cut a character in half', () => {
    expect(Array.from(batchTitle([mark(1, '🙂'.repeat(70))])).filter((c) => c === '🙂')).toHaveLength(60)
  })
})

describe('the facts', () => {
  test('why holds each comment verbatim with its page and time; what names the element and the source', () => {
    const marks = [
      mark(1, 'Make the heading\nsmaller'),
      mark(2, 'Bluer', { sourceFile: 'src/pages/issues.astro', sourceLoc: '12:4', elementPath: 'main > p' }),
    ]
    const facts = batchFacts(marks, new Map())
    expect(facts.why).toBe(
      'mark_1, /issues, 2026-12-19T10:00:00.000Z:\nMake the heading\nsmaller\n\nmark_2, /issues, 2026-12-19T10:00:00.000Z:\nBluer',
    )
    expect(facts.what.split('\n')).toEqual([
      'mark_1: element h1; selector main > h1; components App > IssuePage; viewport 1800x1200 at 2x',
      'mark_2: element h1; selector main > p; components App > IssuePage; source src/pages/issues.astro:12:4; viewport 1800x1200 at 2x',
    ])
    expect(facts.change).toBe(MARKS_ORDER)
    expect(facts.acceptance).toBe(MARKS_ACCEPTANCE)
    expect(facts.not).toBe(MARKS_NOT)
  })

  test('a mark that reopens another quotes the old words and the old answer', () => {
    const old = mark(7, 'Too tight', { disposition: 'declined', note: 'The grid needs it', closedAt: SENT })
    const facts = batchFacts([mark(9, 'Still too tight', { reopens: 7 })], new Map([[7, old]]))
    expect(facts.what).toContain('reopens mark_7: he said "Too tight"; answered declined: "The grid needs it"')
  })

  test('the filed facts carry the four steps in order, the acceptance, the limit and no model id', () => {
    const facts = batchFacts([mark(1, 'smaller')], new Map())
    const steps = [
      '(1) Make each mark that is a clear detail, inside the look that exists.',
      '(2) Answer every mark with `factory mark reply <id> --disposition applied|declined|deferred --note <what is true now>`.',
      'not built: reply deferred with the note "for the next sitting".',
      "(4) Where docs/design/verdicts.md exists beside the app's DESIGN.md, add one row per answered mark",
    ]
    const at = steps.map((step) => facts.change.indexOf(step))
    expect(at.every((index) => index >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((x, y) => x - y))
    expect(facts.change).toContain('the crop cell "mark <id>"')
    expect(facts.acceptance).toBe(
      "`factory mark list --issue <this Issue> --state open` prints no mark; the repo's fast check passes",
    )
    expect(facts.not).toBe('a new page, screen or direction')
    expect(Object.values(facts).join('\n')).not.toMatch(/claude|opus|sonnet|haiku|fable|gpt/i)
  })
})

test('the note to a holder names the page and the read command', () => {
  expect(holdNote({ count: 3, pathname: '/issues', batch: 'batch_9' })).toBe(
    'The owner sent 3 marks on /issues (batch batch_9). Read them: factory mark list --batch batch_9',
  )
})
