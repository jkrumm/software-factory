import { expect, test } from 'bun:test'
import type { ReadIssueDetail } from '@software-factory/contract'
import { filedFacts, leftOver, moreSaid, saidOf, splitDecided, splitLeft, waitDrawn } from '../src/lib/change-page.ts'

const NOW = Date.parse('2026-12-29T12:00:00Z')
type Cause = NonNullable<ReadIssueDetail['waitCause']>
const cause = (time: NonNullable<Cause['time']>): Cause => ({
  kind: 'change',
  on: [],
  until: null,
  by: 'machine',
  time,
})
const hold = (endsAt: string) =>
  cause({
    kind: 'hold',
    issue: 'issue_1',
    title: 'Cheaper test results',
    short: 'Cheaper results',
    days: 2,
    live: true,
    endsAt,
  })

test('a hold is drawn from the going live of what it builds on to the start', () => {
  const wait = waitDrawn({ waitCause: hold('2026-12-30T12:00:00Z'), createdAt: '2026-12-01T00:00:00Z' }, NOW)
  expect(wait).toMatchObject({ from: { name: 'Cheaper results', words: 'went live' }, done: 0.5, left: '24 h to go' })
})

test('a date is drawn from the filing; a wait that ended or has no time is not drawn', () => {
  const createdAt = '2026-12-28T12:00:00Z'
  expect(
    waitDrawn({ waitCause: cause({ kind: 'date', endsAt: '2027-01-02T12:00:00Z' }), createdAt }, NOW),
  ).toMatchObject({
    from: { name: 'Filed' },
    done: 0.2,
    left: '4 days to go',
  })
  expect(waitDrawn({ waitCause: hold('2026-12-29T11:00:00Z'), createdAt }, NOW)).toBeNull()
  expect(waitDrawn({ waitCause: undefined, createdAt }, NOW)).toBeNull()
})

test('what he said is the ordering message; a change nobody ordered in a chat shows none', () => {
  const at = '2026-12-29T09:00:00Z'
  const ordered = { thread: 1, title: 'Chat', message: { n: 1, text: 'Show the age.', at } }
  expect(saidOf({ orderedBy: ordered }, NOW).map((one) => one.words)).toEqual(['Show the age.'])
  expect(saidOf({ orderedBy: null }, NOW)).toEqual([])
})

test('left over is what was not met and the ideas', () => {
  expect(
    leftOver({
      acceptance: [
        { status: 'met', text: 'a' },
        { status: 'not_met', text: 'b' },
      ],
      idea: ['c'],
    }),
  ).toEqual(['b', 'c'])
  expect(leftOver(undefined)).toEqual([])
})

test('what it was filed with is read by name, from the sheet or else the first triage line', () => {
  const sheet = {
    facts: [
      { name: 'why', value: 'x' },
      { name: 'change', value: 'do\n\nthis' },
    ],
    triage: [],
  }
  expect(filedFacts(sheet)).toEqual({ why: ['x'], order: ['do', 'this'], doneWhen: [] })
  const filed = { at: '2026-12-29T09:00:00Z', text: 'why: slow\nwhat: a.ts\nchange: 1. one\n2. two\nacceptance: green' }
  expect(filedFacts({ facts: undefined, triage: [filed] as never })).toEqual({
    why: ['slow'],
    order: ['1. one', '2. two', 'a.ts'],
    doneWhen: ['green'],
  })
  expect(filedFacts({ facts: undefined, triage: [{ ...filed, text: 'The job fails.' }] as never }).order).toEqual([
    'The job fails.',
  ])
})

test('a line of Done when loses the list mark it was typed with', () => {
  const value = '- one\n* two\n3. three\n-1 stays'
  expect(filedFacts({ facts: [{ name: 'acceptance', value }], triage: [] }).doneWhen).toEqual([
    'one',
    'two',
    'three',
    '-1 stays',
  ])
})

test('the server sentence shows where it says more than the head line', () => {
  const open = {
    asks: [],
    atOwner: { decisions: [], questions: [], review: null },
    waitCause: undefined,
    outcome: null,
    shipping: [],
  }
  const failing = 'Running: the start fails on the host after 3 tries.'
  expect(moreSaid({ ...open, state: 'working', summary: failing })).toBe(failing)
  expect(moreSaid({ ...open, state: 'waiting', summary: 'Waiting: the nightly run.' })).toBe(
    'Waiting: the nightly run.',
  )
  expect(moreSaid({ ...open, state: 'working', summary: 'Running: a lead is on it.' })).toBeNull()
  expect(moreSaid({ ...open, state: 'queued', summary: 'Queued: waits.' })).toBeNull()
  const closed = { ...open, state: 'closed' as const }
  expect(moreSaid({ ...closed, outcome: 'cancelled', summary: 'Cancelled: another change does it.' })).toBe(
    'Cancelled: another change does it.',
  )
  expect(moreSaid({ ...closed, outcome: 'cancelled', summary: 'Cancelled.' })).toBeNull()
  expect(moreSaid({ ...closed, outcome: 'done', summary: 'Merged by hand.' })).toBe('Merged by hand.')
  expect(moreSaid({ ...closed, outcome: 'done', summary: 'Closed as done.' })).toBeNull()
  const shipped = [{ result: 'accepted', sentence: 'The page says its age.' }] as never
  expect(moreSaid({ ...closed, outcome: 'done', shipping: shipped, summary: 'The page says its age.' })).toBeNull()
})

test('a decided line is cut at its last Revert, a left-over line at its bar', () => {
  expect(splitDecided('The chain stays a view. Revert: delete routes/work.chain.tsx.')).toEqual({
    choice: 'The chain stays a view.',
    revert: 'delete routes/work.chain.tsx.',
  })
  expect(splitDecided('Kept as it was')).toEqual({ choice: 'Kept as it was', revert: null })
  expect(splitLeft('Herdr counted apart|Not counted yet')).toEqual({
    what: 'Herdr counted apart',
    why: 'Not counted yet',
  })
  expect(splitLeft('Count it | ')).toEqual({ what: 'Count it', why: null })
  expect(splitLeft('A plain idea')).toEqual({ what: 'A plain idea', why: null })
})
