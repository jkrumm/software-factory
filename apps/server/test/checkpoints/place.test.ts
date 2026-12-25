import { describe, expect, test } from 'bun:test'
import { srcHash } from '@software-factory/contract'
import type { Format } from '../../src/domains/checkpoints/artifact.ts'
import { type Commented, type Place, placeComment, readDoc, statedPlace } from '../../src/domains/checkpoints/place.ts'

const PASSAGE = 'The queue stays in Postgres and no broker is added'
const BEFORE = 'We looked at three ways to run it.'
const AFTER = 'A restart picks up where the last pass ended.'

const md = (under: string, passage: string, heading = 'Queue') =>
  [
    `# Plan`,
    '',
    'Intro words of the plan.',
    '',
    `## ${heading}`,
    '',
    `${BEFORE} ${passage}${passage ? '.' : ''} ${AFTER}`,
    '',
    under,
  ].join('\n')
const html = (under: string, passage: string, heading = 'Queue') =>
  `<h1>Plan</h1><p>Intro words of the plan.</p><h2>${heading}</h2><p>${BEFORE} <b>${passage}</b>${passage ? '.' : ''} ${AFTER}</p><p>${under}</p>`

const comment = (patch: Partial<Commented> = {}): Commented => ({
  revision: 1,
  quote: PASSAGE,
  occurrence: 0,
  prefix: null,
  suffix: null,
  path: 'Plan > Queue',
  image: null,
  ...patch,
})

const look = (format: Format, revisions: string[], commented = comment(), shown = revisions.length) =>
  placeComment(commented, null, new Map(revisions.map((content, i) => [i + 1, readDoc(content, format)])), shown)

const how = (placed: { now: Place | null }) => placed.now?.how ?? null

for (const [format, doc] of [
  ['markdown', md],
  ['html', html],
] as const) {
  describe(`the place of a comment in ${format}`, () => {
    const first = doc('Closing words.', PASSAGE)

    test('the passage unchanged', () => {
      const placed = look(format, [first, doc('Closing words, longer now.', PASSAGE)])
      expect(how(placed)).toBe('same')
      expect(placed.now?.quote).toBe(PASSAGE)
    })

    test('the passage reworded: what now stands between the words around it', () => {
      const placed = look(format, [first, doc('Closing words.', 'Postgres keeps the queue')])
      expect(how(placed)).toBe('around')
      expect(placed.now?.quote).toBe('Postgres keeps the queue')
    })

    test('the passage moved under another heading', () => {
      const moved = `${doc('Closing words.', '')}\n${format === 'html' ? `<h2>Later</h2><p>${PASSAGE}.</p>` : `\n## Later\n\n${PASSAGE}.`}`
      const placed = look(format, [first, moved])
      expect(how(placed)).toBe('same')
      expect(placed.now?.path).toBe('Plan > Later')
    })

    test('the passage cut: only the heading is left, about here', () => {
      const cut =
        format === 'html'
          ? '<h1>Plan</h1><h2>Queue</h2><p>Something else.</p>'
          : '# Plan\n\n## Queue\n\nSomething else.'
      const placed = look(format, [first, cut])
      expect(how(placed)).toBe('heading')
      expect(placed.now?.quote).toBe('Queue')
    })

    test('nothing left of it: unanchored', () => {
      const gone = format === 'html' ? '<h1>Other</h1><p>Another text.</p>' : '# Other\n\nAnother text.'
      expect(look(format, [first, gone])).toEqual({ anchored: false, now: null })
    })

    test('three revisions in a row: a place found once is followed on', () => {
      const reworded = doc('Closing words.', 'Postgres keeps the queue')
      const moved =
        format === 'html'
          ? '<h1>Plan</h1><h2>Storage</h2><p>Postgres keeps the queue.</p>'
          : '# Plan\n\n## Storage\n\nPostgres keeps the queue.'
      const placed = look(format, [first, reworded, moved])
      expect(how(placed)).toBe('around')
      expect(placed.now?.path).toBe('Plan > Storage')
    })

    test('words stated by the answer are found in the text, and others are not', () => {
      const newest = readDoc(doc('The broker was dropped from the plan.', ''), format)
      expect(statedPlace(newest, 'broker was dropped', comment())).toMatchObject({
        how: 'stated',
        quote: 'broker was dropped',
      })
      expect(statedPlace(newest, 'a broker is used', comment())).toBeNull()
    })
  })
}

