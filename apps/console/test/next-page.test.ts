import { expect, test } from 'bun:test'
import type { NeedNext, NeedsModel } from '@software-factory/contract'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ListCard } from '../src/components/pulse/list-card.tsx'
import { EMPTY_CAUSE, waitsLines, waitsShown } from '../src/lib/next-page.ts'
import { pulseCounts } from '../src/lib/pulse-page.ts'
import { type ReadingRow, toReadRows } from '../src/lib/reading-list.ts'

const line = (over: Partial<NeedNext>): NeedNext => ({
  kind: 'decision',
  ref: 'decision_1',
  words: 'Which logging library?',
  holds: { rows: 0, issues: 0 },
  since: '2026-12-01T08:00:00.000Z',
  tried: null,
  ...over,
})

const needs = (next: NeedNext[], items: { id: string; kind?: string; title?: string }[] = []) =>
  waitsLines({ next, items: items as NeedsModel['items'] })

test('the lines keep the order of the read, each with what it opens', () => {
  const lines = needs([
    line({ kind: 'errand', ref: 'errand_1' }),
    line({ kind: 'pause', ref: 'issue_12' }),
    line({ kind: 'switch', ref: 'switch:argo' }),
    line({ kind: 'planning', ref: 'argo', since: null }),
  ])
  expect(lines.map((l) => l.kind)).toEqual(['errand', 'pause', 'switch', 'planning'])
  expect(lines.map((l) => l.target)).toEqual([
    { type: 'need', id: 'errand_1' },
    { type: 'issue', id: '12' },
    { type: 'switches' },
    null,
  ])
})

test('a line is lit only where it waits on his act', () => {
  const lines = needs([
    line({ kind: 'errand', ref: 'errand_1' }),
    line({ kind: 'gate', ref: 'gate_1' }),
    line({ kind: 'switch', ref: 'switch:' }),
    line({ kind: 'pause', ref: 'issue_3' }),
  ])
  expect(lines.map((l) => l.acts)).toEqual([true, true, false, false])
})

test('a short card gives up holds before acts, keeps the read order and counts what is his and not shown', () => {
  const lines = needs([
    line({ kind: 'switch', ref: 'switch:argo' }),
    line({ kind: 'pause', ref: 'issue_3' }),
    line({ kind: 'review', ref: 'artifact_1' }),
    line({ kind: 'comment', ref: 'artifact_2' }),
    line({ kind: 'planning', ref: 'argo', since: null }),
  ])
  const short = waitsShown(lines, 11, 3)
  expect(short.shown.map((l) => l.kind)).toEqual(['switch', 'review', 'comment'])
  expect(short.more).toBe(9)
  expect(waitsShown(lines, 2, 5)).toEqual({ shown: lines, more: 0 })
})

test('a gate line shows its question, since the line draws its age itself', () => {
  const [gated] = needs(
    [line({ kind: 'gate', ref: 'gate_1', words: 'Which arena stays? gate 1, 3 days, holds 17 rows' })],
    [{ id: 'gate_1', kind: 'gate', title: 'Which arena stays?' }],
  )
  expect(gated?.words).toBe('Which arena stays?')
})

const row = (over: Partial<ReadingRow>): ReadingRow => ({
  key: 'a:1',
  id: '1',
  kind: 'artifact',
  title: 'A report',
  project: 'argo',
  type: 'report',
  typeWords: 'Report',
  pages: null,
  author: 'Lead',
  forOwner: true,
  unread: true,
  hidden: null,
  changedAt: 0,
  revisions: 1,
  revisionUnread: false,
  readAt: null,
  readRevision: null,
  openComments: 0,
  pinned: false,
  ...over,
})

test('to read is the For you rows that are unread', () => {
  const rows = [
    row({ key: 'a:1' }),
    row({ key: 'a:2', unread: false }),
    row({ key: 'a:3', forOwner: false }),
    row({ key: 'c:4', kind: 'collection' }),
  ]
  expect(toReadRows(rows).map((r) => r.key)).toEqual(['a:1', 'c:4'])
})

test('the counts appear as their reads come in, and paused only when some plan is', () => {
  expect(pulseCounts({})).toEqual([])
  const counts = pulseCounts({
    toRead: [1, 2, 3],
    since: { categories: { shipped: { count: 7 } } } as never,
    plans: { entries: [{ state: 'paused' }, { state: 'paused' }, { state: 'building' }] } as never,
  })
  expect(counts.map((c) => `${c.value} ${c.words}`)).toEqual([
    '3 to read',
    '7 Issues shipped since your last visit',
    '2 plans paused',
  ])
  const quiet = pulseCounts({
    toRead: [],
    plans: { entries: [{ state: 'next' }] } as never,
  })
  expect(quiet.map((c) => c.id)).toEqual(['read'])
})

// the card every list is drawn in, over an empty read: it shows the line that says why, and no list
test('empty lists say why', () => {
  for (const cause of Object.values(EMPTY_CAUSE)) {
    const html = renderToStaticMarkup(
      createElement(ListCard, {
        name: 'list',
        title: 'List',
        label: 'the list',
        info: 'info',
        query: { data: [], isPending: false, isError: false, error: null, isFetching: false } as never,
        empty: true,
        cause,
        height: 72,
        children: createElement('ul'),
      }),
    )
    expect(html).toContain(cause)
    expect(html).not.toContain('<ul')
  }
  expect(EMPTY_CAUSE.waits).toBe('Nothing waits on you.')
})
