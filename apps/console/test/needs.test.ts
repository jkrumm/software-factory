import { describe, expect, test } from 'bun:test'
import { STORED_DECISION_CLASSES, type NeedItem } from '@software-factory/contract'
import {
  deskGroups,
  decisionParts,
  needsNote,
  setWords,
  defaultLine,
  summaryLine,
  defaultWhen,
  silenceWords,
  DECISION_CLASS_LABEL,
  errorWords,
  httpLink,
  holdsWords,
  issueNumber,
  kindCounts,
  metaParts,
  metaWords,
  optionIndex,
  originOf,
  projectCounts,
  projectOf,
  projectsOfNeeds,
  visibleNeeds,
  spanWords,
  waitingWords,
} from '../src/lib/needs.ts'

const MIN = 60_000

test('spanWords and waitingWords name the wait in plain words', () => {
  expect(spanWords(10_000)).toBe('under a minute')
  expect(spanWords(MIN)).toBe('1 minute')
  expect(spanWords(5 * MIN)).toBe('5 minutes')
  expect(spanWords(2 * 60 * MIN + 30 * MIN)).toBe('2 hours')
  expect(spanWords(60 * MIN)).toBe('1 hour')
  expect(spanWords(3 * 24 * 60 * MIN)).toBe('3 days')
  expect(waitingWords(2 * 60 * MIN)).toBe('Open 2 hours')
})

test('silenceWords marks the option taken with no answer, and says so once it is due', () => {
  const now = Date.parse('2026-01-01T10:00:00Z')
  expect(silenceWords('2026-01-01T10:40:00Z', now)).toBe('Taken on silence in 40 minutes')
  expect(silenceWords('2026-01-01T09:00:00Z', now)).toBe('Taken on silence at the next pass')
})

test('every class of a Decision has the words the card shows, and none says the field name', () => {
  for (const decisionClass of STORED_DECISION_CLASSES) expect(DECISION_CLASS_LABEL[decisionClass]).toBeTruthy()
  expect(Object.values(DECISION_CLASS_LABEL).some((words) => /class/i.test(words))).toBe(false)
})

test('the origin is the repo, or App feedback', () => {
  expect(originOf({ repo: 'argo' })).toBe('argo')
  expect(originOf({ repo: null })).toBe('App feedback')
  expect(projectOf({ repo: null })).toBe('App feedback')
})

test('errorWords: 409 is answered elsewhere, no status is unreachable, the rest says what the API said', () => {
  expect(errorWords(409, 'already_answered')).toBe('Already answered elsewhere')
  expect(errorWords(null, null)).toBe('Could not reach the factory. Send it again in a moment.')
  expect(errorWords(422, 'a verdict needs: note')).toBe('a verdict needs: note')
  expect(errorWords(500, null)).toBe('The factory refused this. Change your answer and send it again.')
})

test('issueNumber turns an Issue ref into the page parameter', () => {
  expect(issueNumber('issue_286')).toBe('286')
})

test('defaultWhen and metaWords phrase the timing per kind', () => {
  const now = Date.parse('2026-01-01T10:00:00Z')
  expect(defaultWhen('2026-01-01T10:40:00Z', now)).toBe('in 40 minutes')
  expect(defaultWhen('2026-01-01T09:00:00Z', now)).toBe('at the next pass')
  expect(metaWords({ kind: 'decision', ageMs: 2 * 60 * MIN })).toBe('Open 2 hours')
  expect(metaWords({ kind: 'errand', ageMs: 2 * 60 * MIN })).toBe('Raised 2 hours ago')
  expect(metaWords({ kind: 'held_signal', ageMs: 5 * MIN })).toBe('Received 5 minutes ago')
  expect(metaWords({ kind: 'long_wait', ageMs: 2 * 60 * MIN })).toBe('Pending 2 hours')
})

test('metaParts splits the lead word from the age that metaWords joins', () => {
  expect(metaParts({ kind: 'decision', ageMs: 2 * 60 * MIN })).toEqual({ lead: 'Open', age: '2 hours' })
  expect(metaParts({ kind: 'errand', ageMs: 2 * 60 * MIN })).toEqual({ lead: 'Raised', age: '2 hours ago' })
  expect(metaParts({ kind: 'held_signal', ageMs: 5 * MIN })).toEqual({ lead: 'Received', age: '5 minutes ago' })
  expect(metaParts({ kind: 'long_wait', ageMs: 2 * 60 * MIN })).toEqual({ lead: 'Pending', age: '2 hours' })
})

