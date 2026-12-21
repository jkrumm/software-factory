import { expect, test } from 'bun:test'
import type { NeedNext, NeedsModel } from '@software-factory/contract'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ListCard } from '../src/components/pulse/list-card.tsx'
import { EMPTY_CAUSE, waitsLines, waitsShown } from '../src/lib/next-page.ts'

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

test('the lines keep the order of the read, each with what it opens, without his own switches', () => {
  const lines = needs([
    line({ kind: 'errand', ref: 'errand_1' }),
    line({ kind: 'pause', ref: 'issue_12' }),
    line({ kind: 'switch', ref: 'switch:argo' }),
    line({ kind: 'planning', ref: 'argo', since: null }),
  ])
  expect(lines.map((l) => l.kind)).toEqual(['errand', 'planning'])
  expect(lines.map((l) => l.target)).toEqual([{ type: 'need', id: 'errand_1' }, null])
})

test('a line is lit only where it waits on his act', () => {
  const lines = needs([
    line({ kind: 'errand', ref: 'errand_1' }),
    line({ kind: 'gate', ref: 'gate_1' }),
    line({ kind: 'planning', ref: 'argo', since: null }),
  ])
  expect(lines.map((l) => l.acts)).toEqual([true, true, false])
})

test('a short card gives up the planning line before acts, keeps the read order and counts what is his and not shown', () => {
  const lines = needs([
    line({ kind: 'planning', ref: 'argo', since: null }),
    line({ kind: 'errand', ref: 'errand_1' }),
    line({ kind: 'review', ref: 'artifact_1' }),
    line({ kind: 'comment', ref: 'artifact_2' }),
  ])
  const short = waitsShown(lines, 11, 3)
  expect(short.shown.map((l) => l.kind)).toEqual(['errand', 'review', 'comment'])
  expect(short.more).toBe(8)
  expect(waitsShown(lines, 3, 5)).toEqual({ shown: lines, more: 0 })
})

test('a gate line shows its question, since the line draws its age itself', () => {
  const [gated] = needs(
    [line({ kind: 'gate', ref: 'gate_1', words: 'Which arena stays? gate 1, 3 days, holds 17 rows' })],
    [{ id: 'gate_1', kind: 'gate', title: 'Which arena stays?' }],
  )
  expect(gated?.words).toBe('Which arena stays?')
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
