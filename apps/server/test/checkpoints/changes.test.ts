import { describe, expect, test } from 'bun:test'
import { compare } from '../../src/domains/checkpoints/changes.ts'
import { changesFrom, OPENED_BEFORE_HOURS } from '../../src/domains/checkpoints/seen.ts'
import { readableBlocks, readableText } from '../../src/kernel/readable-text.ts'

const between = (before: string, after: string, format: 'markdown' | 'html' = 'markdown') =>
  compare(readableBlocks(before, format), readableBlocks(after, format))

const FILL =
  '\n\n## Scope\n\nThe page reads its data from the factory and draws it for the owner. It never writes anything back by itself.\n\nEvery figure says when it was read, and an old one turns grey with a line above it.\n'

describe('changes', () => {
  test('one word in a long document is one change with the old sentence', () => {
    const found = between(`The limit is 200 entries.${FILL}`, `The limit is 300 entries.${FILL}`)
    expect(found.changes).toEqual([
      expect.objectContaining({
        n: 1,
        kind: 'changed',
        block: 'paragraph',
        quote: 'The limit is 300 entries.',
        was: 'The limit is 200 entries.',
      }),
    ])
    expect(found.share).toBeLessThan(0.05)
    expect(found.rewritten).toBe(false)
  })

  test('a paragraph that moved is no change', () => {
    const found = between(
      `First words of one.\n\nSecond words of two.\n\nThird.`,
      `Second words of two.\n\nFirst words of one.\n\nThird.`,
    )
    expect(found.changes).toEqual([])
    expect(found.share).toBe(0)
  })

  test('a table row that changed is one change of kind row', () => {
    const table = (length: string) => `| Topic | Taken |\n|-|-|\n| Badge | shown |\n| Length | ${length} |${FILL}`
    const [change, ...rest] = between(table('about 60 words'), table('the opening stays short')).changes
    expect(rest).toEqual([])
    expect(change).toMatchObject({
      kind: 'changed',
      block: 'row',
      quote: 'Length the opening stays short',
      was: 'Length about 60 words',
    })
  })

  test('a new list item is added, the others stay', () => {
    const found = between(
      `- one point here\n- two points here${FILL}`,
      `- one point here\n- a new point between\n- two points here${FILL}`,
    )
    expect(found.changes).toEqual([
      expect.objectContaining({ kind: 'added', block: 'item', quote: 'a new point between', was: null }),
    ])
  })

  test('a removed passage is shown at the block before it', () => {
    const found = between(`Keep this line.\n\nThis one goes away entirely.${FILL}`, `Keep this line.${FILL}`)
    expect(found.changes).toEqual([
      expect.objectContaining({ kind: 'removed', quote: 'Keep this line.', was: 'This one goes away entirely.' }),
    ])
  })

  test('a rewrite of 60 percent has no list, only the headings that are new or gone', () => {
    const words = (seed: string, n: number) => Array.from({ length: n }, (_, i) => `${seed}${i}`).join(' ')
    const found = between(
      `## Kept\n\n${words('same', 40)}\n\n## Old\n\n${words('old', 60)}`,
      `## Kept\n\n${words('same', 40)}\n\n## New\n\n${words('new', 60)}`,
    )
    expect(found.rewritten).toBe(true)
    expect(found.share).toBeGreaterThan(0.5)
    expect(found.changes).toEqual([])
    expect(found.headings).toEqual({ added: ['New'], removed: ['Old'] })
  })

  test('HTML: markup and a link address are none, a sentence is one, another picture is one', () => {
    const page = (cost: string, extra: string, src: string) =>
      `<html><head><style>p{}</style></head><body><h1>Plan</h1><p>The <b>first</b> step is small. ${cost}</p>${extra}<img src="${src}" alt="The frame"><p>${'A long closing paragraph with many words that stay as they are. '.repeat(4)}</p></body></html>`
    const same = between(
      page('It costs one day.', '', 'a.png'),
      page('It costs one day.', '', 'a.png').replace('<b>first</b>', '<a href="/x">first</a>'),
      'html',
    )
    expect(same.changes).toEqual([])
    const found = between(page('It costs one day.', '', 'a.png'), page('It costs two days.', '', 'b.png'), 'html')
    expect(found.changes.map((c) => [c.kind, c.picture])).toEqual([
      ['changed', null],
      ['picture', 0],
    ])
  })

  test('a picture whose address changed and whose copy did not is none', () => {
    const blocks = (src: string) => readableBlocks(`![shot](https://host/${src})${FILL}`, 'markdown')
    expect(
      compare(blocks('a.png?sig=1'), blocks('a.png?sig=2'), { identity: (src) => src.split('?')[0] ?? src }).changes,
    ).toEqual([])
  })

  test('equal passages twice are told apart by occurrence and context', () => {
    const before = `## A\n\nSame words here.\n\n## B\n\nOther words there.${FILL}`
    const after = `## A\n\nSame words here.\n\n## B\n\nSame words here.${FILL}`
    const [change] = between(before, after).changes
    expect(change).toMatchObject({ quote: 'Same words here.', occurrence: 1, path: 'B' })
    expect(change?.prefix.endsWith('B ')).toBe(true)
  })

  test('German sentences are compared one by one', () => {
    const found = between(
      `Die Prüfung läuft täglich. Sie meldet Fehler sofort. Über Nächte hinweg bleibt sie still.${FILL}`,
      `Die Prüfung läuft täglich. Sie meldet Fehler erst am Morgen. Über Nächte hinweg bleibt sie still.${FILL}`,
    )
    expect(found.changes).toEqual([
      expect.objectContaining({ quote: 'Sie meldet Fehler erst am Morgen.', was: 'Sie meldet Fehler sofort.' }),
    ])
  })

  test('the same text twice, and white space or marks alone, are no change', () => {
    expect(between(FILL, FILL)).toMatchObject({ share: 0, changes: [] })
    expect(between(`One **bold** word.\nNext line.${FILL}`, `One _bold_   word. Next line.${FILL}`).changes).toEqual([])
  })

  test('the blocks hold the words of the readable text', () => {
    const source = `# T\n\nA [link](x) and \`code\`.\n\n- one\n  - nested\n- two\n\n| a | b |\n|-|-|\n| c | d |\n\n> quoted`
    expect(
      readableBlocks(source, 'markdown')
        .map((b) => b.text)
        .join(' '),
    ).toBe(readableText(source, 'markdown'))
  })

  test('the revision counted from is the one he had open before this visit, for twelve hours', () => {
    const since = new Date('2026-05-01T08:00:00Z')
    const later = (hours: number) => new Date(since.getTime() + hours * 3_600_000)
    expect(changesFrom(null, 2, since)).toBeNull()
    expect(changesFrom({ revision: 1, since, before: null }, 2, later(48))).toBe(1)
    expect(changesFrom({ revision: 2, since, before: 1 }, 2, later(1))).toBe(1)
    expect(changesFrom({ revision: 2, since, before: 1 }, 2, later(OPENED_BEFORE_HOURS + 1))).toBe(2)
    expect(changesFrom({ revision: 2, since, before: null }, 2, later(1))).toBe(2)
  })
})