test('a recommendation names an option by its label, ignoring case and spaces, or it is a sentence of its own', () => {
  const options = [{ label: 'pino' }, { label: 'Winston' }]
  expect(optionIndex(options, ' Pino ')).toBe(0)
  expect(optionIndex(options, 'winston')).toBe(1)
  expect(optionIndex(options, 'Use pino, it is smaller')).toBe(-1)
  expect(optionIndex(options, '')).toBe(-1)
  expect(optionIndex(options, null)).toBe(-1)
})

test('the decision line names the project and, when known, the Issue', () => {
  expect(decisionParts('argo', 'Rotate keys')).toEqual({
    before: 'A decision for you from the lead of argo, Issue ',
    issue: 'Rotate keys',
    after: ': the lead hears your answer as a note and carries on',
  })
  expect(decisionParts('argo', null)).toEqual({
    before: 'A decision for you from the lead of argo',
    issue: null,
    after: ': the lead hears your answer as a note and carries on',
  })
})

test('only http and https links are external links', () => {
  expect(httpLink('https://github.com/a/b/issues/1')).toBe('https://github.com/a/b/issues/1')
  expect(httpLink('http://status.example.com/')).toBe('http://status.example.com/')
  expect(httpLink(['java', 'script:alert(1)'].join(''))).toBeNull()
  expect(httpLink('data:text/html,x')).toBeNull()
  expect(httpLink('not a url')).toBeNull()
  expect(httpLink(null)).toBeNull()
})

const need = (id: string, kind: NeedItem['kind'], repo: string | null): NeedItem =>
  ({ id, kind, repo }) as unknown as NeedItem

describe('filters', () => {
  const items = [
    need('d1', 'decision', 'argo'),
    need('d2', 'decision', 'harbor'),
    need('e1', 'errand', 'argo'),
    need('h1', 'held_signal', null),
  ]

  test('kind and project narrow the list; the deep-linked item stays', () => {
    expect(visibleNeeds(items, {}).map((i) => i.id)).toEqual(['d1', 'd2', 'e1', 'h1'])
    expect(visibleNeeds(items, { kind: 'decision' }).map((i) => i.id)).toEqual(['d1', 'd2'])
    expect(visibleNeeds(items, { project: 'argo' }).map((i) => i.id)).toEqual(['d1', 'e1'])
    expect(visibleNeeds(items, { kind: 'decision', project: 'argo' }).map((i) => i.id)).toEqual(['d1'])
    expect(visibleNeeds(items, { project: 'App feedback' }).map((i) => i.id)).toEqual(['h1'])
    expect(visibleNeeds(items, { kind: 'errand', project: 'harbor' }, 'd2').map((i) => i.id)).toEqual(['d2'])
    expect(visibleNeeds(items, { project: 'nowhere' })).toEqual([])
  })

  test('each count reflects the other filter only', () => {
    expect(kindCounts(items)).toEqual({
      decision: 2,
      review: 0,
      comment: 0,
      gate: 0,
      errand: 1,
      held_signal: 1,
      long_wait: 0,
    })
    expect(kindCounts(items, 'argo')).toEqual({
      decision: 1,
      review: 0,
      comment: 0,
      gate: 0,
      errand: 1,
      held_signal: 0,
      long_wait: 0,
    })
    expect(kindCounts([...items, need('w1', 'long_wait', 'argo')], 'argo').long_wait).toBe(1)
    expect(projectCounts(items)).toEqual({ argo: 2, harbor: 1, 'App feedback': 1 })
    expect(projectCounts(items, 'decision')).toEqual({ argo: 1, harbor: 1 })
  })

  test('the projects are sorted, and a filtered project that has no item is still listed', () => {
    expect(projectsOfNeeds(items)).toEqual(['App feedback', 'argo', 'harbor'])
    expect(projectsOfNeeds(items, 'beacon')).toEqual(['App feedback', 'argo', 'beacon', 'harbor'])
  })
})

