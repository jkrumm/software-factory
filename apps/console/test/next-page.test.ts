import { expect, test } from 'bun:test'
import type { NeedNext, NeedsModel, OpenForYouItem } from '@software-factory/contract'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ListCard } from '../src/components/pulse/list-card.tsx'
import { EMPTY_CAUSE, holdsShort, nextLines, OPEN_SHOWN, openLines } from '../src/lib/next-page.ts'

const line = (over: Partial<NeedNext>): NeedNext => ({
  kind: 'decision',
  ref: 'decision_1',
  words: 'Which logging library?',
  holds: { rows: 0, issues: 0 },
  since: '2026-12-01T08:00:00.000Z',
  tried: null,
  ...over,
})

const needs = (next: NeedNext[], items: { id: string; defaultAt: string | null }[] = []) =>
  nextLines({ next, items: items as NeedsModel['items'] })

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

test('what is held warns only where the line waits on his act', () => {
  const holds = { rows: 17, issues: 0 }
  const [act, own, none] = needs([
    line({ holds }),
    line({ kind: 'switch', ref: 'switch:', holds }),
    line({ ref: 'decision_2' }),
  ])
  expect(act?.holds).toEqual({ words: 'holds 17 rows', tone: 'warn' })
  expect(own?.holds).toEqual({ words: 'holds 17 rows', tone: 'neutral' })
  expect(none?.holds).toBeNull()
  expect(holdsShort({ rows: 1, issues: 25 })).toBe('holds 1 row, 25 Issues')
})

test('a gate line shows its default date', () => {
  const [gated, open] = needs(
    [line({ kind: 'gate', ref: 'gate_1', holds: { rows: 17, issues: 0 } }), line({ ref: 'decision_2' })],
    [
      { id: 'gate_1', defaultAt: '2026-12-20T12:00:00.000Z' },
      { id: 'decision_2', defaultAt: null },
    ],
  )
  expect(gated?.holds?.tone).toBe('warn')
  expect(gated?.target).toEqual({ type: 'need', id: 'gate_1' })
  expect(gated?.defaultWords).toMatch(/^Default applies .*20/)
  expect(gated?.defaultWords).toContain('Dec')
  expect(open?.defaultWords).toBeNull()
})

test('an Errand shows its last failure', () => {
  const [errand] = needs([line({ kind: 'errand', ref: 'errand_1', tried: 'tried, failed: bad mode' })])
  expect(errand?.tried).toBe('tried, failed: bad mode')
})

const item = (over: Partial<OpenForYouItem>): OpenForYouItem => ({
  kind: 'artifact',
  id: 'art_1',
  title: 'Lens round 3',
  project: 'argo',
  filedAt: '2026-12-01T08:00:00.000Z',
  state: 'unread',
  progress: null,
  comments: { owner: 0, answered: 0 },
  words: '',
  redacted: false,
  ...over,
})

test('an open item says its project, state and counts', () => {
  const { lines, more } = openLines([
    item({ kind: 'collection', id: 'col_1', progress: { read: 0, total: 6 } }),
    item({ state: 'comments-open', comments: { owner: 10, answered: 3 } }),
  ])
  expect(lines.map((l) => l.about)).toEqual([
    'argo · Unread · 0 of 6 pages read',
    'argo · Comments open · 10 comments, 3 answered',
  ])
  expect(more).toBe(0)
  expect(openLines(Array.from({ length: OPEN_SHOWN + 2 }, (_, n) => item({ id: `art_${n}` }))).more).toBe(2)
})

// the card every list is drawn in, over an empty read: it shows the line that says why, and no list
test('empty lists say why', () => {
  for (const cause of Object.values(EMPTY_CAUSE)) {
    const html = renderToStaticMarkup(
      createElement(ListCard, {
        name: 'list',
        title: 'List',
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
  expect(EMPTY_CAUSE.next).toBe('Nothing waits on you.')
})

test('a gate line shows its question, since the card draws age, holds and date itself', () => {
  const [gated] = needs(
    [line({ kind: 'gate', ref: 'gate_1', words: 'Which arena stays? gate 1, 3 days, holds 17 rows' })],
    [{ id: 'gate_1', defaultAt: null, kind: 'gate', title: 'Which arena stays?' } as never],
  )
  expect(gated?.words).toBe('Which arena stays?')
})