test('a picture still there needs no place; a picture gone falls to its heading', () => {
  const image = { occurrence: 0, srcHash: srcHash('/a.png'), label: 'the map', x: 0.5, y: 0.5 }
  const picture = comment({ quote: 'Picture: the map', image })
  const first = '# Plan\n\n## Queue\n\n![the map](/a.png)'
  expect(look('markdown', [first, `${first}\n\nMore.`], picture)).toEqual({ anchored: true, now: null })
  const gone = look('markdown', [first, '# Plan\n\n## Queue\n\nThe map is a table now.'], picture)
  expect(gone.now).toMatchObject({ how: 'heading', quote: 'Queue' })
})

test('what the page shows as written stays in the place: underscores in a word, code, a lone asterisk', () => {
  const text = '# Plan\n\nRun make_check and `__init__` for 2 * 3 cases, *really* _now_.'
  for (const quote of ['make_check', '__init__', '2 * 3 cases', 'really now']) {
    expect(look('markdown', [text], comment({ quote, path: 'Plan' })).now).toMatchObject({ how: 'same', quote })
  }
  const edges =
    '# Plan\n\nCompute 5*3 over *.md, keep `<p>`.\n\nuse the ` key\n\nOption | Cost\n--|--\nFair queue | low\n\nthen `run`'
  for (const quote of ['5*3', '*.md', 'use the ` key', 'keep <p>', 'Fair queue low', 'then run']) {
    expect(look('markdown', [edges], comment({ quote, path: 'Plan' })).now).toMatchObject({ how: 'same', quote })
  }
})

test('a reference link defined under a later heading reads as its words', () => {
  const text = '# Plan\n\n## A\n\nRead [the design note][d] first.\n\n## B\n\n[d]: https://example.com/note'
  const placed = look('markdown', [text], comment({ quote: 'Read the design note first', path: 'Plan > A' }))
  expect(placed.now).toMatchObject({ how: 'same', path: 'Plan > A' })
})

test('a line that only looks like a link definition stands once in the text', () => {
  const doc = readDoc('# Plan\n\n## A\n\nText.\n\n## B\n\n[INFO]: the server started twice', 'markdown')
  expect(doc.flat.split('started twice')).toHaveLength(2)
})

test('a picture still there keeps its comment when the words an answer stated are gone', () => {
  const image = { occurrence: 0, srcHash: srcHash('/a.png'), label: 'the map', x: null, y: null }
  const first = '# Plan\n\nThe map shows the queue.\n\n![the map](/a.png)'
  const place = statedPlace(readDoc(first, 'markdown'), 'shows the queue', comment())
  if (!place) throw new Error('the stated words are in the text')
  const stored = { revision: 1, place }
  const docs = new Map([
    [1, readDoc(first, 'markdown')],
    [2, readDoc('# Other\n\nNew words.\n\n![the map](/a.png)', 'markdown')],
  ])
  expect(placeComment(comment({ quote: 'Picture: the map', image }), stored, docs, 2)).toEqual({
    anchored: true,
    now: null,
  })
})

test('a short quote found somewhere else is not the passage', () => {
  const first = '# Plan\n\n## Cost\n\nIt takes 86 minutes a day.'
  const next = '# Plan\n\n## Cost\n\nIt takes an hour a day.\n\n## Other\n\nRoom 86 is free.'
  const placed = look('markdown', [first, next], comment({ quote: '86', path: 'Plan > Cost' }))
  expect(placed.now?.quote).not.toBe('86')
})