test('the default line leads with the time', () => {
  const now = Date.parse('2026-01-01T10:00:00Z')
  expect(defaultLine('The lead waits.', '2026-01-01T17:00:00Z', now)).toBe(
    'In 7 hours, if nobody answers: The lead waits.',
  )
  expect(defaultLine('The lead waits.', '2026-01-01T09:00:00Z', now)).toBe(
    'At the next pass, if nobody answers: The lead waits.',
  )
})

test('a summary that repeats the title or the Issue title is not shown again', () => {
  const item = { title: 'The queue spec', summary: 'the queue spec ' }
  expect(summaryLine(item, null)).toBeNull()
  expect(summaryLine({ title: 'Q', summary: 'Rotate keys' }, 'Rotate keys')).toBeNull()
  expect(summaryLine({ title: 'Q', summary: 'Rotate keys' }, 'Other')).toBe('Rotate keys')
  expect(summaryLine({ title: 'Q', summary: '' }, null)).toBeNull()
})

test('the page note says how many need the owner, or how many the filters show', () => {
  const counts = {
    decision: 2,
    review: 0,
    comment: 0,
    gate: 0,
    errand: 0,
    held_signal: 8,
    long_wait: 0,
    yours: 2,
    intake: 8,
  }
  expect(needsNote(10, counts, false)).toBe('2 need you \u00b7 8 in intake')
  expect(needsNote(0, { ...counts, yours: 1, intake: 0 }, false)).toBe('1 needs you')
  expect(needsNote(1, counts, true)).toBe('Showing 1 of 10')
  const since = '2026-11-07T10:00:00.000Z'
  const now = Date.parse('2026-11-07T12:00:00.000Z')
  expect(setWords({ kind: 'pause', since, until: null }, now)).toBe('Paused 2 hours ago')
  expect(setWords({ kind: 'switch', since, until: null }, now)).toBe('Drain set 2 hours ago')
  const until = new Date(now + 9 * 24 * 3_600_000).toISOString()
  expect(setWords({ kind: 'setting', since: null, until }, now)).toBe('Ends in 9 days')
})

test('an age is one phrase', () => {
  expect(metaWords({ kind: 'held_signal', ageMs: 5_000 })).toBe('Received just now')
  expect(metaWords({ kind: 'errand', ageMs: 5_000 })).toBe('Raised just now')
})

describe('Back at desk', () => {
  const errand = (id: string, host: NeedItem['host'], ageMs: number): NeedItem =>
    ({ id, kind: 'errand', repo: null, source: 'ask-human', host, ageMs }) as unknown as NeedItem

  test('the Errands are grouped by where the hands must be, the oldest first, and the other kinds are left out', () => {
    const items = [
      errand('e1', 'iphone', 5),
      errand('e2', 'macbook', 10),
      errand('e3', 'macbook', 30),
      errand('e4', null, 1),
      need('d1', 'decision', 'argo'),
    ]
    expect(deskGroups(items).map((g) => [g.host, g.label, g.items.map((i) => i.id)])).toEqual([
      ['macbook', 'On the MacBook', ['e3', 'e2']],
      ['iphone', 'On the iPhone', ['e1']],
      ['any', 'Anywhere', ['e4']],
    ])
    expect(deskGroups([need('d1', 'decision', 'argo')])).toEqual([])
  })

  test('a request with no repo is a Request, not App feedback', () => {
    expect(originOf({ repo: null, kind: 'errand', source: 'ask-human' })).toBe('Requests')
    expect(originOf({ repo: null, kind: 'held_signal', source: 'GitHub' })).toBe('App feedback')
  })
})

describe('holdsWords', () => {
  const holds = (issues: string[], rows: number, ahead: string[] = [], aheadRows = 0) => ({
    holds: { issues, rows, wentAhead: { issues: ahead, rows: aheadRows } },
  })
  test('what an item holds and what went ahead, in counts; nothing is null', () => {
    expect(holdsWords(holds([], 0))).toEqual({ holds: null, wentAhead: null })
    expect(holdsWords(holds(['issue_1'], 0))).toEqual({ holds: 'Holds 1 Issue', wentAhead: null })
    expect(holdsWords(holds(['issue_1', 'issue_2'], 5, ['issue_3'], 1))).toEqual({
      holds: 'Holds 2 Issues and 5 plan rows',
      wentAhead: '1 Issue and 1 plan row went ahead without your answer',
    })
    expect(holdsWords(holds([], 3)).holds).toBe('Holds 3 plan rows')
  })
})
